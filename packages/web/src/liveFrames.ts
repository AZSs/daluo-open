/**
 * `/live` 的帧 → 流式呈现态（issue #69）。
 *
 * **为什么要这一层纯函数**：流式增量走 `/live`（进程内广播、可丢、不落日志），正文的最终形态走
 * `/events`（日志投影）——两条通道各有一个消费者。把「帧怎么折成 liveText / dropped」收成一处纯函数，
 * 页面与判据共用一份；页面里再拼一套必然与判据漂移（本仓的老教训：两处各写一份的判据必分叉）。
 *
 * 帧形状（`server/src/live-hub.ts` 的广播面）：
 * - `{ delta: string }`：正文增量（**只追加**）；
 * - `{ reasoning: string }`：思维链增量（不进正文——与 CLI 同一口径，正文只收 text）；
 * - `{ done: true, dropped?: number }`：本轮收尾（`dropped>0` ⇒ 有增量帧被丢，页面提示「以最终消息为准」）；
 * - `{ 命令: … }`：命令过程帧（给终端/命令面板，不进正文）。
 */
export interface LiveDeltaState {
  readonly text: string
  /** 本轮被丢弃的增量帧数（>0 时页面提示「以最终消息为准」）。 */
  readonly dropped: number
}

export const EMPTY_LIVE: LiveDeltaState = { text: '', dropped: 0 }

/** 折一帧；不认识的帧/非法形状**原样返回**（不猜、不抛——过程态不该让页面崩）。 */
export function applyLiveFrame(raw: unknown, 当前: LiveDeltaState): LiveDeltaState {
  if (raw === null || typeof raw !== 'object') return 当前
  const frame = raw as { delta?: unknown; done?: unknown; dropped?: unknown }
  if (typeof frame.delta === 'string' && frame.delta !== '') {
    return { text: 当前.text + frame.delta, dropped: 当前.dropped }
  }
  if (frame.done === true) {
    const 丢 = typeof frame.dropped === 'number' && frame.dropped > 0 ? frame.dropped : 0
    return { text: 当前.text, dropped: 当前.dropped + 丢 }
  }
  return 当前
}

/**
 * `/live` 里的**界面请求帧**（issue #89）：`{ ui: { kind: '打开文件', path, line?, requestId? } }`，
 * 以及排队溢出时的 `{ uiDropped: n }`。纯函数解析——页面与判据共用一份（同 `applyLiveFrame` 的理由）。
 */
export type 界面帧结果 =
  | { readonly kind: '打开文件'; readonly path: string; readonly line: number; readonly rel?: string }
  /** `T-02`：模型把产物**交付**给用户（页面直接打开它，与「打开文件」同一条预览通道，但语义是交付）。 */
  | { readonly kind: '交付文件'; readonly path: string; readonly rel?: string; readonly size: number }
  | { readonly kind: '丢弃'; readonly dropped: number; readonly 丢的是: '打开文件' | '交付文件' }

export function 解析界面帧(raw: unknown): 界面帧结果 | null {
  if (raw === null || typeof raw !== 'object') return null
  const frame = raw as { ui?: unknown; uiDropped?: unknown }
  const ui = frame.ui
  if (ui !== null && typeof ui === 'object') {
    const 请求 = ui as { kind?: unknown; path?: unknown; line?: unknown; rel?: unknown; size?: unknown }
    if (请求.kind === '打开文件' && typeof 请求.path === 'string' && 请求.path !== '') {
      const line = typeof 请求.line === 'number' && Number.isFinite(请求.line) && 请求.line > 0 ? Math.floor(请求.line) : 0
      const rel = typeof 请求.rel === 'string' && 请求.rel !== '' ? 请求.rel : undefined
      return { kind: '打开文件', path: 请求.path, line, ...(rel === undefined ? {} : { rel }) }
    }
    if (请求.kind === '交付文件' && typeof 请求.path === 'string' && 请求.path !== '') {
      const rel = typeof 请求.rel === 'string' && 请求.rel !== '' ? 请求.rel : undefined
      const size = typeof 请求.size === 'number' && Number.isFinite(请求.size) && 请求.size >= 0 ? Math.floor(请求.size) : 0
      return { kind: '交付文件', path: 请求.path, ...(rel === undefined ? {} : { rel }), size }
    }
    return null
  }
  if (typeof frame.uiDropped === 'number' && frame.uiDropped > 0) {
    const 哪种 = (frame as { uiDroppedKind?: unknown }).uiDroppedKind === '交付文件' ? '交付文件' : '打开文件'
    return { kind: '丢弃', dropped: Math.floor(frame.uiDropped), 丢的是: 哪种 }
  }
  return null
}
