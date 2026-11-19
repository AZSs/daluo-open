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
