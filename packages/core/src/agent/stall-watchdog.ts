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

import { DEFAULT_GRACE_MS } from './timeout-ladder.ts'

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

/**
 * **静默判死阈值**的推导配置（`P0-03` 第一件；上游 `agent/worker-liveness.ts:39-70`）。
 *
 * 事故（上游）：4 个 scout 在同一窗口被 90s 静默扫描**齐杀**（会话 `2058615c`），
 * 而 thinking worker 的首字节预算本身就是 90s（slow provider 180s）**再加** 60s/100k 输入 token。
 * 结论：**静默阈值不得低于合法等待**——「worker 因静默被收，不因干得久被收」。
 */
export interface StallThresholdConfig {
  /** 基础首字节预算（thinking worker 的默认档）。 */
  baseMs: number
  /** slow provider 档的基础首字节预算。 */
  slowBaseMs: number
  /** 规模上浮：每满这么多输入 token 加一桶。 */
  perBucketTokens: number
  /** 每桶加多少毫秒。 */
  perBucketMs: number
  /** **桶数上限**——防「线性外推把阈值抬到无限」（上游是 3 桶）。 */
  maxBuckets: number
  /** 一次内部重试窗口（上游 30s）。 */
  retryWindowMs: number
  /** 硬上界：再大的输入也不无限等。 */
  ceilingMs: number
  /** 外层要比内层多留的余量（`P0-03` 第四件；缺省见 `DEFAULT_GRACE_MS`）。 */
  graceMs: number
}

export const STALL_THRESHOLD: StallThresholdConfig = {
  baseMs: 90_000,
  slowBaseMs: 180_000,
  perBucketTokens: 100_000,
  perBucketMs: 60_000,
  maxBuckets: 3,
  retryWindowMs: 30_000,
  ceilingMs: 900_000,
  graceMs: DEFAULT_GRACE_MS,
}

export interface StallThreshold {
  /** 推导出的判死阈值（毫秒）。 */
  ms: number
  /** 可解释的分项（「为什么是这么多」——「不可解释」是本件要修的第三个缺口）。 */
  parts: { label: string; ms: number }[]
  /** 输入规模落在第几桶（0..maxBuckets）。 */
  sizeBucket: number
  /** 用了哪档基础首字节。 */
  base: 'default' | 'slow'
  /** 依据：有实测输入规模 / 只能按基础值（**不装知道**）。 */
  basis: 'measured' | 'floor'
}

/**
 * 推导静默阈值（纯函数）。**只是「推导」，不判死**——判死仍走 `decideStall`。
 * 非法值 **fail loud**（不静默夹取：夹取会让「我明明给了 100」变成一个查不出来的谜）。
 */
export function deriveStallThreshold(
  input: {
    inputTokens?: number
    provider?: 'default' | 'slow'
    retries?: number
    /**
     * **内层超时**（`P0-03` 第四件 · 开枪次序）：外层必须**严格晚于** `max(内层) + grace`，
     * 否则外层抢先开枪会把内层那条可诊断的错误换成笼统的「没进展」并丢掉部分产出。
     * 传进来就被**抬到**合规位置（不靠调用方记得加）。
     */
    innerTimeoutsMs?: readonly number[]
  },
  config: StallThresholdConfig = STALL_THRESHOLD,
): StallThreshold {
  const tokens = input.inputTokens
  if (tokens !== undefined && (!Number.isInteger(tokens) || tokens < 0)) {
    throw new Error(`静默阈值：inputTokens 非法（${tokens}，须为 ≥0 的整数）`)
  }
  const retries = input.retries ?? 0
  if (!Number.isInteger(retries) || retries < 0) {
    throw new Error(`静默阈值：retries 非法（${retries}，须为 ≥0 的整数）`)
  }
  const 档 = input.provider === 'slow' ? 'slow' : 'default'
  const baseMs = 档 === 'slow' ? config.slowBaseMs : config.baseMs
  const sizeBucket = tokens === undefined ? 0 : Math.min(Math.floor(tokens / config.perBucketTokens), config.maxBuckets)
  const parts: { label: string; ms: number }[] = [
    { label: `基础首字节（${档 === 'slow' ? 'slow provider' : '默认'}）`, ms: baseMs },
  ]
  if (sizeBucket > 0) parts.push({ label: `规模上浮（${sizeBucket} 桶 × ${config.perBucketMs / 1000}s）`, ms: sizeBucket * config.perBucketMs })
  // 下限里**含一次**内部重试窗口（上游原话）；真发生了重试就再各加一个（合法等待更久）
  parts.push({ label: retries > 0 ? `内部重试窗口 × ${1 + retries}` : '内部重试窗口', ms: (1 + retries) * config.retryWindowMs })
  let 原始 = parts.reduce((sum, p) => sum + p.ms, 0)
  // 阶梯下限：外层 ≥ max(内层) + grace（`P0-03` 第四件）。这是**必要**的：本仓实测过
  // 「看门狗 120s == LLM 首字节 120s」——等值就是竞态，外层每赢一次就吃掉内层的诊断与部分产出。
  const 内层 = input.innerTimeoutsMs ?? []
  const 阶梯下限 = 内层.length === 0 ? 0 : Math.max(...内层) + config.graceMs
  if (阶梯下限 > 原始) {
    parts.push({ label: `阶梯下限（内层 ${Math.round(Math.max(...内层) / 1000)}s + grace ${config.graceMs / 1000}s）`, ms: 阶梯下限 - 原始 })
    原始 = 阶梯下限
  }
  if (原始 > config.ceilingMs) {
    parts.push({ label: `上界截断（原始 ${Math.round(原始 / 1000)}s 超过上界）`, ms: config.ceilingMs - 原始 })
    return { ms: config.ceilingMs, parts, sizeBucket, base: 档, basis: tokens === undefined ? 'floor' : 'measured' }
  }
  return { ms: 原始, parts, sizeBucket, base: 档, basis: tokens === undefined ? 'floor' : 'measured' }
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
