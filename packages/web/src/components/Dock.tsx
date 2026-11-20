import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { fetchGitFacts, type GitFacts } from '../api.ts'
import {
  保存浮出,
  保存浮出固定,
  保存浮出矩形,
  保存面板宽,
  夹取宽,
  改动字母,
  读取浮出,
  读取浮出固定,
  读取浮出矩形,
  读取面板宽,
  面板默认宽,
  面板最大宽,
  面板最小宽,
  type 浮出矩形,
  type 面板tab,
} from '../dock.ts'
import { ChangesTab } from './dock/ChangesTab.tsx'
import { FilesTab } from './dock/FilesTab.tsx'
import { TerminalTab } from './dock/TerminalTab.tsx'

interface DockProps {
  readonly collapsed: boolean
  readonly onToggle: () => void
  /** 每次自增 = 「打开 Diff 页签」请求（回合改动卡的「查看变更」）；0/不变 = 不动作。 */
  readonly changesSignal?: number
}

const 类型标签: Record<面板tab, string> = { files: '文件', term: '终端', diff: 'Diff' }

/** 一个 Dock 页签（动态列表：可新增/关闭；同一类型允许多个）。 */
interface 页签 {
  id: string
  type: 面板tab
}

const 缺省页签s: readonly 页签[] = [
  { id: 'files', type: 'files' },
  { id: 'term', type: 'term' },
  { id: 'diff', type: 'diff' },
]

const 页签存储键 = 'daluo.dock.tabs.v2'
const 激活存储键 = 'daluo.dock.active.v2'

function 读取页签s(): 页签[] {
  try {
    const raw = JSON.parse(localStorage.getItem(页签存储键) ?? 'null') as unknown
    if (!Array.isArray(raw) || raw.length === 0) return [...缺省页签s]
    const 出: 页签[] = []
    for (const item of raw) {
      if (typeof item !== 'object' || item === null) continue
      const 记 = item as Record<string, unknown>
      if (typeof 记.id !== 'string' || (记.type !== 'files' && 记.type !== 'term' && 记.type !== 'diff')) continue
      出.push({ id: 记.id, type: 记.type })
    }
    return 出.length === 0 ? [...缺省页签s] : 出
  } catch {
    return [...缺省页签s]
  }
}

function 保存页签s(页签s: readonly 页签[]): void {
  try {
    localStorage.setItem(页签存储键, JSON.stringify(页签s))
  } catch {
    // 隐私模式：只在本页生效
  }
}

function 读取激活(): string | null {
  try {
    return localStorage.getItem(激活存储键)
  } catch {
    return null
  }
}

function 保存激活(id: string): void {
  try {
    localStorage.setItem(激活存储键, id)
  } catch {
    // 隐私模式：只在本页生效
  }
}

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

/** 收起后的 44px rail：按**类型**给出入口（同一类型多页签时打开第一个；没有就新建）。 */
function Rail({ 页签s, onExpand }: { readonly 页签s: readonly 页签[]; onExpand: (tab: 面板tab) => void }) {
  const 类型s = [...new Set(页签s.map((页签) => 页签.type))]
  return (
    <aside className="dock rail" data-dsh-surface="details">
      {类型s.map((type) => (
        <button key={type} className="rbtn" title={类型标签[type]} aria-label={类型标签[type]} onClick={() => { onExpand(type) }}>
          <TabIcon tab={type} />
        </button>
      ))}
      <span className="spacer" />
      <button className="rbtn" title="展开面板" aria-label="展开面板" onClick={() => { onExpand(页签s[0]?.type ?? 'files') }}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M15 4v16" />
        </svg>
      </button>
    </aside>
  )
}

const 宽键提示 = `${String(面板最小宽)}–${String(面板最大宽)} px · 双击复位 ${String(面板默认宽)}`

/** 视口尺寸取一次就够（变化走 resize 监听重新夹取）。 */
function 视口(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1440, height: 900 }
  return { width: window.innerWidth, height: window.innerHeight }
}

/**
 * 右栏（模块 10）：文件预览 / 真 diff / xterm 终端 / 拖拽调宽 / 收起 rail / 浮出。
 *
 * **2026-11-20 用户口径**：不要「三栏/双栏/单栏」布局切换，**只要页签的新增与关闭**。
 * 所以这里是一个单栏的**动态页签**面板：`+` 选类型新增、页签上 `×` 关闭（关最后一个 = 收起右栏）。
 * 页签列表与激活项记 localStorage（坏值回落缺省三页签）。
 */
export function Dock({ collapsed, onToggle, changesSignal }: DockProps) {
  const [页签s, set页签s] = useState<readonly 页签[]>(() => 读取页签s())
  const [激活id, set激活id] = useState<string>(() => {
    const 存 = 读取激活()
    const 列表 = 读取页签s()
    return 存 !== null && 列表.some((页签) => 页签.id === 存) ? 存 : (列表[0]?.id ?? 'files')
  })
  const [width, setWidth] = useState<number>(() => 读取面板宽())
  const [float, setFloat] = useState<boolean>(() => 读取浮出())
  const [固定, set固定] = useState<boolean>(() => 读取浮出固定())
  const [rect, setRect] = useState<浮出矩形>(() => 读取浮出矩形())
  const [facts, setFacts] = useState<GitFacts | null>(null)
  const [gitError, setGitError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [termStats, setTermStats] = useState({ running: 0, total: 0 })
  const [terminalSignal, setTerminalSignal] = useState(0)
  const [新增菜单, set新增菜单] = useState(false)
  const 新增序号 = useRef(0)

  const 激活页签 = 页签s.find((页签) => 页签.id === 激活id) ?? 页签s[0]
  const tab: 面板tab = 激活页签?.type ?? 'files'

  const 落盘页签 = useCallback((next: readonly 页签[], active: string | null): void => {
    set页签s(next)
    if (active !== null && next.some((页签) => 页签.id === active)) {
      set激活id(active)
      保存激活(active)
    }
    保存页签s(next)
  }, [])

  /** 切到某个**类型**：有该类型页签就激活第一个；没有就新建一个。 */
  const 切到类型 = useCallback((type: 面板tab): void => {
    const 命中 = 页签s.find((页签) => 页签.type === type)
    if (命中 !== undefined) {
      set激活id(命中.id)
      保存激活(命中.id)
      return
    }
    新增序号.current += 1
    const 新页签: 页签 = { id: `${type}-${String(Date.now())}-${String(新增序号.current)}`, type }
    落盘页签([...页签s, 新页签], 新页签.id)
  }, [页签s, 落盘页签])

  const 新增页签 = useCallback((type: 面板tab): void => {
    新增序号.current += 1
    const 新页签: 页签 = { id: `${type}-${String(Date.now())}-${String(新增序号.current)}`, type }
    落盘页签([...页签s, 新页签], 新页签.id)
    set新增菜单(false)
  }, [页签s, 落盘页签])

  const 关闭页签 = useCallback((id: string): void => {
    const 位置 = 页签s.findIndex((页签) => 页签.id === id)
    if (位置 < 0) return
    const 剩余 = 页签s.filter((页签) => 页签.id !== id)
    if (剩余.length === 0) {
      退出浮出()
      onToggle()
      return
    }
    const 下一个激活 = id === 激活id ? (剩余[Math.min(位置, 剩余.length - 1)]?.id ?? null) : 激活id
    落盘页签(剩余, 下一个激活)
  }, [页签s, 激活id, 落盘页签, onToggle])

  // 回合改动卡「查看变更」：只切/建 Diff 页签；展开由 App 的 setDockOpen 负责。
  useEffect(() => {
    if ((changesSignal ?? 0) > 0) 切到类型('diff')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changesSignal])

  const drag = useRef<{ startX: number; startW: number } | null>(null)
  const floatDrag = useRef<{ dx: number; dy: number } | null>(null)
  const floatResize = useRef<{ startX: number; startY: number; startW: number; startH: number } | null>(null)
  const latestWidth = useRef(width)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rectSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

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

  // 浮层跟着视口走：窗口变小/转屏后不把标题栏留在屏幕外（夹取逻辑与持久化同一套）。
  useEffect(() => {
    if (!float) return
    const onResize = (): void => {
      setRect((current) => 保存浮出矩形(undefined, current, 视口()))
    }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize) }
  }, [float])

  useEffect(() => () => {
    if (saveTimer.current !== null) clearTimeout(saveTimer.current)
    if (rectSaveTimer.current !== null) clearTimeout(rectSaveTimer.current)
  }, [])

  const changed = useMemo(() => {
    const map = new Map<string, string>()
    for (const file of facts?.changed ?? []) map.set(file.path, 改动字母(file))
    return map
  }, [facts])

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

  // ── 浮出：拖动标题栏 / 拖右下角缩放 / 收回右栏 / 固定到右栏 / 关闭 ──────────
  const 记浮出矩形 = (next: 浮出矩形): void => {
    setRect(next)
    if (rectSaveTimer.current !== null) clearTimeout(rectSaveTimer.current)
    rectSaveTimer.current = setTimeout(() => {
      rectSaveTimer.current = null
      保存浮出矩形(undefined, next, 视口())
    }, 300)
  }

  const startFloatDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || 固定) return
    if ((event.target as HTMLElement).closest('button') !== null) return
    event.currentTarget.setPointerCapture(event.pointerId)
    floatDrag.current = { dx: event.clientX - rect.x, dy: event.clientY - rect.y }
  }

  const moveFloatDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (floatDrag.current === null) return
    记浮出矩形({ ...rect, x: event.clientX - floatDrag.current.dx, y: event.clientY - floatDrag.current.dy })
  }

  const endFloatDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (floatDrag.current === null) return
    floatDrag.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针已经释放 */
    }
    保存浮出矩形(undefined, rect, 视口())
  }

  const startFloatResize = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (event.button !== 0 || 固定) return
    event.currentTarget.setPointerCapture(event.pointerId)
    floatResize.current = { startX: event.clientX, startY: event.clientY, startW: rect.width, startH: rect.height }
  }

  const moveFloatResize = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (floatResize.current === null) return
    记浮出矩形({
      ...rect,
      width: floatResize.current.startW + (event.clientX - floatResize.current.startX),
      height: floatResize.current.startH + (event.clientY - floatResize.current.startY),
    })
  }

  const endFloatResize = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (floatResize.current === null) return
    floatResize.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针已经释放 */
    }
    保存浮出矩形(undefined, rect, 视口())
  }

  const 切浮出 = (on: boolean): void => {
    if (on) {
      const next = 保存浮出矩形(undefined, rect, 视口())
      setRect(next)
      setFloat(保存浮出(undefined, true))
    } else {
      setFloat(保存浮出(undefined, false))
      保存浮出矩形(undefined, rect, 视口())
    }
  }

  /** 固定到右栏：吸附右缘 + 全高，禁拖禁缩；再点一下取消固定回浮动。 */
  const 切固定 = (on: boolean): void => {
    set固定(保存浮出固定(undefined, on))
    if (on) {
      setFloat(保存浮出(undefined, true))
    }
  }

  /** 收回/关闭都要「退出浮出并取消固定」，别让下次展开又是个浮层。 */
  const 退出浮出 = (): void => {
    set固定(保存浮出固定(undefined, false))
    保存浮出(undefined, false)
    setFloat(false)
    保存浮出矩形(undefined, rect, 视口())
  }

  const 收起 = (): void => {
    退出浮出()
    onToggle()
  }

  const 页签内容 = (which: 面板tab) => {
    if (which === 'files') {
      return (
        <div className="dock-body files">
          <FilesTab width={width} changed={changed} refreshKey={refreshKey} root={facts?.root ?? ''} />
        </div>
      )
    }
    if (which === 'term') {
      return (
        <div className="dock-body term">
          <TerminalTab onStats={setTermStats} createSignal={terminalSignal} />
        </div>
      )
    }
    return (
      <div className="dock-body diff">
        <ChangesTab
          facts={facts}
          factsError={gitError}
          refreshKey={refreshKey}
          onRefresh={() => { setRefreshKey((value) => value + 1); void loadGit() }}
        />
      </div>
    )
  }

  if (collapsed) {
    return <Rail 页签s={页签s} onExpand={(type) => { 切到类型(type); onToggle() }} />
  }

  const 面板 = (
    <aside
      className={float ? (固定 ? 'dock dock-float fixed' : 'dock dock-float') : 'dock'}
      style={float
        ? (固定
            ? { right: 8, top: 8, bottom: 8, width: rect.width }
            : { left: rect.x, top: rect.y, width: rect.width, height: rect.height })
        : { width, flex: `0 0 ${String(width)}px` }}
    >
      {float ? (
        <div
          className="dock-float-bar"
          title={固定 ? '已固定到右栏（禁拖禁缩；点 ⇥ 取消固定）' : '拖动浮层（双击收回右栏）'}
          onPointerDown={startFloatDrag}
          onPointerMove={moveFloatDrag}
          onPointerUp={endFloatDrag}
          onPointerCancel={endFloatDrag}
          onDoubleClick={() => { 切浮出(false) }}
        >
          <span className="grip">⠿</span>
          <span className="float-title">面板 · {类型标签[tab]}</span>
          <span className={固定 ? 'float-tag on' : 'float-tag'}>{固定 ? '已固定' : '浮出'}</span>
          <span className="grow" />
          <button className="icon-btn" title="收回右栏" aria-label="收回右栏" onClick={退出浮出}>⤓</button>
          <button
            className={固定 ? 'icon-btn on' : 'icon-btn'}
            title={固定 ? '取消固定（回浮动）' : '固定到右栏'}
            aria-label={固定 ? '取消固定' : '固定到右栏'}
            aria-pressed={固定}
            onClick={() => { 切固定(!固定) }}
          >⇥</button>
          <button className="icon-btn" title="关闭（收起到 rail）" aria-label="关闭面板" onClick={收起}>✕</button>
        </div>
      ) : (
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
      )}

      <div className="dock-tabs">
        {页签s.map((页签) => (
          <button
            key={页签.id}
            className={页签.id === 激活id ? 'dock-tab active' : 'dock-tab'}
            title={`${类型标签[页签.type]}（${页签.id}）`}
            onClick={() => { set激活id(页签.id); 保存激活(页签.id) }}
          >
            <span className="dock-tab-label">{类型标签[页签.type]}</span>
            <span
              className="dock-tab-x"
              role="button"
              aria-label={`关闭${类型标签[页签.type]}页签`}
              title="关闭页签"
              onClick={(event) => { event.stopPropagation(); 关闭页签(页签.id) }}
            >×</span>
          </button>
        ))}
        <span className="dock-add-wrap">
          <button
            className="dock-tab add"
            title="新增页签"
            aria-label="新增页签"
            aria-expanded={新增菜单}
            onClick={() => { set新增菜单((value) => !value) }}
          >＋</button>
          {新增菜单 ? (
            <span className="dock-add-menu">
              {(['files', 'term', 'diff'] as const).map((type) => (
                <button key={type} className="dock-add-item" onClick={() => { 新增页签(type) }}>
                  <TabIcon tab={type} />{类型标签[type]}
                </button>
              ))}
            </span>
          ) : null}
        </span>
        <span className="grow" />
        {float ? null : (
          <>
            <span className="dock-width" title={宽键提示}>{width}px</span>
            <button className="icon-btn" title="浮出面板" aria-label="浮出面板" onClick={() => { 切浮出(true) }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M9 9h6v6" />
              </svg>
            </button>
            <button className="icon-btn" title="收起面板" aria-label="收起面板" onClick={收起}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M15 4v16" />
              </svg>
            </button>
          </>
        )}
      </div>

      <div className={`dock-body-wrap ${tab}`}>{页签内容(tab)}</div>

      <div className="dock-footer">
        <button className="status-line" title={facts?.root ?? '工作区'} onClick={() => { 切到类型('diff') }}>
          <span className="dot" style={{ background: 'var(--green)' }} />
          {facts?.branch === undefined ? (gitError === null ? '工作区已连接' : 'git 读不到') : facts.branch}
          {facts !== null && (facts.ahead ?? 0) > 0 ? <span className="dim">↑{facts.ahead}</span> : null}
          {facts !== null && (facts.behind ?? 0) > 0 ? <span className="dim">↓{facts.behind}</span> : null}
        </button>
        <span className="grow" />
        <button className="ft-r" title="打开 Diff" onClick={() => { 切到类型('diff') }}>
          {facts === null ? '' : `${String(facts.changed.length)} 个改动`}
        </button>
        <button className="ft-r" title="打开终端" onClick={() => { 切到类型('term') }}>
          {termStats.running} 个终端运行中
        </button>
        <button className="ft-r" title="新建终端" onClick={() => { 切到类型('term'); setTerminalSignal((value) => value + 1) }}>＋</button>
      </div>

      {float && !固定 ? (
        <span
          className="dock-float-grip"
          title="拖动缩放浮层"
          onPointerDown={startFloatResize}
          onPointerMove={moveFloatResize}
          onPointerUp={endFloatResize}
          onPointerCancel={endFloatResize}
        />
      ) : null}
    </aside>
  )

  return 面板
}
