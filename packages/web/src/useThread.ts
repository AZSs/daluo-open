import { useCallback, useEffect, useRef, useState } from 'react'

import { fetchThread, type ThreadData } from './api.ts'

export interface ThreadState {
  readonly view: ThreadData | null
  readonly loading: boolean
  readonly error: string | null
  /** 事件流状态：`connecting` 首连 / `open` 已连 / `closed` 断开（页面据此显示重连横幅）。 */
  readonly stream: 'connecting' | 'open' | 'closed'
  /** 流式中的助手文本（消费 `assistant/delta`；落成 `message/assistant` 后清空，以投影为准）。 */
  readonly liveText: string
  readonly reload: () => Promise<void>
}

/**
 * 会话页数据：一次 `/thread` 投影 + 一条 `/events` 事件流。
 *
 * 为什么「收到事件就重拉投影」而不是在页面里增量拼：投影是纯函数（core `buildThread`），
 * 重拉一次永远与日志一致；页面侧只额外消费 delta 文本做「流式中」的即时呈现——
 * 不落地、不持久，`message/assistant` 一到就丢（避免页面与日志出现两套真相）。
 */
export function useThread(session: string | null): ThreadState {
  const [view, setView] = useState<ThreadData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [stream, setStream] = useState<'connecting' | 'open' | 'closed'>('connecting')
  const [liveText, setLiveText] = useState('')
  const alive = useRef(true)
  const sessionRef = useRef(session)
  sessionRef.current = session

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
      setLiveText('')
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
      setLiveText('')
      setLoading(false)
      return () => {
        alive.current = false
      }
    }
    setLoading(true)
    setView(null)
    setError(null)
    setLiveText('')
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
      let event: { type?: unknown; delta?: { kind?: unknown; text?: unknown } } | null = null
      try {
        event = JSON.parse(message.data) as { type?: unknown; delta?: { kind?: unknown; text?: unknown } } | null
      } catch {
        return
      }
      if (event === null) return
      const delta = event.delta
      if (event.type === 'assistant/delta' && delta?.kind === 'text' && typeof delta.text === 'string') {
        const piece = delta.text
        setLiveText((current) => current + piece)
      }
      if (event.type === 'message/assistant') setLiveText('')
      schedule()
    }
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      source.close()
      setStream('connecting')
    }
  }, [session, reload])

  return { view, loading, error, stream, liveText, reload }
}
