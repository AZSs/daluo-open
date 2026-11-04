import { useCallback, useEffect, useRef, useState } from 'react'

import { closeTerminal, fetchTerminals, openTerminal, sendTerminalRaw, type TerminalInfo, type TerminalStatus } from '../../api.ts'
import { 终端状态文本 } from '../../dock.ts'
import { TerminalView } from './TerminalView.tsx'

interface TerminalTabProps {
  /** 让外层 footer 拿到「几个在跑 / 共几个」。 */
  readonly onStats?: (stats: { readonly running: number; readonly total: number }) => void
  /** 外层「新建终端」信号（footer 或空态点按钮）。 */
  readonly createSignal: number
}

/** 终端 tab（P0）：多 tab + 真状态 + xterm.js 字节流；关/清屏/新建也都走真端点。 */
export function TerminalTab({ onStats, createSignal }: TerminalTabProps) {
  const [list, setList] = useState<readonly TerminalInfo[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const lastCreate = useRef(createSignal)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const result = await fetchTerminals()
      setList(result.terminals)
      setActive((current) => {
        if (current !== null && result.terminals.some((item) => item.id === current)) return current
        return result.terminals[0]?.id ?? null
      })
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => { void refresh() }, 5000)
    return () => { clearInterval(timer) }
  }, [refresh])

  useEffect(() => {
    onStats?.({
      running: list.filter((item) => item.status.kind === 'running').length,
      total: list.length,
    })
  }, [list, onStats])

  const create = useCallback(async (): Promise<void> => {
    if (connecting) return
    setConnecting(true)
    try {
      const opened = await openTerminal()
      await refresh()
      setActive(opened.id)
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setConnecting(false)
    }
  }, [connecting, refresh])

  useEffect(() => {
    if (createSignal === lastCreate.current) return
    lastCreate.current = createSignal
    void create()
  }, [createSignal, create])

  const close = async (id: string): Promise<void> => {
    try {
      await closeTerminal(id)
      setList((current) => current.filter((item) => item.id !== id))
      setActive((current) => (current === id ? null : current))
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const statusOf = (id: string, status: TerminalStatus): void => {
    setList((current) => current.map((item) => (item.id === id ? { ...item, status } : item)))
  }

  const 清屏 = (id: string): void => {
    // Ctrl-L 交给 shell 自己清（真终端的清屏语义），不是页面假装擦掉
    void sendTerminalRaw(id, '\u000c').catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause))
    })
  }

  if (list.length === 0) {
    return (
      <div className="dock-empty">
        <span className="big">▮</span>
        还没有终端
        <br />
        新建一个（真 PTY，工作区根目录；↑↓ 历史、Ctrl-C、vim 都能用）
        <div style={{ marginTop: 10 }}>
          <button className="btn" disabled={connecting} onClick={() => { void create() }}>{connecting ? '启动中…' : '新建终端'}</button>
        </div>
        {error === null ? null : <div className="err">{error}</div>}
      </div>
    )
  }

  return (
    <div className="term-stack">
      <div className="mini-tabs">
        {list.map((item) => (
          <button
            key={item.id}
            className={item.id === active ? 'mini-tab active' : 'mini-tab'}
            title={item.id}
            onClick={() => { setActive(item.id) }}
          >
            {item.id}
            {item.status.kind === 'running' ? <span className="live-dot" /> : <span className="exited">{终端状态文本(item.status)}</span>}
          </button>
        ))}
        <button className="mini-tab add" title="新建终端" aria-label="新建终端" onClick={() => { void create() }}>＋</button>
        <span className="grow" />
        {active === null ? null : (
          <>
            <button className="ib" title="清屏（Ctrl-L）" onClick={() => { 清屏(active) }}>⌫</button>
            <button className="ib" title="关闭这个终端" onClick={() => { void close(active) }}>✕</button>
          </>
        )}
      </div>
      {error === null ? null : <div className="tree-hint err">{error}</div>}
      <div className="term-hosts">
        {list.map((item) => (
          <TerminalView
            key={item.id}
            id={item.id}
            active={item.id === active}
            onStatus={(status) => { statusOf(item.id, status) }}
            onProblem={(message) => { setError(message) }}
          />
        ))}
      </div>
      <div className="term-hint">↑↓ 历史 · Ctrl-C 中断 · ⌫ 清屏（Ctrl-L）· 字节直通真 PTY（xterm.js）</div>
    </div>
  )
}
