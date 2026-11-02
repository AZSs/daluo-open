/**
 * `/live` 直播的**连接层**（不依赖 React、不碰 DOM）：一个会话一条 EventSource，
 * 帧先入队、按调度器**批处理**成一次状态更新，状态由 `state.ts` 的纯函数推导。
 *
 * 为什么单独一层：`renderToStaticMarkup` 的判据跑不到 effect，连接生命周期（开/关/重连/批处理）
 * 必须能被假 EventSource 直接驱动；组件只负责"挂上它、把状态画出来"。
 *
 * 三条纪律（对旧页 `openLive`/`closeLive`/`dropLive` 的等价物）：
 *   ① **可丢**：`onerror` 什么都不做——EventSource 自己会重连；断了就断，最终消息仍经 `/events` 到达
 *      （旧页 `page.js:2165` 的 `liveEs.onerror = function () { /* 增量可丢… *\/ }`）；
 *      **不**在错误时 `close()`，否则浏览器再也不重连。
 *   ② **批处理**：高频增量帧（模型每个 token 一帧）不逐帧 setState；入队后由 `schedule` 合并成一次
 *      状态更新（缺省 `requestAnimationFrame`），并且状态**无变化就不回调**（同值短路）。
 *   ③ **收尾两条路**：收到 `{done:true}` 起 4 秒兜底（旧页 `page.js:2162`）；最终消息到达时由
 *      `handoff()` 立刻清掉直播正文（旧页 `dropLive()`，`page.js:3141`）。
 */
import type { LiveState } from './state.ts'
import { applyLiveFrame, emptyLiveState, hideLive, markHandoff } from './state.ts'
import { liveUrl, parseLiveFrame, type LiveFrame } from './frames.ts'

/** EventSource 的最小面（假实现只要这三样；真 EventSource 满足它）。 */
export interface LiveSourceLike {
  onmessage: ((event: { data: string }) => void) | null
  onerror: (() => void) | null
  close(): void
}

export type LiveSourceFactory = (url: string) => LiveSourceLike

/** 帧合并的调度器：把"现在跑一次"排到下一个渲染时机。 */
export type LiveSchedule = (run: () => void) => void

/** 定时器注入（done 的 4 秒兜底用它；返回取消函数）。 */
export type LiveAfter = (ms: number, run: () => void) => () => void

export interface LiveControllerOptions {
  /** 缺省 `new EventSource(url)`；判据注入假实现。 */
  factory?: LiveSourceFactory
  schedule?: LiveSchedule
  after?: LiveAfter
  onChange?: (state: LiveState) => void
}

/** done 之后等多久收气泡（旧页 `setTimeout(dropLive, 4000)`）。 */
export const DONE_HIDE_MS = 4000

const defaultFactory: LiveSourceFactory = (url) => {
  // 真 EventSource 的 onmessage 收到 `MessageEvent`（结构上含 `data: string`，比 `LiveSourceLike` 更宽）。
  // 严格函数参数逆变不认「把更宽的入参交给更窄的回调」，这里显式对齐一次；运行时行为不变
  // （浏览器传的就是带 data 的 MessageEvent）。判据注入的假实现不受影响。
  return new EventSource(url) as unknown as LiveSourceLike
}

const defaultSchedule: LiveSchedule = (run) => {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      run()
    })
    return
  }
  setTimeout(run, 0)
}

const defaultAfter: LiveAfter = (ms, run) => {
  const timer = setTimeout(run, ms)
  return () => {
    clearTimeout(timer)
  }
}

export class LiveController {
  readonly #factory: LiveSourceFactory
  readonly #schedule: LiveSchedule
  readonly #after: LiveAfter
  readonly #onChange: ((state: LiveState) => void) | undefined
  #state: LiveState = emptyLiveState(null)
  #source: LiveSourceLike | null = null
  #session: string | null = null
  #running = false
  #pending: LiveFrame[] = []
  #scheduled = false
  #cancelHide: (() => void) | null = null
  #disposed = false
  #unknownFrames = 0
  /** `{done:true}` 已到 ⇒ 主动收连接（旧页 `closeLive()`，`page.js:2158`）；
   *  置位后同样 `(session, running)` 的重复 `start` 不再把连接开回来。 */
  #closedByDone = false

  constructor(options: LiveControllerOptions = {}) {
    this.#factory = options.factory ?? defaultFactory
    this.#schedule = options.schedule ?? defaultSchedule
    this.#after = options.after ?? defaultAfter
    this.#onChange = options.onChange
  }

  get state(): LiveState {
    return this.#state
  }

  /** 收到过几个**不认识**的帧（静默丢弃，只计数——判据据此证明"丢的是不认识的，不是正文"）。 */
  get unknownFrames(): number {
    return this.#unknownFrames
  }

  get connected(): boolean {
    return this.#source !== null
  }

  /**
   * 对齐组件当前的 `(session, running)`：会话变了就换连接；没在跑就收掉。
   * 幂等——重复调用同一个 `(session, running)` 不会重开 EventSource（否则每次渲染都断一次）。
   */
  start(session: string | null, running: boolean): void {
    const shouldConnect = session !== null && running
    if (!shouldConnect) {
      this.#close()
      this.#session = session
      this.#running = running
      this.#setState(emptyLiveState(session))
      return
    }
    if (this.#source !== null && this.#session === session && this.#running === running) return
    if (this.#closedByDone && this.#session === session && this.#running === running) return
    this.#close()
    this.#closedByDone = false
    this.#session = session
    this.#running = running
    this.#setState(emptyLiveState(session))
    const source = this.#factory(liveUrl(session))
    source.onmessage = (event) => {
      this.pushRaw(event.data)
    }
    // ① 可丢：不关连接、不画错误——浏览器自己重连
    source.onerror = () => {}
    this.#source = source
  }

  /** 最终消息已由 `/events` 接手：清直播正文（命令实时区保留，交给工具卡按结果收）。 */
  handoff(): void {
    this.#cancelHideNow()
    this.#setState(markHandoff(this.#state))
  }

  /** 一帧原始 SSE 载荷：解析 → 入队 → 排一次批处理。坏帧/未知帧静默丢（只计数）。 */
  pushRaw(data: unknown): void {
    if (this.#disposed) return
    const frame = parseLiveFrame(data)
    if (frame === null) {
      this.#unknownFrames += 1
      return
    }
    this.#pending.push(frame)
    if (this.#scheduled) return
    this.#scheduled = true
    this.#schedule(() => {
      this.flush()
    })
  }

  /** 把排队的帧一次 apply 完：一帧一算，最终**只回调一次**。 */
  flush(): void {
    this.#scheduled = false
    if (this.#disposed) return
    const frames = this.#pending
    this.#pending = []
    if (frames.length === 0) return
    let next = this.#state
    for (const frame of frames) next = applyLiveFrame(next, frame)
    this.#setState(next)
    if (next.done) this.#closeAfterDone()
    if (next.done && this.#cancelHide === null) {
      this.#cancelHide = this.#after(DONE_HIDE_MS, () => {
        this.#cancelHide = null
        this.#setState(hideLive(this.#state))
      })
    }
  }

  /**
   * `{done:true}` 到了：这一轮不会再有任何增量 ⇒ 立刻收连接（旧页 `closeLive()` 同款）。
   * 气泡还留 4 秒兜底（等最终消息交棒；真没来也不让半截气泡赖着）。
   */
  #closeAfterDone(): void {
    this.#closedByDone = true
    if (this.#source !== null) {
      this.#source.onmessage = null
      this.#source.onerror = null
      this.#source.close()
      this.#source = null
    }
  }

  /** 关连接、退订、撤定时器（组件卸载时调；之后 `pushRaw`/`flush` 都是空操作）。 */
  dispose(): void {
    this.#disposed = true
    this.#cancelHideNow()
    this.#pending = []
    this.#close()
    this.#setState(emptyLiveState(null))
  }

  #close(): void {
    if (this.#source !== null) {
      this.#source.onmessage = null
      this.#source.onerror = null
      this.#source.close()
      this.#source = null
    }
    this.#pending = []
    this.#cancelHideNow()
  }

  #cancelHideNow(): void {
    if (this.#cancelHide !== null) {
      this.#cancelHide()
      this.#cancelHide = null
    }
  }

  #setState(next: LiveState): void {
    if (next === this.#state) return // 同值短路：不触发上层重画
    this.#state = next
    this.#onChange?.(next)
  }
}
