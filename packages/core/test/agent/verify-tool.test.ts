import { describe, expect, it, vi } from 'vitest'

import {
  buildVerifierPrompt,
  createVerifyWorkTool,
  parseVerdict,
  renderVerifyOutput,
  type VerifyOutput,
} from '../../src/agent/tools/verify.ts'

/**
 * verify_work（spec/a2-plan-goal.md A2b-5 / 能力差距审计 B6）：
 * 独立验证者做对抗性复检，判定三值 verified / falsified / inconclusive。
 *
 * 要锁死的性质：①只认严格 VERDICT 行，**认不出绝不默认 verified**；
 * ②falsified 是「结果」不是「错误」（模型必须看见并处理，不能被当异常吞掉）；
 * ③验证者崩了/主张非法都是 error（不崩），且非法输入不启动验证者（不浪费一次子代理）。
 */

const reply = (text: string): VerifyOutput => ({ reply: text, logFile: '/tmp/verify-x.jsonl' })

describe('parseVerdict（严格解析）', () => {
  it('认 VERDICT 行（中英文冒号、大小写、列表/引用前缀）', () => {
    expect(parseVerdict('VERDICT: verified\n证据：跑了 npx vitest run → 3 passed')).toMatchObject({
      verdict: 'verified',
    })
    expect(parseVerdict('verdict：falsified\n证据：断言的实现是 globalThis 挂载，不是 import').verdict).toBe('falsified')
    expect(parseVerdict('- **VERDICT:** inconclusive\n证据：缺 .env 跑不了').verdict).toBe('inconclusive')
  })

  it('只认最后一条（验证者可能在正文里先复述格式）', () => {
    const text = '格式示例：VERDICT: verified\n实际结论如下\nVERDICT: falsified\n证据：被证伪'
    expect(parseVerdict(text).verdict).toBe('falsified')
  })

  it('★ 认不出 → inconclusive（绝不默认 verified）', () => {
    expect(parseVerdict('我觉得应该没问题').verdict).toBe('inconclusive')
    expect(parseVerdict('VERDICT: maybe').verdict).toBe('inconclusive')
    expect(parseVerdict('').verdict).toBe('inconclusive')
  })

  it('证据截断到 2000 字符（防灌爆上下文）', () => {
    const long = 'VERDICT: verified\n证据：' + 'x'.repeat(5000)
    expect(parseVerdict(long).evidence.length).toBeLessThanOrEqual(2001)
  })
})

describe('buildVerifierPrompt / renderVerifyOutput', () => {
  it('提示词含证伪要求、严格输出格式与 artifacts 列表', () => {
    const p = buildVerifierPrompt({ claim: 'divide 已实现且测试全绿', artifacts: ['src/a.ts', 'test.mjs'] })
    expect(p).toContain('独立验证者')
    expect(p).toContain('证伪')
    expect(p).toContain('divide 已实现且测试全绿')
    expect(p).toContain('- src/a.ts')
    expect(p).toMatch(/不得.{0,4}在没有证据时写 verified/)
  })

  it('未给 artifacts 时提示自行定位（不编造路径）', () => {
    expect(buildVerifierPrompt({ claim: 'x' })).toContain('（未指定——自行定位与该主张相关的文件）')
  })

  it('渲染结果首行是机器可解析的判定行', () => {
    expect(renderVerifyOutput('verified', '证据：ok', '/p/v.jsonl').split('\n')[0]).toBe('独立验证结果：verified（通过）')
    expect(renderVerifyOutput('falsified', '', '/p/v.jsonl')).toContain('**被证伪**')
    expect(renderVerifyOutput('inconclusive', '', '/p/v.jsonl')).toContain('无法判定')
  })
})

describe('createVerifyWorkTool', () => {
  it('★ 正常路径：判定 + 证据 + 验证者会话一并回给模型', async () => {
    const runVerifier = vi.fn(async () => reply('VERDICT: verified\n证据：npx vitest run → 3 passed 0 failed'))
    const tool = createVerifyWorkTool({ runVerifier })
    const out = await tool.run({ claim: 'a.ts 已改且测试全绿', artifacts: ['src/a.ts'] })
    expect(out.kind).toBe('success')
    const text = out.kind === 'success' ? String(out.output) : ''
    expect(text.split('\n')[0]).toBe('独立验证结果：verified（通过）')
    expect(text).toContain('3 passed 0 failed')
    expect(text).toContain('/tmp/verify-x.jsonl')
    expect(runVerifier).toHaveBeenCalledWith({ claim: 'a.ts 已改且测试全绿', artifacts: ['src/a.ts'] })
  })

  it('★ falsified 也是 success 结果（不是 error）——模型必须看见并处理', async () => {
    const tool = createVerifyWorkTool({ runVerifier: async () => reply('VERDICT: falsified\n证据：实现是 globalThis 挂载') })
    const out = await tool.run({ claim: 'divide 已实现' })
    expect(out.kind).toBe('success')
    expect(out.kind === 'success' ? String(out.output) : '').toContain('被证伪')
  })

  it('验证者没给 VERDICT 行 → inconclusive（不谎报通过）', async () => {
    const tool = createVerifyWorkTool({ runVerifier: async () => reply('看起来没问题') })
    const out = await tool.run({ claim: 'x' })
    expect(out.kind === 'success' ? String(out.output) : '').toContain('独立验证结果：inconclusive')
  })

  it('claim 缺失/空白/过长 → error，且**不启动**验证者（不浪费一次子代理）', async () => {
    const runVerifier = vi.fn(async () => reply('VERDICT: verified'))
    const tool = createVerifyWorkTool({ runVerifier })
    expect((await tool.run({})).kind).toBe('error')
    expect((await tool.run({ claim: '   ' })).kind).toBe('error')
    expect((await tool.run({ claim: 'x'.repeat(2001) })).kind).toBe('error')
    expect(runVerifier).not.toHaveBeenCalled()
  })

  it('验证者抛错 → error 结果（不崩 run），错误信息带原因', async () => {
    const tool = createVerifyWorkTool({ runVerifier: async () => { throw new Error('budget exceeded') } })
    const out = await tool.run({ claim: 'x' })
    expect(out).toMatchObject({ kind: 'error', message: expect.stringContaining('budget exceeded') })
  })

  it('artifacts 过滤掉空串/非字符串后再透传', async () => {
    const runVerifier = vi.fn(async () => reply('VERDICT: verified'))
    await createVerifyWorkTool({ runVerifier }).run({ claim: 'x', artifacts: ['a.ts', '  ', 42 as unknown as string] })
    expect(runVerifier).toHaveBeenCalledWith({ claim: 'x', artifacts: ['a.ts'] })
  })

  it('工具声明：readOnly=false（验证者会跑命令）+ capability=verify（装配提示词用）', () => {
    const tool = createVerifyWorkTool({ runVerifier: async () => reply('VERDICT: verified') })
    expect(tool.name).toBe('verify_work')
    expect(tool.readOnly).toBe(false)
    expect(tool.capability).toBe('verify')
  })
})
