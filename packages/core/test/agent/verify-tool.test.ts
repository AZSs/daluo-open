import { describe, expect, it, vi } from 'vitest'

import {
  buildVerifierPrompt,
  createVerifyWorkTool,
  parseVerdict,
  renderVerifyOutput,
  type VerifyOutput,
} from '../../src/agent/tools/verify.ts'
import type { EventBody } from '../../src/agent/tools/subagent.ts'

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

  it('★ 提示词含「主张之外也要看」的维度（输入→产出逐字段对，防执行者自选 claim）', () => {
    // 证据：benchmark organization-json-generator 把 `member_ids` 转成姓名、自写测试背书，
    // 验证者只按 claim 验 schema+统计 ⇒ verified。缺的正是「claim 没提、但输入决定了」的性质。
    // 诚实边界：这条只钉**提示词里在不在**（字符串在场），不证明模型真会照做——行为要靠真跑。
    const p = buildVerifierPrompt({ claim: 'x', artifacts: ['/app/organization.json'] })
    expect(p).toContain('主张之外也要看')
    expect(p).toContain('逐字段对一遍')
    expect(p).toContain('即使主张里没提')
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
    expect(runVerifier).toHaveBeenCalledWith(expect.objectContaining({ claim: 'a.ts 已改且测试全绿', artifacts: ['src/a.ts'] }))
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
    expect(runVerifier).toHaveBeenCalledWith(expect.objectContaining({ claim: 'x', artifacts: ['a.ts'] }))
  })

  it('工具声明：readOnly=false（验证者会跑命令）+ capability=verify（装配提示词用）', () => {
    const tool = createVerifyWorkTool({ runVerifier: async () => reply('VERDICT: verified') })
    expect(tool.name).toBe('verify_work')
    expect(tool.readOnly).toBe(false)
    expect(tool.capability).toBe('verify')
  })
})

/**
 * 结构化落痕（spec/a2-plan-goal.md A2b-6）：验证者的结论必须成为**事件**，而不是只回一段文本。
 * 完成门据此判「改过文件之后有没有独立验证通过」——对文本做子串匹配时，执行者自己写一行同样的话
 * 就能骗过闸（收紧前确实存在这个口子）。
 */
describe('结构化落痕（A2b-6）', () => {
  const collect = () => {
    const events: EventBody[] = []
    return { events, annotate: async (e: EventBody) => { events.push(e) } }
  }

  it('★ 跑完 → 落 subagent/start + verify/verdict，字段齐且 verifierId 两处一致', async () => {
    const { events, annotate } = collect()
    const tool = createVerifyWorkTool({
      annotate,
      runVerifier: async ({ verifierId }) => ({
        reply: 'VERDICT: verified\n证据：npx vitest run → 3 passed',
        logFile: `/tmp/${verifierId}.jsonl`,
        verifierId,
        turns: 12,
        usage: { promptTokens: 100, completionTokens: 20 },
      }),
    })
    const out = await tool.run({ claim: 'a.ts 已改且测试全绿', artifacts: ['src/a.ts'] })
    expect(out.kind).toBe('success')
    expect(events.map((e) => e.type)).toEqual(['subagent/start', 'verify/verdict'])

    const start = events[0]!
    const verdictEvent = events[1]!
    expect(start.type).toBe('subagent/start')
    expect(verdictEvent.type).toBe('verify/verdict')
    if (start.type !== 'subagent/start' || verdictEvent.type !== 'verify/verdict') throw new Error('类型收窄')
    expect(start.task).toBe('a.ts 已改且测试全绿')
    expect(verdictEvent.verifierId).toBe(start.subagentId) // 同一身份，便于从 start 追到结论
    expect(verdictEvent.verdict).toBe('verified')
    expect(verdictEvent.claim).toBe('a.ts 已改且测试全绿')
    expect(verdictEvent.artifacts).toEqual(['src/a.ts'])
    expect(verdictEvent.turns).toBe(12)
    expect(verdictEvent.usage).toEqual({ promptTokens: 100, completionTokens: 20 })
    expect(verdictEvent.logFile).toContain(verdictEvent.verifierId)
  })

  it('★ 验证者抛错 → 落 start + report（错误摘要），**不落 verdict**（没有结论就是没有）', async () => {
    const { events, annotate } = collect()
    const tool = createVerifyWorkTool({
      annotate,
      runVerifier: async () => { throw new Error('HTTP 400 upstream_error') },
    })
    const out = await tool.run({ claim: 'x' })
    expect(out.kind).toBe('error')
    expect(events.map((e) => e.type)).toEqual(['subagent/start', 'subagent/report'])
    const report = events[1]!
    if (report.type !== 'subagent/report') throw new Error('类型收窄')
    expect(report.result).toContain('HTTP 400')
    expect(report).toMatchObject({ status: 'failed', failureKind: 'subagent-error' })
  })

  it('★ 截断 → 降级 inconclusive：即使验证者已打过 VERDICT: verified，也不算通过', async () => {
    const { events, annotate } = collect()
    const tool = createVerifyWorkTool({
      annotate,
      runVerifier: async ({ verifierId }) => ({
        reply: 'VERDICT: verified\n证据：我看了一眼，应该没问题',
        logFile: `/tmp/${verifierId}.jsonl`,
        verifierId,
        turns: 7,
        stopReason: 'budget-turns',
        stopNote: '验证者未跑完：budget-turns（上限 7 轮（DALUO_VERIFY_MAX_TURNS 可放宽））——没跑完的验证不当作通过。',
      }),
    })
    const out = await tool.run({ claim: 'a.ts 已改' })
    const text = out.kind === 'success' ? String(out.output) : ''
    expect(text).toContain('独立验证结果：inconclusive')
    expect(text).toContain('未跑完')
    expect(text).toContain('DALUO_VERIFY_MAX_TURNS')
    const v = events[1]!
    if (v.type !== 'verify/verdict') throw new Error('类型收窄')
    expect(v.verdict).toBe('inconclusive') // 降级：不跑完就不算通过
    expect(v.stopReason).toBe('budget-turns')
    expect(v.turns).toBe(7)
  })

  it('成本行：轮数与 token 账打在结果里（父级能看见验证花了多少）', async () => {
    const tool = createVerifyWorkTool({
      runVerifier: async ({ verifierId }) => ({
        reply: 'VERDICT: verified\n证据：ok',
        logFile: `/tmp/${verifierId}.jsonl`,
        verifierId,
        turns: 12,
        usage: { promptTokens: 34_000, completionTokens: 2_100 },
      }),
    })
    const out = await tool.run({ claim: 'x' })
    const text = out.kind === 'success' ? String(out.output) : ''
    expect(text).toContain('12 轮')
    expect(text).toContain('prompt 34k / completion 2k tokens')
  })

  it('★ 同主张 + 同主体指纹 → 第二次**不重跑**（复用既有结论 + reused 事件）', async () => {
    const { events, annotate } = collect()
    const runVerifier = vi.fn(async ({ verifierId }: { verifierId: string }) => ({
      reply: 'VERDICT: verified\n证据：npx vitest run → 3 passed',
      logFile: `/tmp/${verifierId}.jsonl`,
      verifierId,
      turns: 3,
    }))
    const tool = createVerifyWorkTool({
      annotate,
      runVerifier,
      subjectOf: async (artifacts) => ({ artifacts: [...artifacts], hash: 'hash-unchanged' }),
    })
    const first = await tool.run({ claim: 'a.ts 已改且测试全绿', artifacts: ['src/a.ts'] })
    const second = await tool.run({ claim: 'a.ts 已改且测试全绿', artifacts: ['src/a.ts'] })
    expect(runVerifier).toHaveBeenCalledTimes(1) // 只真跑一次
    const firstText = first.kind === 'success' ? String(first.output) : ''
    const secondText = second.kind === 'success' ? String(second.output) : ''
    expect(firstText).toContain('独立验证结果：verified')
    expect(secondText).toContain('独立验证结果：verified')
    expect(secondText).toContain('未重跑')
    expect(secondText).toContain('hash-unchanged')
    // 复用也落事件（reused: true）——否则「改动写回同样内容」时完成门看不到新结论而活锁
    const verdicts = events.filter((e) => e.type === 'verify/verdict')
    expect(verdicts).toHaveLength(2)
    const reusedEvent = verdicts[1]!
    if (reusedEvent.type !== 'verify/verdict') throw new Error('类型收窄')
    expect(reusedEvent.reused).toBe(true)
    expect(reusedEvent.verdict).toBe('verified')
    expect(reusedEvent.subjectHash).toBe('hash-unchanged')
  })

  it('主体指纹变了 → 必须重跑（旧结论对新主体无效）', async () => {
    const runVerifier = vi.fn(async ({ verifierId }: { verifierId: string }) => ({
      reply: 'VERDICT: verified\n证据：ok',
      logFile: `/tmp/${verifierId}.jsonl`,
      verifierId,
    }))
    let h = 'h1'
    const tool = createVerifyWorkTool({
      runVerifier,
      subjectOf: async (artifacts) => ({ artifacts: [...artifacts], hash: h }),
    })
    await tool.run({ claim: 'x' })
    h = 'h2'
    await tool.run({ claim: 'x' })
    expect(runVerifier).toHaveBeenCalledTimes(2)
  })

  it('拿不到指纹 → 只做在跑去重，**绝不**复用（没有「主体未变」的依据）', async () => {
    const runVerifier = vi.fn(async ({ verifierId }: { verifierId: string }) => ({
      reply: 'VERDICT: verified\n证据：ok',
      logFile: `/tmp/${verifierId}.jsonl`,
      verifierId,
    }))
    const tool = createVerifyWorkTool({ runVerifier, subjectOf: async (artifacts) => ({ artifacts: [...artifacts] }) })
    await tool.run({ claim: 'x' })
    await tool.run({ claim: 'x' })
    expect(runVerifier).toHaveBeenCalledTimes(2)
  })

  it('在跑去重：同键并发 → 验证者只跑一次（两个调用共享同一份结果）', async () => {
    const { events, annotate } = collect()
    let releases: (() => void) | undefined
    const gate = new Promise<void>((r) => { releases = r })
    const runVerifier = vi.fn(async ({ verifierId }: { verifierId: string }) => {
      await gate
      return { reply: 'VERDICT: verified\n证据：ok', logFile: `/tmp/${verifierId}.jsonl`, verifierId }
    })
    const tool = createVerifyWorkTool({
      annotate,
      runVerifier,
      subjectOf: async (artifacts) => ({ artifacts: [...artifacts], hash: 'same' }),
    })
    const [a, b] = [tool.run({ claim: 'x' }), tool.run({ claim: 'x' })]
    releases?.()
    const [ra, rb] = await Promise.all([a, b])
    expect(runVerifier).toHaveBeenCalledTimes(1)
    expect(ra.kind === 'success' ? String(ra.output) : '').toContain('verified')
    expect(rb.kind === 'success' ? String(rb.output) : '').toBe(ra.kind === 'success' ? String(ra.output) : '')
    // 只落一次运行的事件（start + verdict）；第二个调用没有自己的验证者会话
    expect(events.filter((e) => e.type === 'subagent/start')).toHaveLength(1)
    expect(events.filter((e) => e.type === 'verify/verdict')).toHaveLength(1)
  })

  it('只缓存 verified：inconclusive / falsified 不复用（环境或产物可能已变）', async () => {
    for (const v of ['inconclusive', 'falsified'] as const) {
      const runVerifier = vi.fn(async ({ verifierId }: { verifierId: string }) => ({
        reply: `VERDICT: ${v}\n证据：ok`,
        logFile: `/tmp/${verifierId}.jsonl`,
        verifierId,
      }))
      const tool = createVerifyWorkTool({ runVerifier, subjectOf: async (artifacts) => ({ artifacts: [...artifacts], hash: 'same' }) })
      await tool.run({ claim: 'x' })
      await tool.run({ claim: 'x' })
      expect(runVerifier, v).toHaveBeenCalledTimes(2)
    }
  })

  it('未注入 annotate → 照常返回结果（嵌入方可不落痕，不因缺依赖报错）', async () => {
    const tool = createVerifyWorkTool({ runVerifier: async () => reply('VERDICT: verified') })
    expect((await tool.run({ claim: 'x' })).kind).toBe('success')
  })
})
