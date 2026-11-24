import { useCallback, useEffect, useRef, useState } from 'react'
import { applyLiveFrame, EMPTY_LIVE, 解析界面帧, type LiveDeltaState, type 界面帧结果 } from './liveFrames.ts'

import { fetchThread, type ThreadData } from './api.ts'

export interface ThreadState {
  readonly view: ThreadData | null
  readonly loading: boolean
  readonly error: string | null
  /** 事件流状态：`connecting` 首连 / `open` 已连 / `closed` 断开（页面据此显示重连横幅）。 */
  readonly stream: 'connecting' | 'open' | 'closed'
  /**
   * 流式中的助手文本（消费 `/live` 的 `delta` 帧；落成 `message/assistant` 后清空，以投影为准）。
   * **不是** `/events`：增量不落日志（用户拍板过的既决），`/events` 永远不会有 `assistant/delta`。
   */
  readonly liveText: string
  /** 本轮被丢弃的增量帧数（>0 ⇒ 页面提示「以最终消息为准」，issue #69）。 */
  readonly liveDropped: number
  readonly reload: () => Promise<void>
}

/**
 * 会话页数据：一次 `/thread` 投影 + 一条 `/events` 事件流。
 *
 * 为什么「收到事件就重拉投影」而不是在页面里增量拼：投影是纯函数（core `buildThread`），
 * 重拉一次永远与日志一致；页面侧只额外消费 delta 文本做「流式中」的即时呈现——
 * 不落地、不持久，`message/assistant` 一到就丢（避免页面与日志出现两套真相）。
 */
export function useThread(session: string | null, on界面帧?: (frame: 界面帧结果) => void): ThreadState {
  const [view, setView] = useState<ThreadData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [stream, setStream] = useState<'connecting' | 'open' | 'closed'>('connecting')
  const [live, setLive] = useState<LiveDeltaState>(EMPTY_LIVE)
  const alive = useRef(true)
  const sessionRef = useRef(session)
  sessionRef.current = session
  /** 界面请求帧的回调（issue #89）：走 ref，避免每次渲染换函数把 `/live` 重连一遍。 */
  const 界面帧回调 = useRef(on界面帧)
  界面帧回调.current = on界面帧

  const reload = useCallback(async (): Promise<void> => {
    const name = sessionRef.current
    if (name === null) {
      setView(null)
      return
    }
    try {
      const next = await fetchThread(name)
      if (!alive.current || sessionRef.current !== name) return
      setView(next)
      setError(null)
      setLive(EMPTY_LIVE)
    } catch (cause) {
      if (!alive.current || sessionRef.current !== name) return
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    alive.current = true
    if (session === null) {
      setView(null)
      setError(null)
      setLive(EMPTY_LIVE)
      setLoading(false)
      return () => {
        alive.current = false
      }
    }
    setLoading(true)
    setView(null)
    setError(null)
    setLive(EMPTY_LIVE)
    void reload().finally(() => {
      if (alive.current) setLoading(false)
    })
    return () => {
      alive.current = false
    }
  }, [session, reload])

  useEffect(() => {
    if (session === null) {
      setStream('connecting')
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => {
        void reload()
      }, 150)
    }
    const source = new EventSource(`/events?session=${encodeURIComponent(session)}`)
    source.onopen = () => {
      setStream('open')
      schedule()
    }
    source.onerror = () => {
      setStream('closed')
    }
    source.onmessage = (message) => {
      let event: { type?: unknown } | null = null
      try {
        event = JSON.parse(message.data) as { type?: unknown } | null
      } catch {
        return
      }
      if (event === null) return
      // **只跟日志**（`/events`）：一条助手消息落定 ⇒ 投影才是最终形态，丢掉过程态的 live 文本。
      // 增量不在这里消费（issue #69：`assistant/delta` 从不落日志，那一段曾是死代码）。
      if (event.type === 'message/assistant') setLive(EMPTY_LIVE)
      schedule()
    }
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      source.close()
      setStream('connecting')
    }
  }, [session, reload])

  // **过程态流**（issue #69）：`/live` 只给这次 run 的增量（无游标、可丢、断线不补）。
  useEffect(() => {
    if (session === null) {
      setLive(EMPTY_LIVE)
      return
    }
    const source = new EventSource(`/live?session=${encodeURIComponent(session)}`)
    source.onmessage = (message) => {
      let frame: unknown = null
      try {
        frame = JSON.parse(message.data) as unknown
      } catch {
        return
      }
      setLive((current) => applyLiveFrame(frame, current))
      const 界面 = 解析界面帧(frame)
      if (界面 !== null) 界面帧回调.current?.(界面)
    }
    // `/live` 断线**不改** `/events` 的 stream 状态（两个通道独立；横幅由 `/events` 那条报）
    return () => {
      source.close()
    }
  }, [session])

  return { view, loading, error, stream, liveText: live.text, liveDropped: live.dropped, reload }
}
