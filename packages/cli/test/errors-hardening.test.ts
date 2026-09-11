import { describe, expect, it } from 'vitest'

import { classifyCliError } from '../src/errors.ts'

/**
 * daluo 自审自身代码时发现的真 bug（首次真实使用验证的产出）。
 * 这些用例此前**不存在**——正因如此，795 个单测全绿也没抓到它们。
 */

describe('cause 链防护（自审 #2）', () => {
  it('自引用 cause → 不死循环，正常返回', () => {
    const e = new Error('boom')
    e.cause = e
    // 此前 collectMessages 的 while 会无限循环（`cur` 永远是新 Error 实例判定为真但不终止）
    const c = classifyCliError(e)
    expect(c.kind).toBeDefined()
  })

  it('超长 cause 链 → 不死循环（深度上限）', () => {
    let e: Error = new Error('root')
    for (let i = 0; i < 1000; i++) e = new Error(`level-${i}`, { cause: e })
    expect(classifyCliError(e).kind).toBeDefined()
  })

  it('环状 cause（A→B→A）→ 不死循环', () => {
    const a = new Error('a')
    const b = new Error('b', { cause: a })
    a.cause = b
    expect(classifyCliError(a).kind).toBeDefined()
  })
})

describe('用户中断 ≠ 超时（自审 #4）', () => {
  it('Ctrl-C 的 AbortError → 不提示「可重试」', () => {
    const abort = new Error('This operation was aborted')
    abort.name = 'AbortError'
    const c = classifyCliError(abort)
    // 用户主动中断：不该归 timeout、不该建议重试
    expect(c.kind).not.toBe('timeout')
    expect(c.hint ?? '').not.toContain('可重试')
  })

  it('真实超时（TimeoutError）→ 仍是 timeout 类', () => {
    const t = new Error('request timed out')
    t.name = 'TimeoutError'
    expect(classifyCliError(t).kind).toBe('timeout')
  })
})

describe('unknown 分支不重复输出（自审 #9）', () => {
  it('unknown → hint 不为 message 本身（避免「daluo: X / 提示：X」打两遍）', () => {
    const c = classifyCliError(new Error('something unexpected'))
    expect(c.hint).not.toBe('something unexpected')
  })
})

describe('hint 不得指向不存在的配置（自审 #3）', () => {
  it('timeout hint 不出现 API_TIMEOUT_MS（全仓无代码读它）', () => {
    const t = new Error('request timed out')
    t.name = 'TimeoutError'
    expect(classifyCliError(t).hint ?? '').not.toContain('API_TIMEOUT_MS')
  })
})
