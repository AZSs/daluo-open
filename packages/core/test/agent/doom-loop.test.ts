import { describe, expect, it } from 'vitest'

import {
  DOOM_LOOP_THRESHOLD,
  入参摘要,
  调用指纹,
  重复调用记录器,
  createDoomLoopListener,
} from '../../src/agent/doom-loop.ts'

/**
 * 重复调用检测（刀63）的判据。
 *
 * 门要能红在哪、为什么长这样，都写在 `src/agent/doom-loop.ts` 的文件头（口径对齐 opencode 的
 * `doom_loop`：`DOOM_LOOP_THRESHOLD = 3`，同工具 + 全等入参连续 3 次）。这里只钉**行为**：
 * 第几次问、允许之后是否还问、拒绝之后是否反复问、换一个调用是否清零、没通道时是不是 fail-closed。
 */

const exec = (toolName: string, input: unknown) => ({ toolCallId: 'c', toolName, input })
const 成功 = async () => ({ kind: 'success' as const, output: 'ok' })

describe('指纹：同一个调用换键序也算同一个', () => {
  it('键序无关、嵌套对象同样稳定', () => {
    expect(调用指纹('edit', { path: '/a', old: 'x' })).toBe(调用指纹('edit', { old: 'x', path: '/a' }))
    expect(调用指纹('edit', { a: { x: 1, y: 2 } })).toBe(调用指纹('edit', { a: { y: 2, x: 1 } }))
  })

  it('不同工具名 / 不同值 ⇒ 不同指纹（否则会误报"重复"）', () => {
    expect(调用指纹('read_file', { path: '/a' })).not.toBe(调用指纹('write_file', { path: '/a' }))
    expect(调用指纹('bash', { command: 'ls a' })).not.toBe(调用指纹('bash', { command: 'ls b' }))
  })
})

describe('重复调用记录器：只数"尾巴上的连续相同"', () => {
  it('A A A → 1 2 3；换个调用立刻回到 1', () => {
    const 记录 = new 重复调用记录器()
    expect([1, 2, 3].map(() => 记录.push('A'))).toEqual([1, 2, 3])
    expect(记录.push('B')).toBe(1)
    expect(记录.push('A')).toBe(1)
  })
})

describe('保持入参摘要可读（它要进确认条）', () => {
  it('取字符串字段、压平空白、有界', () => {
    expect(入参摘要({ command: '  npm   test ' })).toBe('npm test')
    expect(入参摘要({ path: '/a/b', content: 'x' })).toContain('/a/b')
    expect(入参摘要('x'.repeat(500)).length).toBeLessThanOrEqual(161)
    expect(入参摘要(undefined)).toBe('')
  })
})

describe('createDoomLoopListener（tools/execute listener）', () => {
  it(`前 ${DOOM_LOOP_THRESHOLD - 1} 次不问，第 ${DOOM_LOOP_THRESHOLD} 次执行前问一句`, async () => {
    const 问: string[] = []
    const listener = createDoomLoopListener({ confirm: async (q) => { 问.push(q); return true } })
    const 执行: number[] = []
    for (let i = 1; i <= 3; i += 1) {
      await listener(exec('read_file', { path: '/a' }), async () => { 执行.push(i); return 成功() })
    }
    expect(执行, '三次都真的执行了（问只是问，不是拦）').toEqual([1, 2, 3])
    expect(问).toHaveLength(1)
    expect(问[0], '问句要说清重复的是哪件事').toContain('read_file')
    expect(问[0]).toContain('/a')
    expect(问[0]).toContain('第 3 次')
    expect(问[0], '要说出"为什么值得停一下"').toContain('世界没有变')
  })

  it('允许之后**同一次连续重复里不再问**（否则它自己成了骚扰源）', async () => {
    let 问次数 = 0
    const listener = createDoomLoopListener({ confirm: async () => { 问次数 += 1; return true } })
    for (let i = 1; i <= 6; i += 1) await listener(exec('read_file', { path: '/a' }), 成功)
    expect(问次数).toBe(1)
  })

  it('拒绝 ⇒ 不执行，且**后续同指纹直接报错不再问**', async () => {
    let 问次数 = 0
    const listener = createDoomLoopListener({ confirm: async () => { 问次数 += 1; return false } })
    for (let i = 1; i <= 2; i += 1) await listener(exec('read_file', { path: '/a' }), 成功)
    const 拒 = await listener(exec('read_file', { path: '/a' }), 成功)
    expect(拒.kind).toBe('error')
    if (拒.kind === 'error') expect(拒.message).toContain('用户拒绝继续重复')
    const 后续 = await listener(exec('read_file', { path: '/a' }), 成功)
    expect(后续.kind).toBe('error')
    expect(问次数, '同一件事不该问第三遍').toBe(1)
  })

  it('中间插了别的调用 ⇒ 连续计数清零，重新数', async () => {
    let 问次数 = 0
    const listener = createDoomLoopListener({ confirm: async () => { 问次数 += 1; return true } })
    await listener(exec('read_file', { path: '/a' }), 成功)
    await listener(exec('read_file', { path: '/a' }), 成功)
    await listener(exec('bash', { command: 'ls' }), 成功) // 打断
    await listener(exec('read_file', { path: '/a' }), 成功)
    await listener(exec('read_file', { path: '/a' }), 成功)
    expect(问次数, '被打断后只有 2 连，不该问').toBe(0)
    await listener(exec('read_file', { path: '/a' }), 成功)
    expect(问次数, '重新数到第 3 次才问（打断不是暂停）').toBe(1)
  })

  it('没有确认通道（headless）⇒ 第 3 次 fail-closed 报错，不是放行', async () => {
    const listener = createDoomLoopListener()
    const 结果: string[] = []
    for (let i = 1; i <= 3; i += 1) {
      const r = await listener(exec('read_file', { path: '/a' }), async () => { 结果.push(`跑${i}`); return 成功() })
      if (r.kind === 'error') 结果.push('拒')
    }
    expect(结果).toEqual(['跑1', '跑2', '拒'])
  })

  it('换了入参就算新调用（同一个工具换个文件不算重复）', async () => {
    let 问次数 = 0
    const listener = createDoomLoopListener({ confirm: async () => { 问次数 += 1; return true } })
    for (const p of ['/a', '/b', '/c', '/d']) await listener(exec('read_file', { path: p }), 成功)
    expect(问次数).toBe(0)
  })
})
