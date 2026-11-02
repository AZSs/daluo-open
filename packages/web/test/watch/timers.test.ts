import { describe, expect, it } from 'vitest'

import { createCoalescedBatch, createTrailingDebounce, type TimerLike } from '../../src/watch/timers.ts'

/**
 * 抖动合并的判据。两个合并器对应旧页两处**不同**的语义（`packages/server/src/ui/page.js`）：
 * - git 重取：固定窗口 600ms，第一次变更开窗、同窗口内合并，**最多跑一次**（`page.js:2275-2286`）；
 * - 版本探针：尾随去抖 800ms，每条变更重开窗，安静满 800ms 才探一次（`page.js:7432-7436`）。
 *
 * 定时器是注入的假时钟 ⇒ 判据不跟真实 setTimeout 赛跑，也就能真正钉住「窗口内只跑一次」。
 * 「违规样本 → 变红」的记录写在任务报告里（把 coalesce 改成每次 push 立即 run ⇒ 第一条判据红）。
 */
function fakeClock(): {
  timer: TimerLike
  fireNext(): boolean
  fireAll(): number
  pending(): number
} {
  let nextId = 0
  const timers = new Map<number, () => void>()
  const timer: TimerLike = {
    set(callback: () => void): unknown {
      nextId += 1
      timers.set(nextId, callback)
      return nextId
    },
    clear(handle: unknown): void {
      timers.delete(handle as number)
    },
  }
  return {
    timer,
    fireNext(): boolean {
      const first = [...timers.entries()][0]
      if (first === undefined) return false
      timers.delete(first[0])
      first[1]()
      return true
    },
    fireAll(): number {
      const all = [...timers.values()]
      timers.clear()
      for (const callback of all) callback()
      return all.length
    },
    pending(): number {
      return timers.size
    },
  }
}

describe('createCoalescedBatch：固定窗口（旧页 gitWatchTimer 语义）', () => {
  it('★ 同一窗口内来三条 ⇒ 只跑一次，且三条都在同一批里', () => {
    const clock = fakeClock()
    const batches: string[][] = []
    const batch = createCoalescedBatch<string>({
      windowMs: 600,
      timer: clock.timer,
      run: (items) => batches.push(items),
    })
    batch.push('a')
    batch.push('b')
    batch.push('c')
    expect(clock.pending()).toBe(1)
    expect(batches).toEqual([])
    clock.fireAll()
    expect(batches).toEqual([['a', 'b', 'c']])
  })

  it('★ 同一项重复 push 只留一份（旧页 gitWatch待办 按页去重）', () => {
    const clock = fakeClock()
    const batches: string[][] = []
    const batch = createCoalescedBatch<string>({
      windowMs: 600,
      timer: clock.timer,
      run: (items) => batches.push(items),
    })
    batch.push('git')
    batch.push('git')
    batch.push('git')
    clock.fireAll()
    expect(batches).toEqual([['git']])
  })

  it('★ 窗口内后续 push **不推迟**开窗（固定窗口；尾随去抖会在第二个用例里相反）', () => {
    const clock = fakeClock()
    const runs: number[] = []
    const batch = createCoalescedBatch<string>({
      windowMs: 600,
      timer: clock.timer,
      run: () => runs.push(1),
    })
    batch.push('a')
    // 窗口未到时又来一条：窗口仍是**第一次**那个，不重开 ⇒ 定时器数还是 1 个。
    batch.push('b')
    expect(clock.pending()).toBe(1)
    clock.fireAll()
    expect(runs).toHaveLength(1)
    // 跑完之后新的一条开新窗口（不是「本窗口内永远只跑一次」那种错实现）。
    batch.push('c')
    expect(clock.pending()).toBe(1)
    clock.fireAll()
    expect(runs).toHaveLength(2)
  })

  it('★ cancel 后不再跑（页卸载/切走时不偷偷发请求）', () => {
    const clock = fakeClock()
    const runs: number[] = []
    const batch = createCoalescedBatch<string>({
      windowMs: 600,
      timer: clock.timer,
      run: () => runs.push(1),
    })
    batch.push('a')
    batch.cancel()
    expect(clock.pending()).toBe(0)
    expect(batch.pending()).toBe(false)
    clock.fireAll()
    expect(runs).toEqual([])
  })
})

describe('createTrailingDebounce：尾随去抖（旧页 scheduleVersionProbe 语义）', () => {
  it('★ 窗口内来三条 ⇒ 每次重开窗，最终只探一次', () => {
    const clock = fakeClock()
    let runs = 0
    const debounce = createTrailingDebounce({ delayMs: 800, timer: clock.timer, run: () => (runs += 1) })
    debounce.schedule()
    debounce.schedule()
    debounce.schedule()
    expect(clock.pending()).toBe(1)
    clock.fireAll()
    expect(runs).toBe(1)
    expect(debounce.pending()).toBe(false)
  })

  it('★ 跑过之后还能再排（下一次变更照常探）', () => {
    const clock = fakeClock()
    let runs = 0
    const debounce = createTrailingDebounce({ delayMs: 800, timer: clock.timer, run: () => (runs += 1) })
    debounce.schedule()
    clock.fireAll()
    debounce.schedule()
    clock.fireAll()
    expect(runs).toBe(2)
  })

  it('★ cancel 之后不再跑', () => {
    const clock = fakeClock()
    let runs = 0
    const debounce = createTrailingDebounce({ delayMs: 800, timer: clock.timer, run: () => (runs += 1) })
    debounce.schedule()
    debounce.cancel()
    expect(clock.pending()).toBe(0)
    clock.fireAll()
    expect(runs).toBe(0)
  })
})
