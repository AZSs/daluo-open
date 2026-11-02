/**
 * `useWorkspaceWatch(session)`：一条 `/watch`（自包含 EventSource，**不依赖 store 改动**）。
 *
 * 它在 React 里只做四件事：
 * ① 会话名变了就换一条订阅（旧页 `openWatch` 在会话打开处调、换会话时先 close，`page.js:1837`/
 *    2230-2231）；`session === null` 不连（还没开会话）；
 * ② `ready` 收进 state（`truncated` 要如实提示）；`change`/`gap` 交给 `bus.ts` 扇出给已开页；
 * ③ 卸载/换会话时关掉连接（服务端 `request.signal` abort ⇒ 退订）；
 * ④ 返回**身份稳定**的 `subscribe`（页的 effect 依赖它，不能每渲染变一次）。
 *
 * 断线重连交给浏览器（`stream.ts` 的注释；EventSource 自带 `Last-Event-ID`，服务端按它续取或报
 * `gap`，`server.ts:2464-2468`）。
 */
import { useEffect, useRef, useState } from 'react'

import { createWatchBus } from './bus.ts'
import { createWatchClient, type EventSourceLike, type OpenEventSource, type WatchStatus } from './stream.ts'
import type { WatchObservedFrame, WatchReadyFrame, WatchSubscribe } from './types.ts'

export interface WorkspaceWatch {
  /** 订阅变更/断档帧；身份稳定（`useRef` 里的 bus 方法），可安全放进 effect 依赖。 */
  subscribe: WatchSubscribe
  status: WatchStatus
  /** 最近一条 `ready` 帧；没连上/还没到时为 `null`。 */
  ready: WatchReadyFrame | null
}

function browserEventSource(): OpenEventSource | null {
  if (typeof EventSource === 'undefined') return null
  return (url: string): EventSourceLike => new EventSource(url) as unknown as EventSourceLike
}

export function useWorkspaceWatch(session: string | null): WorkspaceWatch {
  const busRef = useRef<ReturnType<typeof createWatchBus> | null>(null)
  let bus = busRef.current
  if (bus === null) {
    bus = createWatchBus()
    busRef.current = bus
  }
  const [status, setStatus] = useState<WatchStatus>('closed')
  const [ready, setReady] = useState<WatchReadyFrame | null>(null)

  useEffect(() => {
    const open = browserEventSource()
    if (session === null || open === null) {
      setReady(null)
      return
    }
    setReady(null)
    const publish = (frame: WatchObservedFrame): void => {
      bus.publish(frame)
    }
    const client = createWatchClient({
      session,
      openEventSource: open,
      onStatus: (next) => {
        setStatus(next)
      },
      onReady: (frame) => {
        setReady(frame)
      },
      onFrame: publish,
    })
    return () => {
      client.close()
    }
  }, [session, bus])

  return { subscribe: bus.subscribe, status, ready }
}
