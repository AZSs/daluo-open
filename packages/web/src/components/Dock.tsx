import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { fetchGitFacts, type GitFacts } from '../api.ts'
import {
  保存面板tab,
  保存面板宽,
  夹取宽,
  改动字母,
  读取面板tab,
  读取面板宽,
  面板默认宽,
  面板最大宽,
  面板最小宽,
  type 面板tab,
} from '../dock.ts'
import { ChangesTab } from './dock/ChangesTab.tsx'
import { FilesTab } from './dock/FilesTab.tsx'
import { TerminalTab } from './dock/TerminalTab.tsx'

interface DockProps {
  readonly collapsed: boolean
  readonly onToggle: () => void
}

const tabs: readonly { id: 面板tab; label: string }[] = [
  { id: 'files', label: '文件' },
  { id: 'term', label: '终端' },
  { id: 'diff', label: '改动' },
]

function TabIcon({ tab }: { readonly tab: 面板tab }) {
  if (tab === 'files') {
    return (
      <svg className="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6" />
      </svg>
    )
  }
  if (tab === 'term') {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="m4 17 6-6-6-6" />
        <path d="M12 19h8" />
      </svg>
    )
  }
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M12 3v18" />
      <path d="M5 8h14" />
      <path d="M5 16h14" />
    </svg>
  )
}

/** 收起后的 44px rail：tab 图标常驻，点哪个就带哪个 tab 展开（记住上次）。 */
function Rail({ tab, onExpand }: { readonly tab: 面板tab; readonly onExpand: (tab: 面板tab) => void }) {
  return (
    <aside className="dock rail">
      {tabs.map((item) => (
        <button key={item.id} className={item.id === tab ? 'rbtn active' : 'rbtn'} title={item.label} aria-label={item.label} onClick={() => { onExpand(item.id) }}>
          <TabIcon tab={item.id} />
        </button>
      ))}
      <span className="spacer" />
      <button className="rbtn" title="展开面板" aria-label="展开面板" onClick={() => { onExpand(tab) }}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M15 4v16" />
        </svg>
      </button>
    </aside>
  )
}

const 宽键提示 = `${String(面板最小宽)}–${String(面板最大宽)} px · 双击复位 ${String(面板默认宽)}`

/**
 * 右栏（模块 10 深化）：文件预览 / 真 diff / xterm 终端 / 拖拽调宽 / 收起 rail。
 *
 * 宽度与上次 tab 都记在 localStorage（坏值/隐私模式回落缺省，见 `dock.ts`）；
 * 宽度用**内联 style**（CSS 里的 `--dock` 只是缺省），拖拽时只改 state、松手才落盘。
 */
export function Dock({ collapsed, onToggle }: DockProps) {
  const [tab, setTab] = useState<面板tab>(() => 读取面板tab())
  const [width, setWidth] = useState<number>(() => 读取面板宽())
  const [facts, setFacts] = useState<GitFacts | null>(null)
  const [gitError, setGitError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [termStats, setTermStats] = useState({ running: 0, total: 0 })
  const [terminalSignal, setTerminalSignal] = useState(0)
  const drag = useRef<{ startX: number; startW: number } | null>(null)
  const latestWidth = useRef(width)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const loadGit = useCallback(async (): Promise<void> => {
    try {
      const result = await fetchGitFacts()
      setFacts(result)
      setGitError(null)
    } catch (cause) {
      setGitError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    void loadGit()
    const timer = setInterval(() => { void loadGit() }, 10_000)
    return () => { clearInterval(timer) }
  }, [loadGit])

  useEffect(() => {
    document.body.classList.toggle('dock-resizing', drag.current !== null)
  }, [width])

  const changed = useMemo(() => {
    const map = new Map<string, string>()
    for (const file of facts?.changed ?? []) map.set(file.path, 改动字母(file))
    return map
  }, [facts])

  const switchTab = (next: 面板tab): void => {
    setTab(next)
    保存面板tab(undefined, next)
  }

  const startDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { startX: event.clientX, startW: width }
    document.body.classList.add('dock-resizing')
  }

  /** 落盘防抖：拖拽中每 300ms 记一次（pointerup 丢失时也不会丢记忆）。 */
  const 记宽度 = (): void => {
    if (saveTimer.current !== null) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null
      保存面板宽(undefined, latestWidth.current)
    }, 300)
  }

  const moveDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (drag.current === null) return
    const next = 夹取宽(drag.current.startW + (drag.current.startX - event.clientX))
    latestWidth.current = next
    setWidth(next)
    记宽度()
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (drag.current === null) return
    drag.current = null
    document.body.classList.remove('dock-resizing')
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针已经释放 */
    }
    if (saveTimer.current !== null) clearTimeout(saveTimer.current)
    saveTimer.current = null
    保存面板宽(undefined, latestWidth.current)
  }

  const resetWidth = (): void => {
    latestWidth.current = 面板默认宽
    setWidth(保存面板宽(undefined, 面板默认宽))
  }

  if (collapsed) {
    return <Rail tab={tab} onExpand={(next) => { switchTab(next); onToggle() }} />
  }

  return (
    <aside className="dock" style={{ width, flex: `0 0 ${String(width)}px` }}>
      <div
        className="dock-resize"
        title={宽键提示}
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整右栏宽度"
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={resetWidth}
      />

      <div className="dock-tabs">
        {tabs.map((item) => (
          <button key={item.id} className={tab === item.id ? 'dock-tab active' : 'dock-tab'} onClick={() => { switchTab(item.id) }}>
            {item.label}
          </button>
        ))}
        <span className="grow" />
        <span className="dock-width" title={宽键提示}>{width}px</span>
        <button className="icon-btn" title="收起面板" aria-label="收起面板" onClick={onToggle}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M15 4v16" />
          </svg>
        </button>
      </div>

      {tab === 'files' ? (
        <div className="dock-body files">
          <FilesTab width={width} changed={changed} refreshKey={refreshKey} root={facts?.root ?? ''} />
        </div>
      ) : null}

      {tab === 'term' ? (
        <div className="dock-body term">
          <TerminalTab onStats={setTermStats} createSignal={terminalSignal} />
        </div>
      ) : null}

      {tab === 'diff' ? (
        <div className="dock-body diff">
          <ChangesTab
            facts={facts}
            factsError={gitError}
            refreshKey={refreshKey}
            onRefresh={() => { setRefreshKey((value) => value + 1); void loadGit() }}
          />
        </div>
      ) : null}

      <div className="dock-footer">
        <button className="status-line" title={facts?.root ?? '工作区'} onClick={() => { switchTab('diff') }}>
          <span className="dot" style={{ background: 'var(--green)' }} />
          {facts?.branch === undefined ? (gitError === null ? '工作区已连接' : 'git 读不到') : facts.branch}
          {facts !== null && (facts.ahead ?? 0) > 0 ? <span className="dim">↑{facts.ahead}</span> : null}
          {facts !== null && (facts.behind ?? 0) > 0 ? <span className="dim">↓{facts.behind}</span> : null}
        </button>
        <span className="grow" />
        <button className="ft-r" title="打开改动" onClick={() => { switchTab('diff') }}>
          {facts === null ? '' : `${String(facts.changed.length)} 个改动`}
        </button>
        <button className="ft-r" title="打开终端" onClick={() => { switchTab('term') }}>
          {termStats.running} 个终端运行中
        </button>
        <button className="ft-r" title="新建终端" onClick={() => { if (tab !== 'term') switchTab('term'); setTerminalSignal((value) => value + 1) }}>＋</button>
      </div>
    </aside>
  )
}
