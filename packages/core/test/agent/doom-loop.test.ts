import { describe, expect, it } from 'vitest'

import {
  DEFAULT_WAIT_CAP,
  DOOM_LOOP_THRESHOLD,
  入参摘要,
  调用指纹,
  是等待结果,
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

/**
 * 等待语义（2026-10-22，GitHub issue #1；`spec/repeat-reminder.md` 决策 10）。
 *
 * 事故形态（真实）：让模型跑一遍构建 → `bash("<poll>")` 连打到部署完为止，**入参一字不改**。
 * 旧判据只看「同工具 + 同参连续」，第 3 次就弹确认（headless 直接 fail-closed 报错）——
 * 用户明明在等一件正确的事，却被自己的重复门掐死。豁免的判据是**工具自报**
 * （`ToolOutcome.success.unchanged`），不是门按「只读 + 结果相同」去推断（那会放走 2026-09-14 事故）。
 */
describe('等待语义：工具自报 unchanged 的同参重复不算打转', () => {
  const 在等 = async () => ({ kind: 'success' as const, output: 'still running', unchanged: true as const })

  it('★ 事故回归：连续 10 次自报在等 ⇒ 一次都不问、也不报错（headless 同样不掐）', async () => {
    const listener = createDoomLoopListener() // 无 confirm 通道：旧行为下第 3 次就 error
    const 真跑: number[] = []
    for (let i = 1; i <= 10; i += 1) {
      const r = await listener(exec('bash', { command: 'poll-deploy' }), async () => { 真跑.push(i); return 在等() })
      expect(r.kind, `第 ${i} 次不该被拦`).toBe('success')
    }
    expect(真跑).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it('★ 只认自报：结果相同但**没有** unchanged ⇒ 第 3 次照旧问（不放走 2026-09-14 事故形态）', async () => {
    let 问次数 = 0
    const listener = createDoomLoopListener({ confirm: async () => { 问次数 += 1; return true } })
    // 完全相同的入参 + 完全相同的输出，但工具没说自己在等 ⇒ 这就是打转
    for (let i = 1; i <= 3; i += 1) await listener(exec('read_file', { path: '/a' }), 成功)
    expect(问次数).toBe(1)
  })

  it('世界动了（下一轮不自报在等）⇒ 从 1 重新数，不是接着等待之前的账', async () => {
    let 问次数 = 0
    const listener = createDoomLoopListener({ confirm: async () => { 问次数 += 1; return true } })
    for (let i = 1; i <= 5; i += 1) await listener(exec('bash', { command: 'poll' }), 在等)
    // **豁免依据是「上一次的结果」**（门在执行前判，这次跑完才知道它是不是在等）⇒ 世界刚动的那一次
    // 仍按上一次「在等」豁免。这一拍偏移是判据本身的性质，不是缺陷：读结果的时机在确认之后，
    // 想消掉它只能靠「只读 + 结果相同」去推断，而那正是 2026-09-14 事故的形态（不做）。
    await listener(exec('bash', { command: 'poll' }), 成功)
    expect(问次数, '刚动过的那一次仍走上一次的豁免').toBe(0)
    await listener(exec('bash', { command: 'poll' }), 成功)
    expect(问次数, '新链第 1 次').toBe(0)
    await listener(exec('bash', { command: 'poll' }), 成功)
    expect(问次数, '新链第 2 次仍不问').toBe(0)
    await listener(exec('bash', { command: 'poll' }), 成功)
    expect(问次数, '新链第 3 次才问（等待期的账已清零，不是接着往下累）').toBe(1)
  })

  it('等待有上限：等够 waitCap 次后落回普通判定（不新开终态，用既有阈值收尾）', async () => {
    const listener = createDoomLoopListener({ waitCap: 2 }) // 无 confirm ⇒ 落回后 fail-closed
    const 结果: string[] = []
    for (let i = 1; i <= 6; i += 1) {
      const r = await listener(exec('bash', { command: 'poll' }), async () => { 结果.push(`跑${i}`); return 在等() })
      if (r.kind === 'error') 结果.push(`拒${i}`)
    }
    // 实测的豁免窗口是 `cap + 1` 次：第 1 次调用时门还没有「上次结果」，必然按普通计数（连 1）。
    // 之后 cap 次走豁免，再往后落回普通判定 —— 数到阈值那一次 fail-closed 报错。
    expect(结果, '等待窗口内真跑，超上限后由既有重复门收尾').toEqual([
      '跑1', '跑2', '跑3', '跑4', '跑5', '拒6',
    ])
  })

  it('被拒是**结果**、不是等待：拒绝之后不许因为「上次在等」把已拒的调用重新放行', async () => {
    const listener = createDoomLoopListener({ confirm: async () => false })
    await listener(exec('read_file', { path: '/a' }), 成功)
    await listener(exec('read_file', { path: '/a' }), 成功)
    const 拒 = await listener(exec('read_file', { path: '/a' }), 在等)
    expect(拒.kind).toBe('error')
    // 关键：`不执行` 分支必须记「没在等」——否则下一次会走等待豁免，把用户的拒绝悄悄绕过
    const 又 = await listener(exec('read_file', { path: '/a' }), 在等)
    expect(又.kind, '拒绝不被下一次调用当成等待而重放').toBe('error')
  })
})

describe('是等待结果（判据本体，两个门共用）', () => {
  it('只认 success + unchanged === true', () => {
    expect(是等待结果({ kind: 'success', output: 'x', unchanged: true })).toBe(true)
    expect(是等待结果({ kind: 'success', output: 'x' })).toBe(false)
    expect(是等待结果({ kind: 'error', message: 'x' })).toBe(false)
  })

  it('默认上限 60：等满一轮仍豁免，超上限后按普通重复的门收尾', async () => {
    // **独立来源**（spec/repeat-reminder.md 决策 10 写的默认值）：先钉常量，再拿它当循环边界。
    // 直接 `for (i <= DEFAULT_WAIT_CAP)` 会把常量改成 Infinity 的变异变成死循环而不是红——
    // 变异改崩不算证据，判据必须能「当场红」。
    const CAP = 60
    expect(DEFAULT_WAIT_CAP).toBe(CAP)
    const listener = createDoomLoopListener() // 真实默认值 + 无 confirm（落回即 fail-closed）
    const 在等 = async () => ({ kind: 'success' as const, output: 'waiting', unchanged: true as const })
    for (let i = 1; i <= CAP; i += 1) {
      const r = await listener(exec('bash', { command: 'poll' }), 在等)
      expect(r.kind, `等待第 ${i} 次仍豁免`).toBe('success')
    }
    // 落回普通判定：等待期把链清零了，故从 1 重新数 → 阈值那一次才报错。
    // 第 1 次调用不在豁免窗口里（那时门还没有上次结果），所以豁免窗口是 `DEFAULT_WAIT_CAP` 次，
    // 落回再跑满一轮阈值。
    const 之后: string[] = []
    for (let i = 1; i <= DOOM_LOOP_THRESHOLD + 1; i += 1) {
      const r = await listener(exec('bash', { command: 'poll' }), 在等)
      之后.push(r.kind)
    }
    expect(之后, '落回后跑满阈值，交给既有重复门收尾').toEqual([
      'success', 'success', 'success', 'error',
    ])
  })
})
