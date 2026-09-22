/**
 * 停顿看门狗的**续跑配额策略**（`spec/stall-watchdog.md`；路线图工作流④ / `P0-03` 的第三件）。
 *
 * **解决什么问题**：agent 卡住时（LLM 不回字节 / 工具不返回），daluo 此前**不可判定、不可恢复、
 * 不可解释**——前台子代理尤其糟：它既没有墙钟上限、也没有可用的中止信号，父级只能一直等。
 * 上游口径（tianshu `agent/watchdog-recovery-policy.ts:63`，见 `.scratch/agent-gap-research/
 * E-tianshu-source-map.md` §3#15）：**三档配额**（consecutive 3 / session-total 12 / 密集才消耗配额）
 * + **抑制时不消耗状态**（「进度保留到下一次判定」）+ **流式中间更新不得计入**。
 *
 * **两条轴要分清**（这是本模块最容易做错的地方）：
 * - **liveness（活着吗）**：任何字节回来都算 —— 包括**模型增量**。判死看的是它（没有它 = 真卡住）。
 * - **progress（有结构性推进吗）**：只有 tool_call / tool_result 算。模型增量**不算**——
 *   否则「一个长输出工具/长生成」就能把密集 stall 伪装成稀疏（上游点名的那个坑）。
 *
 * **抑制时不消耗任何计数器**是本模块的核心不变量（有判据逐字段钉）：等审批、等用户输入期间
 * 时间在走、但**不该**把配额烧掉——否则用户去倒杯水回来发现「看门狗已经放弃了」。
 */

export interface StallLimits {
  /** 多久没有 liveness 才算一次「停顿」（毫秒）。 */
  noLivenessMs: number
  /** 连续停顿次数上限（中间出现真进展即清零）。 */
  consecutive: number
  /** 会话级累计配额（**只有密集停顿消耗**）。 */
  sessionTotal: number
  /** 两次停顿相隔多近算「密集」（毫秒）。 */
  denseWindowMs: number
}

export const DEFAULT_STALL_LIMITS: StallLimits = {
  noLivenessMs: 120_000,
  consecutive: 3,
  sessionTotal: 12,
  denseWindowMs: 60_000,
}

/** 子运行外发的活动种类（runner 的进度回调）。 */
export type ActivityKind = 'tool_call' | 'tool_result' | 'model_delta'

/** 只有**结构性推进**算 progress；模型增量只是 liveness（上游点名的那个坑）。 */
export function isProgress(kind: ActivityKind): boolean {
  return kind === 'tool_call' || kind === 'tool_result'
}

export interface StallState {
  /** 连续停顿次数（真进展 ⇒ 清零）。 */
  consecutive: number
  /** 会话级累计配额消耗（**只有密集停顿才 +1**）。 */
  sessionTotal: number
  /** 上一次 liveness 的时刻（判死看它）。 */
  lastActivityAt: number
  /** 上一次「判死」的时刻（密集判定看它）。 */
  lastStallAt?: number
  /** 已经外发过多少次「看起来卡住了」提示（与 consecutive 同步，供文案用）。 */
  notices: number
}

export function initialStallState(now: number): StallState {
  return { consecutive: 0, sessionTotal: 0, lastActivityAt: now, notices: 0 }
}

/** 来了 liveness（含模型增量）⇒ **只复位计时**，不动任何配额。 */
export function noteLiveness(state: StallState, now: number): StallState {
  return { ...state, lastActivityAt: now }
}

/** 来了真进展 ⇒ 复位计时 **且清零连续计数**（配额里的 `sessionTotal` 是会话级的，不清）。 */
export function noteProgress(state: StallState, now: number): StallState {
  return { ...state, lastActivityAt: now, consecutive: 0, notices: 0 }
}

export type StallDecision =
  /** 还没到判死阈值 / 被抑制 / 已到顶（**都不改任何状态**）。 */
  | { action: 'none' }
  /** 判死一次：外发提示并续跑（`state` 是**已扣配额**的新态）。 */
  | { action: 'recover'; state: StallState; dense: boolean }
  /** 配额用尽：调用方负责中止（`state` 原样——**越界不继续扣**）。 */
  | { action: 'exhausted'; state: StallState; reason: 'consecutive' | 'session-total' }

/**
 * 判一次（纯函数；`now` 由调用方给 ⇒ 判据不需要真定时器）。
 *
 * 顺序**是契约**：①被抑制 ⇒ 直接 none（**一个计数器都不动**）；②还有 liveness ⇒ none；
 * ③已到顶 ⇒ exhausted（也不动）；④否则 recover。
 */
export function decideStall(input: {
  state: StallState
  now: number
  suppressed?: boolean
  limits?: StallLimits
}): StallDecision {
  const limits = input.limits ?? DEFAULT_STALL_LIMITS
  const { state } = input
  if (input.suppressed === true) return { action: 'none' }
  if (input.now - state.lastActivityAt < limits.noLivenessMs) return { action: 'none' }
  if (state.consecutive >= limits.consecutive) return { action: 'exhausted', state, reason: 'consecutive' }
  if (state.sessionTotal >= limits.sessionTotal) return { action: 'exhausted', state, reason: 'session-total' }
  const dense = state.lastStallAt !== undefined && input.now - state.lastStallAt <= limits.denseWindowMs
  return {
    action: 'recover',
    dense,
    state: {
      ...state,
      consecutive: state.consecutive + 1,
      sessionTotal: state.sessionTotal + (dense ? 1 : 0),
      lastStallAt: input.now,
      notices: state.notices + 1,
    },
  }
}

export interface StallWatchdog {
  start: () => void
  stop: () => void
  /** 结构性推进（tool_call / tool_result）。 */
  progress: () => void
  /** liveness（含模型增量）。 */
  liveness: () => void
  state: () => StallState
  /** 这一轮是否因配额用尽而被中止过。 */
  exhaustedReason: () => 'consecutive' | 'session-total' | undefined
}

/** 调度器与时钟可注入（判据用假时钟，生产用真定时器）。 */
export interface StallScheduler {
  now: () => number
  setInterval: (fn: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
}

/**
 * 看门狗 driver：按 `noLivenessMs` 的节奏判一次，判死后回调、到顶后回调中止。
 * **只做判定与回调**——「提示怎么写」「怎么中止」是调用方的事（工具/CLI 各有各的形态）。
 */
export function createStallWatchdog(opts: {
  onStall: (info: { notice: number; dense: boolean; silentForMs: number }) => void
  onExhausted: (info: { reason: 'consecutive' | 'session-total' }) => void
  limits?: StallLimits
  scheduler?: StallScheduler
  /** 被抑制（等审批 / 等用户输入）——抑制时**不消耗任何状态**。 */
  suppressed?: () => boolean
}): StallWatchdog {
  const limits = opts.limits ?? DEFAULT_STALL_LIMITS
  const scheduler: StallScheduler = opts.scheduler ?? {
    now: () => Date.now(),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  }
  let state = initialStallState(scheduler.now())
  let handle: unknown
  let reason: 'consecutive' | 'session-total' | undefined

  const tick = (): void => {
    const now = scheduler.now()
    const d = decideStall({
      state,
      now,
      ...(opts.suppressed !== undefined ? { suppressed: opts.suppressed() } : {}),
      limits,
    })
    if (d.action === 'none') return
    if (d.action === 'recover') {
      state = d.state
      opts.onStall({ notice: d.state.notices, dense: d.dense, silentForMs: now - state.lastActivityAt })
      return
    }
    // 到顶：**状态原样**（越界不继续扣），中止回调只发一次
    if (reason === undefined) {
      reason = d.reason
      opts.onExhausted({ reason: d.reason })
    }
  }

  return {
    start: () => {
      if (handle !== undefined) return
      handle = scheduler.setInterval(tick, limits.noLivenessMs)
    },
    stop: () => {
      if (handle === undefined) return
      scheduler.clearInterval(handle)
      handle = undefined
    },
    progress: () => {
      state = noteProgress(state, scheduler.now())
    },
    liveness: () => {
      state = noteLiveness(state, scheduler.now())
    },
    state: () => state,
    exhaustedReason: () => reason,
  }
}
