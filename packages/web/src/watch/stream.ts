/**
 * `/watch` 的 EventSource 生命周期（可注入 `open` ⇒ 判据用假 EventSource 跑真帧，不碰浏览器）。
 *
 * 契约（服务端唯一真相 `packages/server/src/server.ts:2424-2507`）：
 * - URL 是 `/watch?session=<encodeURIComponent(会话名)>`（旧页 `page.js:2231` 逐字同款）；
 * - 浏览器断线重连由 EventSource 自己负责（旧页 `onerror` 空实现，`page.js:2243`），
 *   `Last-Event-ID` 由浏览器自带 ⇒ 这里**不**自己做重连，只如实报状态；
 * - `ready` 单独回调（水位/截断要提示），`change`/`gap` 作为「要落到视图」的帧下发；
 * - 坏帧丢弃（`frames.ts`）；`close()` 之后迟到的 message 一律忽略。
 */
import { parseWatchData } from './frames.ts'
import type { WatchObservedFrame, WatchReadyFrame } from './types.ts'

export type WatchStatus = 'connecting' | 'open' | 'error' | 'closed'

/** EventSource 的最小结构面（真 `EventSource` 靠 cast 接上；判据给假的）。 */
export interface EventSourceLike {
  close(): void
  onopen: (() => void) | null
  onerror: (() => void) | null
  onmessage: ((event: { data: string }) => void) | null
}

export type OpenEventSource = (url: string) => EventSourceLike

/** `/watch` 的 URL（会话名是**隔离键**，原样过 encodeURIComponent）。 */
export function watchUrl(session: string): string {
  return `/watch?session=${encodeURIComponent(session)}`
}

export interface WatchClientOptions {
  session: string
  openEventSource: OpenEventSource
  onStatus?: (status: WatchStatus) => void
  onReady?: (ready: WatchReadyFrame) => void
  onFrame?: (frame: WatchObservedFrame) => void
}

export interface WatchClient {
  close(): void
}

export function createWatchClient(options: WatchClientOptions): WatchClient {
  let closed = false
  const emitStatus = (status: WatchStatus): void => {
    if (closed) return
    options.onStatus?.(status)
  }
  emitStatus('connecting')
  const source = options.openEventSource(watchUrl(options.session))
  source.onopen = (): void => emitStatus('open')
  source.onerror = (): void => emitStatus('error')
  source.onmessage = (message): void => {
    if (closed) return
    const frame = parseWatchData(message.data)
    if (frame === null) return
    if (frame.kind === 'ready') {
      options.onReady?.(frame)
      return
    }
    options.onFrame?.(frame)
  }
  return {
    close(): void {
      if (closed) return
      closed = true
      try {
        source.close()
      } catch {
        /* 已经关了就没什么好关的 */
      }
      options.onStatus?.('closed')
    },
  }
}
