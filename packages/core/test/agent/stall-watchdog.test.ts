import { describe, expect, it } from 'vitest'

import {
  createStallWatchdog,
  decideStall,
  initialStallState,
  isProgress,
  noteLiveness,
  noteProgress,
  DEFAULT_STALL_LIMITS,
  type StallLimits,
  type StallScheduler,
} from '../../src/agent/stall-watchdog.ts'

/**
 * 停顿看门狗的续跑配额（`spec/stall-watchdog.md`；`P0-03` 第三件）。
 *
 * 上游口径（E §3#15）：三档配额 + **抑制时不消耗状态** + **流式中间更新不得计入**。
 * 判据全部用**显式 `now`** 驱动（纯函数），driver 用注入的假调度器 ⇒ 不依赖真定时器、不 flaky。
 */

const 迷你: StallLimits = { noLivenessMs: 100, consecutive: 3, sessionTotal: 12, denseWindowMs: 50 }

describe('策略（纯函数）', () => {
  it('★ 只有 tool_call / tool_result 算 progress；模型增量**不算**（长输出不得伪装成进展）', () => {
    expect(isProgress('tool_call')).toBe(true)
    expect(isProgress('tool_result')).toBe(true)
    expect(isProgress('model_delta')).toBe(false)
  })

  it('★ 还没到阈值 ⇒ none（不动状态）；到了才 recover', () => {
    const s0 = initialStallState(0)
    expect(decideStall({ state: s0, now: 99, limits: 迷你 })).toEqual({ action: 'none' })
    const d = decideStall({ state: s0, now: 100, limits: 迷你 })
    expect(d.action).toBe('recover')
    if (d.action !== 'recover') return
    expect(d.state.consecutive).toBe(1)
    expect(d.state.notices).toBe(1)
  })

  it('★ **抑制时不消耗任何计数器**（等审批/等输入期间不烧配额）——逐字段钉住', () => {
    // 先烧到一个中间态（有过一次停顿），再压着抑制反复判
    const 一次 = decideStall({ state: initialStallState(0), now: 100, limits: 迷你 })
    const 中间 = 一次.action === 'recover' ? 一次.state : initialStallState(0)
    for (const now of [200, 300, 400, 500]) {
      const d = decideStall({ state: 中间, now, suppressed: true, limits: 迷你 })
      expect(d).toEqual({ action: 'none' })
    }
    // 抑制解除后仍从原状态继续（配额没被烧掉）
    const 解除 = decideStall({ state: 中间, now: 600, limits: 迷你 })
    expect(解除.action).toBe('recover')
    if (解除.action !== 'recover') return
    expect(解除.state.consecutive).toBe(2)
    expect(解除.state.sessionTotal, '只被烧过 0 次（第一次不密集）').toBe(0)
  })

  it('★ 密集才消耗会话配额：两次停顿挨得近 ⇒ sessionTotal+1；隔得远 ⇒ 不加', () => {
    let s = initialStallState(0)
    const 一 = decideStall({ state: s, now: 100, limits: 迷你 }) // 首次：没有「上一次」⇒ 不算密集
    if (一.action !== 'recover') throw new Error('应判死')
    expect(一.dense).toBe(false)
    expect(一.state.sessionTotal).toBe(0)
    s = 一.state
    const 二 = decideStall({ state: s, now: 130, limits: 迷你 }) // 距上次判死 30ms < 50ms ⇒ 密集
    if (二.action !== 'recover') throw new Error('应判死')
    expect(二.dense).toBe(true)
    expect(二.state.sessionTotal).toBe(1)
    const 三 = decideStall({ state: noteProgress(二.state, 200), now: 1000, limits: 迷你 }) // 隔很久 ⇒ 不密
    if (三.action !== 'recover') throw new Error('应判死')
    expect(三.dense).toBe(false)
    expect(三.state.sessionTotal).toBe(1)
  })

  it('★ 真进展清零连续计数（但会话级配额**不清**）；liveness 只复位计时、不动任何计数', () => {
    const 一 = decideStall({ state: initialStallState(0), now: 100, limits: 迷你 })
    const 扣过 = 一.action === 'recover' ? 一.state : initialStallState(0)
    const 清零 = noteProgress(扣过, 150)
    expect(清零.consecutive).toBe(0)
    expect(清零.notices).toBe(0)
    expect(清零.lastActivityAt).toBe(150)
    // liveness（模型增量）只复位计时
    const 只复位 = noteLiveness(扣过, 160)
    expect(只复位.consecutive).toBe(扣过.consecutive)
    expect(只复位.lastActivityAt).toBe(160)
  })

  it('★ 连续到顶 ⇒ exhausted（consecutive）；到顶后**继续判也不改计数器**', () => {
    let s = initialStallState(0)
    for (let i = 0; i < 迷你.consecutive; i += 1) {
      const d = decideStall({ state: s, now: 100 * (i + 1) + 100 * i, limits: 迷你 })
      expect(d.action, `第 ${i + 1} 次应判死`).toBe('recover')
      if (d.action !== 'recover') return
      s = d.state
    }
    expect(s.consecutive).toBe(迷你.consecutive)
    const 顶 = decideStall({ state: s, now: 1_000_000, limits: 迷你 })
    expect(顶).toEqual({ action: 'exhausted', state: s, reason: 'consecutive' })
    const 再判 = decideStall({ state: s, now: 2_000_000, limits: 迷你 })
    expect(再判).toEqual({ action: 'exhausted', state: s, reason: 'consecutive' })
  })

  it('会话级配额也能到顶（稀疏但持续推进的一串停顿）', () => {
    const 紧: StallLimits = { ...迷你, consecutive: 999, sessionTotal: 2, denseWindowMs: 1 }
    let s = initialStallState(0)
    for (let i = 0; i < 2; i += 1) {
      s = noteLiveness(s, 0)
      const d = decideStall({ state: s, now: 1000 * (i + 1), limits: 紧 })
      expect(d.action).toBe('recover')
      if (d.action === 'recover') s = d.state
      // 密集窗口 1ms ⇒ 永远不密集 ⇒ sessionTotal 不涨
      expect(s.sessionTotal, '稀疏停顿不消耗会话配额').toBe(0)
    }
    // 手工把会话配额烧掉，验证越界那支
    const 烧掉 = { ...s, sessionTotal: 2, consecutive: 0 }
    expect(decideStall({ state: 烧掉, now: 9_999_999, limits: 紧 })).toEqual({
      action: 'exhausted',
      state: 烧掉,
      reason: 'session-total',
    })
  })
})

describe('driver（注入假调度器）', () => {
  /** 手动推进的假时钟 + 假定时器。 */
  function fakeScheduler(): { scheduler: StallScheduler; advance: (ms: number) => void; 触发次数: () => number } {
    let t = 0
    const fns: (() => void)[] = []
    return {
      scheduler: {
        now: () => t,
        setInterval: (fn) => {
          fns.push(fn)
          return fns.length
        },
        clearInterval: (h) => {
          fns[(h as number) - 1] = () => {}
        },
      },
      advance: (ms) => {
        t += ms
        for (const fn of [...fns]) fn()
      },
      触发次数: () => fns.length,
    }
  }

  it('★ 判死 ⇒ onStall（带安静时长与第几次）；到顶 ⇒ onExhausted（只发一次）+ 之后 stop 不再判', () => {
    const fake = fakeScheduler()
    const stalls: { notice: number; silentForMs: number }[] = []
    const exhausted: string[] = []
    const wd = createStallWatchdog({
      limits: 迷你,
      scheduler: fake.scheduler,
      onStall: (i) => stalls.push(i),
      onExhausted: (i) => exhausted.push(i.reason),
    })
    wd.start()
    // 每 100ms 判一次，中间不给任何 liveness ⇒ 连判 3 次（配额用尽），第 4 次到顶
    fake.advance(100)
    fake.advance(100)
    fake.advance(100)
    expect(stalls.length).toBe(3)
    expect(stalls[0]!.notice).toBe(1)
    expect(stalls[0]!.silentForMs).toBe(100)
    expect(exhausted, '还没到顶（第 4 次才到）').toEqual([])
    fake.advance(100) // 到顶后再判：不再重复回调
    expect(exhausted).toEqual(['consecutive'])
    expect(wd.exhaustedReason()).toBe('consecutive')
    wd.stop()
  })

  it('★ 有 liveness 就不判死（长生成不算卡住）；suppressed 期间也不判死', () => {
    const fake = fakeScheduler()
    let 抑制 = false
    const stalls: number[] = []
    const wd = createStallWatchdog({
      limits: 迷你,
      scheduler: fake.scheduler,
      suppressed: () => 抑制,
      onStall: () => stalls.push(1),
      onExhausted: () => {},
    })
    wd.start()
    // 每次都在阈值**之内**来一次 liveness ⇒ 永远不判死（模型增量也算活着）
    for (let i = 0; i < 5; i += 1) {
      wd.liveness()
      fake.advance(90)
    }
    expect(stalls, '有字节回来就不判死').toEqual([])
    抑制 = true
    wd.progress() // 真进展
    for (let i = 0; i < 5; i += 1) fake.advance(100)
    expect(stalls, '抑制期间不判死').toEqual([])
    抑制 = false
    fake.advance(100)
    expect(stalls.length, '解除后照判').toBe(1)
    wd.stop()
  })
})
