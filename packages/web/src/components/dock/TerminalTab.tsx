import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'

import { closeTerminal, fetchTerminals, openTerminal, sendTerminalRaw, type TerminalInfo, type TerminalStatus } from '../../api.ts'
import { 保存分屏比, 保存终端分屏, 夹取分屏比, 读取分屏比, 读取终端分屏, 终端状态文本 } from '../../dock.ts'
import { TerminalView } from './TerminalView.tsx'

interface TerminalTabProps {
  /** 让外层 footer 拿到「几个在跑 / 共几个」。 */
  readonly onStats?: (stats: { readonly running: number; readonly total: number }) => void
  /** 外层「新建终端」信号（footer 或空态点按钮）。 */
  readonly createSignal: number
}

/** 终端 tab（P0/P2）：多 tab + 真状态 + xterm.js 字节流；P2 追加同一 tab 里上下分屏两个 PTY。 */
export function TerminalTab({ onStats, createSignal }: TerminalTabProps) {
  const [list, setList] = useState<readonly TerminalInfo[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [second, setSecond] = useState<string | null>(null)
  const [split, setSplit] = useState<boolean>(() => 读取终端分屏())
  const [ratio, setRatio] = useState<number>(() => 读取分屏比())
  const [error, setError] = useState<string | null>(null)
  const splitRef = useRef<HTMLDivElement>(null)
  const splitDrag = useRef<{ startY: number; startRatio: number; height: number } | null>(null)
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

  // 分屏的第二块：始终是「另一个」终端；它被关掉/自己退出后换一个还在跑的，不偷偷改成和主栏同一个。
  useEffect(() => {
    if (!split) return
    setSecond((current) => {
      if (current !== null && current !== active && list.some((item) => item.id === current)) return current
      const 候选 = list.find((item) => item.id !== active && item.status.kind === 'running')
        ?? list.find((item) => item.id !== active)
      return 候选?.id ?? null
    })
  }, [split, active, list])

  const create = useCallback(async (): Promise<string | null> => {
    if (connecting) return null
    setConnecting(true)
    try {
      const opened = await openTerminal()
      await refresh()
      setActive(opened.id)
      setError(null)
      return opened.id
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      return null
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
      setSecond((current) => (current === id ? null : current))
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

  /** 开分屏：优先拿另一个还在跑的终端；没有就新建一个（真 PTY，不是画两个一样的屏）。 */
  const 切分屏 = async (on: boolean): Promise<void> => {
    if (!on) {
      setSplit(保存终端分屏(undefined, false))
      return
    }
    let 候选 = list.find((item) => item.id !== active && item.status.kind === 'running')?.id
      ?? list.find((item) => item.id !== active)?.id
      ?? null
    if (候选 === null) 候选 = await create()
    if (候选 === null) return
    setSecond(候选)
    setSplit(保存终端分屏(undefined, true))
  }

  const 状态点 = (id: string): ReactElement | null => {
    const item = list.find((entry) => entry.id === id)
    if (item === undefined) return null
    return item.status.kind === 'running' ? <span className="live-dot" /> : <span className="exited">{终端状态文本(item.status)}</span>
  }

  const startSplitDrag = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (event.button !== 0) return
    const height = splitRef.current?.clientHeight ?? 0
    if (height <= 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    splitDrag.current = { startY: event.clientY, startRatio: ratio, height }
  }

  const moveSplitDrag = (event: React.PointerEvent<HTMLSpanElement>): void => {
    const state = splitDrag.current
    if (state === null) return
    const next = 夹取分屏比(state.startRatio + (event.clientY - state.startY) / state.height)
    setRatio(next)
    保存分屏比(undefined, next)
  }

  const endSplitDrag = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (splitDrag.current === null) return
    splitDrag.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针已经释放 */
    }
    保存分屏比(undefined, ratio)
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
        <button
          className={split ? 'ib on' : 'ib'}
          title={split ? '取消上下分屏' : '上下分屏（再开一个 PTY）'}
          aria-label="上下分屏"
          aria-pressed={split}
          onClick={() => { void 切分屏(!split) }}
          disabled={list.length === 0}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M3 12h18" />
          </svg>
        </button>
        {active === null ? null : (
          <>
            <button className="ib" title="清屏（Ctrl-L）" onClick={() => { 清屏(active) }}>⌫</button>
            <button className="ib" title="关闭这个终端" onClick={() => { void close(active) }}>✕</button>
          </>
        )}
      </div>
      {error === null ? null : <div className="tree-hint err">{error}</div>}
      {split ? (
        <div className="term-split" ref={splitRef}>
          <div className="tp" style={{ flex: `0 0 ${String(Math.round(ratio * 100))}%` }}>
            <div className="tp-head">
              <span>{active === null ? '没有终端' : `${active} · 分屏 1`}</span>
              {active === null ? null : 状态点(active)}
              <span className="grow" />
              <span className="dim">上</span>
            </div>
            <div className="term-hosts split">
              {active === null ? <div className="dock-empty small">没有终端</div> : (
                <TerminalView
                  id={active}
                  active
                  onStatus={(status) => { statusOf(active, status) }}
                  onProblem={(message) => { setError(message) }}
                />
              )}
            </div>
          </div>
          <span
            className="term-splitter"
            title="拖动调整上下比例（双击复位 50%）"
            role="separator"
            aria-orientation="horizontal"
            aria-label="拖动调整终端分屏比例"
            onPointerDown={startSplitDrag}
            onPointerMove={moveSplitDrag}
            onPointerUp={endSplitDrag}
            onPointerCancel={endSplitDrag}
            onDoubleClick={() => { setRatio(保存分屏比(undefined, 0.5)) }}
          />
          <div className="tp" style={{ flex: '1 1 0' }}>
            <div className="tp-head">
              <span>{second === null ? '没有第二个终端' : `${second} · 分屏 2`}</span>
              {second === null ? null : 状态点(second)}
              <span className="grow" />
              {second !== null ? (
                <button className="ib" title="关闭这块分屏（终端本身留着）" onClick={() => { setSecond(null); setSplit(保存终端分屏(undefined, false)) }}>✕</button>
              ) : (
                <button className="link-btn" disabled={connecting} onClick={() => { void 切分屏(true) }}>{connecting ? '启动中…' : '新建分屏'}</button>
              )}
            </div>
            <div className="term-hosts split">
              {second === null ? <div className="dock-empty small">点「新建分屏」再开一个 PTY</div> : (
                <TerminalView
                  id={second}
                  active
                  onStatus={(status) => { statusOf(second, status) }}
                  onProblem={(message) => { setError(message) }}
                />
              )}
            </div>
          </div>
        </div>
      ) : (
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
      )}
      <div className="term-hint">↑↓ 历史 · Ctrl-C 中断 · ⌫ 清屏（Ctrl-L） · 字节直通真 PTY（xterm.js）</div>
    </div>
  )
}
