import { describe, expect, it } from 'vitest'

import {
  createStallWatchdog,
  decideStall,
  deriveStallThreshold,
  initialStallState,
  isProgress,
  noteLiveness,
  noteProgress,
  STALL_THRESHOLD,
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

/**
 * 静默判死**阈值**的推导（`spec/stall-watchdog.md`「阈值」；`P0-03` 第一件）。
 *
 * 上游口径（E §3#4，`agent/worker-liveness.ts:39-70`）：事故 = **4 个 scout 在同一窗口被 90s
 * 静默扫描齐杀**（会话 `2058615c`），而 thinking worker 的 API 首字节预算本身就是 90s
 * （slow provider 180s）**再加** 60s/100k 输入 token。修法 = 基础首字节 + 规模上浮余量（**3 桶**）
 * + 一次内部重试窗口（30s），并明确「**worker 因静默被收，不因干得久被收**」。
 */
describe('静默阈值推导（P0-03 第一件：慢 ≠ 死）', () => {
  it('★ 事故样本：351k token 的合法等待（270s）**不再被杀**（90s + 3 桶 ×60s + 30s = 300s）', () => {
    const t = deriveStallThreshold({ inputTokens: 351_000 })
    expect(t.ms).toBe(300_000)
    expect(t.ms, '事故里那条合法等了 270s 的请求必须活下来').toBeGreaterThan(270_000)
    expect(t.sizeBucket).toBe(3)
    // 可解释：分项能拼出「为什么是 300s」（第三个缺口就是「不可解释」）
    expect(t.parts.map((p) => p.ms)).toEqual([90_000, 180_000, 30_000])
  })

  it('★ 规模上浮是**三桶**（不是线性外推）：100k/200k/300k 逐档 +60s，超 300k 不再涨', () => {
    const 档 = (n: number): number => deriveStallThreshold({ inputTokens: n }).ms
    expect(档(0)).toBe(120_000) // 基础 90s + 重试窗 30s
    expect(档(99_999)).toBe(120_000)
    expect(档(100_000)).toBe(180_000) // 第 1 桶
    expect(档(200_000)).toBe(240_000) // 第 2 桶
    expect(档(300_000)).toBe(300_000) // 第 3 桶
    expect(档(3_000_000), '线性外推会把阈值抬到无限——桶数封顶').toBe(300_000)
  })

  it('★ slow provider 档：基础首字节 90s → 180s，同输入下正好多 90s', () => {
    const 快 = deriveStallThreshold({ inputTokens: 150_000 })
    const 慢 = deriveStallThreshold({ inputTokens: 150_000, provider: 'slow' })
    expect(慢.ms - 快.ms).toBe(STALL_THRESHOLD.slowBaseMs - STALL_THRESHOLD.baseMs)
    expect(慢.base).toBe('slow')
    expect(快.base).toBe('default')
  })

  it('★ 内部重试窗口计入：每次重试加一个窗口（上游 30s）', () => {
    const 零 = deriveStallThreshold({ inputTokens: 0 })
    const 一 = deriveStallThreshold({ inputTokens: 0, retries: 1 })
    expect(一.ms - 零.ms).toBe(STALL_THRESHOLD.retryWindowMs)
  })

  it('★ 有上界（不无限等）且**如实标注被截断**；下界 = 基础 + 重试窗', () => {
    const t = deriveStallThreshold({ inputTokens: 10_000_000, provider: 'slow', retries: 100 })
    expect(t.ms).toBe(STALL_THRESHOLD.ceilingMs)
    expect(t.parts.some((p) => p.label.includes('上界')), '被上界截断要如实记').toBe(true)
    const 下界 = deriveStallThreshold({ inputTokens: undefined })
    expect(下界.ms).toBe(STALL_THRESHOLD.baseMs + STALL_THRESHOLD.retryWindowMs)
  })

  it('★ 输入规模未知 ⇒ 按基础值算，并**如实标注**（不装知道）', () => {
    const t = deriveStallThreshold({})
    expect(t.sizeBucket).toBe(0)
    expect(t.basis).toBe('floor')
    expect(deriveStallThreshold({ inputTokens: 5_000 }).basis).toBe('measured')
  })

  it('非法值 fail loud（负 / 小数 / NaN），不静默夹取', () => {
    for (const bad of [-1, 1.5, Number.NaN]) {
      expect(() => deriveStallThreshold({ inputTokens: bad }), String(bad)).toThrow()
      expect(() => deriveStallThreshold({ retries: bad }), String(bad)).toThrow()
    }
  })

  /**
   * ★ **开枪次序**（`P0-03` 第四件）：外层必须严格晚于内层 + grace。
   * 真实形态：默认推导给小任务 120s，而 LLM 首字节超时**也是** 120s ⇒ 等值即竞态；
   * 把内层传进来之后，阈值被**抬到** 120s + 30s grace = 150s。
   */
  it('★ 内层被抬进阈值：小任务从「120s == 内层」抬到 150s；大任务本就更大 ⇒ 不变', () => {
    const 内层 = [90_000, 120_000, 600_000] // 流式 idle / 首字节 / 命令超时
    const 小 = deriveStallThreshold({ inputTokens: 0, innerTimeoutsMs: 内层 })
    expect(小.ms, '必须严格晚于内层（600s）+ grace 30s').toBe(630_000)
    expect(小.parts.some((p) => p.label.includes('阶梯下限'))).toBe(true)
    // 大任务公式值 300s **小于** 阶梯下限 ⇒ 仍被抬到 630s（不因为「公式够大」就跳过阶梯校验）
    const 大 = deriveStallThreshold({ inputTokens: 351_000, innerTimeoutsMs: 内层 })
    expect(大.ms).toBe(630_000)
    // 内层只有小值时，公式值更大 ⇒ 阶梯不参与
    const 内层小 = [90_000]
    expect(deriveStallThreshold({ inputTokens: 351_000, innerTimeoutsMs: 内层小 }).ms).toBe(300_000)
    // 不传内层 ⇒ 老行为（兼容既有装配）
    expect(deriveStallThreshold({ inputTokens: 0 }).ms).toBe(120_000)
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
