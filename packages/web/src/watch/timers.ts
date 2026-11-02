/**
 * 两个时间合并器（纯逻辑，定时器可注入 ⇒ 判据用假时钟跑，不跟真实 setTimeout 赛跑）。
 *
 * 旧页有两处、语义不同，别混用（`packages/server/src/ui/page.js`）：
 * - **`scheduleGitReload`（600ms，`page.js:2272-2281`）** = **固定窗口**：第一次变更开窗，之后
 *   同窗口内的变更只入队；窗口到点跑一次，最多一次。后续变更**不会推迟**窗口。
 * - **`scheduleVersionProbe`（800ms，`page.js:7431-7435`）** = **尾随去抖**：每来一条就重开窗，
 *   安静满 800ms 才探一次（一回合里 tool 事件成串来，探一次就够）。
 *
 * 两个都要求：窗口内的重复**只跑一次**（`spec/file-watch.md` 「一次保存能带出好几条变更，
 * 重取一次就够」）；`cancel()` 之后不许再跑（页卸载/路径切走）。
 */

export interface TimerLike {
  set(callback: () => void, ms: number): unknown
  clear(handle: unknown): void
}

/** 默认定时器：直接用全局 `setTimeout`（不碰 `window`，SSR 也能安全构造）。 */
export function systemTimer(): TimerLike {
  return {
    set(callback: () => void, ms: number): unknown {
      return setTimeout(callback, ms)
    },
    clear(handle: unknown): void {
      clearTimeout(handle as ReturnType<typeof setTimeout>)
    },
  }
}

export interface TrailingDebounce {
  /** 重开窗口（尾随：每次调用都从此刻重新计时）。 */
  schedule(): void
  /** 取消未到点的那一次（已跑过的不受影响）。 */
  cancel(): void
  pending(): boolean
}

export function createTrailingDebounce(options: {
  delayMs: number
  run: () => void
  timer?: TimerLike
}): TrailingDebounce {
  const timer = options.timer ?? systemTimer()
  let handle: unknown = null
  const cancel = (): void => {
    if (handle === null) return
    timer.clear(handle)
    handle = null
  }
  return {
    schedule(): void {
      cancel()
      handle = timer.set((): void => {
        handle = null
        options.run()
      }, options.delayMs)
    },
    cancel,
    pending(): boolean {
      return handle !== null
    },
  }
}

export interface CoalescedBatch<T> {
  /** 入队一条；窗口内同一项只留一份（`same` 缺省用 `===`）。 */
  push(item: T): void
  /** 取消未到点的那一批（已跑过的不受影响）。 */
  cancel(): void
  pending(): boolean
}

export function createCoalescedBatch<T>(options: {
  windowMs: number
  run: (items: T[]) => void
  timer?: TimerLike
  same?: (a: T, b: T) => boolean
}): CoalescedBatch<T> {
  const timer = options.timer ?? systemTimer()
  const same = options.same ?? ((a: T, b: T): boolean => a === b)
  let handle: unknown = null
  let items: T[] = []
  const cancel = (): void => {
    if (handle !== null) {
      timer.clear(handle)
      handle = null
    }
    items = []
  }
  return {
    push(item: T): void {
      if (items.some((queued) => same(queued, item))) return
      items.push(item)
      // 固定窗口：**第一次** push 才开窗；后面的只入队，不重开（旧页 gitWatchTimer 同款）。
      if (handle !== null) return
      handle = timer.set((): void => {
        handle = null
        const batch = items
        items = []
        options.run(batch)
      }, options.windowMs)
    },
    cancel,
    pending(): boolean {
      return handle !== null
    },
  }
}
