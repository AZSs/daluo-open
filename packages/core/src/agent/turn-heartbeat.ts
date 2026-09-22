/**
 * turn 心跳与**硬顶**（`spec/turn-heartbeat.md`；`P0-03` 第四件，对齐 tianshu
 * `agent/turn-heartbeat.ts:1-40`）。
 *
 * **缺陷对象**（上游点名的「**非协作 await 盲区**」）：turn 边界那一段编排
 * （上游：postTurn → compaction → prewarm → perception）**既不 tick 心跳、也不复检 abort signal**——
 * 卡在那里会让 UI 显示**过期的「still working」并无视 Ctrl+C**。
 *
 * **为什么它和停顿看门狗不是同一件**（`stall-watchdog.ts`）：看门狗看的是**子代理 run 的进展**
 * （有 signal、有配额、有续跑）；心跳管的是**没人 tick 的 await**——所以它必须**定时器驱动**
 * （不依赖任何协作点），并对「连 tick 都没有」的段落照样有效。两条轴：
 *
 * | 阈值 | 行为 | 为什么不合并 |
 * |---|---|---|
 * | `silentMs`（15s） | **只提示**（不改行为、不中止） | 慢不等于死；先让人看见，而不是直接开枪 |
 * | `hardStallMs`（240s） | **硬顶，只触发一次** → 调方中止该 turn | 「只触发一次」是上游的明确纪律：中止是**动作**，重复发没有意义还会刷屏 |
 *
 * 与 `timeout-ladder.md` 的关系：硬顶是**最外层**（它要能把所有内层都等完）——
 * 装配时按 `checkTimeoutLadder` 校验（内层 + grace）。
 */

export interface TurnHeartbeatConfig {
  /** 多久没有 tick 就**提示**（不改行为）。 */
  silentMs: number
  /** 多久没有 tick 就**硬顶**（只触发一次，调方据此中止）。 */
  hardStallMs: number
}

export const DEFAULT_TURN_HEARTBEAT: TurnHeartbeatConfig = {
  silentMs: 15_000,
  hardStallMs: 240_000,
}

/** 调度器与时钟可注入（判据用假时钟；生产用真定时器）。 */
export interface HeartbeatScheduler {
  now: () => number
  setInterval: (fn: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
}

export interface TurnHeartbeat {
  start: () => void
  /** 结束（幂等）：停掉定时器，**此后不再回调**。 */
  stop: () => void
  /** 协作点报一次「还在动」（清空静默计时；提示与硬顶各自复位）。 */
  tick: () => void
  state: () => { lastTickAt: number; silentNotified: boolean; hardStalled: boolean }
}

/**
 * 造一个 turn 心跳。**只做判定与回调**（提示怎么写、中止谁，是调方的事）。
 *
 * 纪律（都进判据）：
 * - **定时器驱动**：不依赖 tick ⇒ 非协作 await 照样被抓（这正是本件要治的盲区）；
 * - `silentMs` **只提示、不中止**（且同一段静默只提示一次，tick 后重新武装）；
 * - `hardStallMs` **只触发一次**（中止是动作，重复发无意义）；
 * - `stop()` 之后**一次都不回调**（幂等）。
 */
export function createTurnHeartbeat(opts: {
  onSilent: (info: { silentMs: number }) => void
  onHardStall: (info: { hardStallMs: number }) => void
  config?: TurnHeartbeatConfig
  scheduler?: HeartbeatScheduler
}): TurnHeartbeat {
  const config = opts.config ?? DEFAULT_TURN_HEARTBEAT
  if (!Number.isFinite(config.silentMs) || config.silentMs <= 0) {
    throw new Error(`turn 心跳：silentMs 非法（${config.silentMs}）`)
  }
  if (!Number.isFinite(config.hardStallMs) || config.hardStallMs <= config.silentMs) {
    throw new Error(`turn 心跳：hardStallMs 非法（${config.hardStallMs}，须 > silentMs ${config.silentMs}）`)
  }
  const scheduler: HeartbeatScheduler = opts.scheduler ?? {
    now: () => Date.now(),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  }
  /** 判定的节奏取两个阈值里更小的那个（否则 silent 提示会被拖到 hard 一起发）。 */
  const tickMs = Math.max(1, Math.min(config.silentMs, config.hardStallMs))
  let lastTickAt = scheduler.now()
  let silentNotified = false
  let hardStalled = false
  let handle: unknown

  const check = (): void => {
    const silentFor = scheduler.now() - lastTickAt
    if (hardStalled) return
    if (!silentNotified && silentFor >= config.silentMs) {
      silentNotified = true
      opts.onSilent({ silentMs: silentFor })
      return
    }
    if (silentFor >= config.hardStallMs) {
      hardStalled = true
      opts.onHardStall({ hardStallMs: silentFor })
    }
  }

  return {
    start: () => {
      if (handle !== undefined) return
      handle = scheduler.setInterval(check, tickMs)
    },
    stop: () => {
      if (handle === undefined) return
      scheduler.clearInterval(handle)
      handle = undefined
    },
    tick: () => {
      lastTickAt = scheduler.now()
      silentNotified = false // 动过就重新武装提示（硬顶不重新武装——它是**一次**的，见上）
    },
    state: () => ({ lastTickAt, silentNotified, hardStalled }),
  }
}
