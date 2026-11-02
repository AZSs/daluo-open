/**
 * 直播状态的**页面级总线**（一个页面同时只有一个会话在跑：与旧页 `命令卡文本` 的全局性同款）。
 *
 * 为什么需要它：`.tcmdlive` 实时区挂在**工具卡**上（旧页 `card.live`，`page.js:2180-2209`），
 * 而 EventSource 由直播气泡自己持有（`LiveStream` 自包含）。两者不在同一棵子树上，
 * 用一份极小的外部 store 把「命令跑到哪儿了」从连接层送到卡上：
 *   · `LiveStream` 每次状态变化 `publishLive`；
 *   · 工具卡用 `useLiveCommands()` 订阅——选择器只取 `commands`，正文增量帧不会让卡重画；
 *   · 页面同一时间只渲染一个会话，所以不需要按会话分桶；换会话时 `start()` 会把状态清空。
 */
import { useSyncExternalStore } from 'react'

import type { LiveCommandView, LiveState } from './state.ts'
import { emptyLiveState } from './state.ts'

let state: LiveState = emptyLiveState(null)
const listeners = new Set<() => void>()

/** 发布一份新快照；同一对象不通知（同值短路）。 */
export function publishLive(next: LiveState): void {
  if (next === state) return
  state = next
  for (const listener of listeners) listener()
}

export function subscribeLive(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function liveSnapshot(): LiveState {
  return state
}

/** 直播所属会话（文件名）；停止单条命令要带着它。 */
export function currentLiveSession(): string | null {
  return state.session
}

/** 清空（组件卸载 / 判据之间复位）。 */
export function resetLive(): void {
  publishLive(emptyLiveState(null))
}

function commandSnapshot(): ReadonlyMap<string, LiveCommandView> {
  return state.commands
}

/**
 * 工具卡订阅「这张卡上的命令实时区」。选择器返回 `Map`：只有命令帧会换新 Map，
 * 正文/思维链增量帧返回同一个引用 ⇒ `useSyncExternalStore` 直接跳过重画。
 */
export function useLiveCommands(): ReadonlyMap<string, LiveCommandView> {
  return useSyncExternalStore(subscribeLive, commandSnapshot, commandSnapshot)
}
