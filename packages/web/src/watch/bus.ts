/**
 * 订阅扇出：一条 `/watch`（一条 EventSource）→ 页面里所有关心变更的已开页。
 *
 * 为什么不在每个页里各开一条 EventSource：服务端按订阅者扇出，但**每条连接都是一份队列/心跳**
 * （`packages/server/src/server.ts:2438-2507`），一个页面开四五条纯属自找背压。这里一份连接、
 * 一份监听表，页自己订自己关心的那部分。
 *
 * 订阅者回调**允许自己炸**：一个页的渲染错误不能连累别的页（更不能把 publish 循环打断）。
 */
import type { WatchObservedFrame } from './types.ts'

export type WatchListener = (frame: WatchObservedFrame) => void

export interface WatchBus {
  /** 订阅一帧一条；返回退订函数（重复调用安全）。 */
  subscribe(listener: WatchListener): () => void
  /** 把一帧交给所有订阅者；订阅者抛错在这里被吞掉。 */
  publish(frame: WatchObservedFrame): void
  /** 当前订阅者数（判据用：退订后不能还留着回调）。 */
  listenerCount(): number
}

export function createWatchBus(): WatchBus {
  const listeners = new Set<WatchListener>()
  return {
    subscribe(listener: WatchListener): () => void {
      listeners.add(listener)
      return (): void => {
        listeners.delete(listener)
      }
    },
    publish(frame: WatchObservedFrame): void {
      for (const listener of [...listeners]) {
        try {
          listener(frame)
        } catch {
          /* 一个页炸了不连累别的页 */
        }
      }
    },
    listenerCount(): number {
      return listeners.size
    },
  }
}
