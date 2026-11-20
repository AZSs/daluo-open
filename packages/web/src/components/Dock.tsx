import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { fetchGitFacts, type GitFacts } from '../api.ts'
import {
  保存布局,
  保存浮出,
  保存浮出固定,
  保存浮出矩形,
  保存分栏比,
  保存附栏tab,
  保存面板tab,
  保存面板宽,
  夹取分栏比,
  夹取宽,
  改动字母,
  有效布局,
  读取布局,
  读取分栏比,
  读取浮出,
  读取浮出固定,
  读取浮出矩形,
  读取面板tab,
  读取面板宽,
  读取附栏tab,
  面板默认宽,
  面板最大宽,
  面板最小宽,
  附栏首选tab,
  type dock布局,
  type 浮出矩形,
  type 面板tab,
} from '../dock.ts'
import { ChangesTab } from './dock/ChangesTab.tsx'
import { FilesTab } from './dock/FilesTab.tsx'
import { TerminalTab } from './dock/TerminalTab.tsx'

interface DockProps {
  readonly collapsed: boolean
  readonly onToggle: () => void
  /** 每次自增 = 「打开改动 tab」请求（回合改动卡的「查看变更」）；0/不变 = 不动作。 */
  readonly changesSignal?: number
}

const tabs: readonly { id: 面板tab; label: string }[] = [
  { id: 'files', label: '文件' },
  { id: 'term', label: '终端' },
  { id: 'diff', label: '改动' },
]

const 布局项: readonly dock布局[] = ['三栏', '双栏', '单栏']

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
    <aside className="dock rail" data-dsh-surface="details">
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

/** 视口尺寸取一次就够（变化走 resize 监听重新夹取）。 */
function 视口(): { width: number; height: number } {
  if (typeof window === 'undefined') return { width: 1440, height: 900 }
  return { width: window.innerWidth, height: window.innerHeight }
}

/**
 * 右栏（模块 10）：文件预览 / 真 diff / xterm 终端 / 拖拽调宽 / 收起 rail。
 *
 * P2 追加三件（原型 `module10-p2.html`）：
 * - **浮出**：可拖动/缩放/贴右固定的浮层（`position: fixed`），矩形与固定态记 localStorage；
 * - **布局三态**：页签行 `三栏 / 双栏 / 单栏` 分段控件——三栏 = 文件树 + 预览 + 附栏（主栏必须是文件），
 *   窄了按 `有效布局()` 自动降级；分隔条拖动改比例；
 * - 终端上下分屏在 `TerminalTab` 内部（两个独立 PTY）。
 *
 * 宽度与 tab 同样记在 localStorage（坏值/隐私模式回落缺省，见 `dock.ts`）；宽度用**内联 style**
 * （CSS 里的 `--dock` 只是缺省），拖拽时只改 state、松手才落盘。
 */
export function Dock({ collapsed, onToggle, changesSignal }: DockProps) {
  const [tab, setTab] = useState<面板tab>(() => 读取面板tab())
  const [width, setWidth] = useState<number>(() => 读取面板宽())
  const [布局, set布局] = useState<dock布局>(() => 读取布局())
  const [float, setFloat] = useState<boolean>(() => 读取浮出())
  const [固定, set固定] = useState<boolean>(() => 读取浮出固定())
  const [rect, setRect] = useState<浮出矩形>(() => 读取浮出矩形())
  const [ratio, setRatio] = useState<number>(() => 读取分栏比())
  const [side, setSide] = useState<面板tab>(() => 读取附栏tab(undefined, 读取面板tab()))
  const [facts, setFacts] = useState<GitFacts | null>(null)
  const [gitError, setGitError] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [termStats, setTermStats] = useState({ running: 0, total: 0 })
  const [terminalSignal, setTerminalSignal] = useState(0)

  // 回合改动卡「查看变更」：不强制展开（用户可能刻意收起了右栏）——只切 tab；
  // 展开由 App 的 setDockOpen 负责（点击动作本来就是「打开看」）。
  useEffect(() => {
    if ((changesSignal ?? 0) > 0) setTab('diff')
  }, [changesSignal])
  const drag = useRef<{ startX: number; startW: number } | null>(null)
  const floatDrag = useRef<{ dx: number; dy: number } | null>(null)
  const floatResize = useRef<{ startX: number; startY: number; startW: number; startH: number } | null>(null)
  const splitDrag = useRef<{ startX: number; startRatio: number; width: number } | null>(null)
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

  const 切主栏 = (next: 面板tab): void => {
    // 三栏里 tab 只决定「主栏」，而三栏的主栏固定是文件：点终端/改动 = 把它放进附栏（原型 02 卡的口径）
    if (布局 === '三栏' && next !== 'files') {
      if (side !== next) {
        setSide(next)
        保存附栏tab(undefined, next)
      }
      return
    }
    if (next === side) {
      // 附栏不能与主栏同页：换主栏时把旧主栏挪到附栏（两栏始终显示不同内容）
      const 旧主栏 = tab
      setSide(旧主栏)
      保存附栏tab(undefined, 旧主栏)
    }
    setTab(next)
    保存面板tab(undefined, next)
  }

  const 切布局 = (next: dock布局): void => {
    if (next === '三栏' && tab !== 'files') {
      setTab('files')
      保存面板tab(undefined, 'files')
    }
    set布局(保存布局(undefined, next))
    // 三栏默认把主栏份额调大：树固定 176，预览要留得下（否则 640 宽下预览只剩 ~140px）
    if (next === '三栏' && ratio < 0.55) {
      setRatio(保存分栏比(undefined, 0.62))
    }
    if (next !== '单栏' && side === (next === '三栏' ? 'files' : tab)) {
      const 附 = 附栏首选tab(tab)
      setSide(附)
      保存附栏tab(undefined, 附)
    }
  }

  const 换附栏 = (next: 面板tab): void => {
    if (next === tab) return
    setSide(next)
    保存附栏tab(undefined, next)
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

  // ── 分栏：主栏 + 附栏，分隔条拖动改比例 ─────────────────────────────────
  const startSplitDrag = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    splitDrag.current = { startX: event.clientX, startRatio: ratio, width: 面板宽() }
  }

  const moveSplitDrag = (event: React.PointerEvent<HTMLSpanElement>): void => {
    const state = splitDrag.current
    if (state === null || state.width <= 0) return
    const next = 夹取分栏比(state.startRatio + (event.clientX - state.startX) / state.width)
    setRatio(next)
    保存分栏比(undefined, next)
  }

  const endSplitDrag = (event: React.PointerEvent<HTMLSpanElement>): void => {
    if (splitDrag.current === null) return
    splitDrag.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针已经释放 */
    }
    保存分栏比(undefined, ratio)
  }

  /** 当前面板像素宽（分栏比例按它算；浮出时按浮层宽）。 */
  const 面板宽 = (): number => (float ? rect.width : width)

  const 页签内容 = (which: 面板tab, 宽: number, 强制三栏: boolean) => {
    if (which === 'files') {
      return (
        <div className="dock-body files">
          <FilesTab
            width={宽}
            changed={changed}
            refreshKey={refreshKey}
            root={facts?.root ?? ''}
            forceSplit={强制三栏}
            onCollapseTree={强制三栏 ? () => { 切布局('双栏') } : undefined}
          />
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
    return <Rail tab={tab} onExpand={(next) => { 切主栏(next); onToggle() }} />
  }

  const 有效 = 有效布局(布局, 面板宽(), tab)
  const 主栏像素 = Math.max(240, Math.round((面板宽() - 5) * ratio))
  const 附栏像素 = Math.max(200, 面板宽() - 5 - 主栏像素)

  const 主体 = 有效 === '单栏' ? (
    <div className={`dock-body-wrap ${tab}`}>{页签内容(tab, 面板宽(), false)}</div>
  ) : (
    <div className="dock-panes">
      <div className="dock-pane" style={{ flex: `0 0 ${String(主栏像素)}px` }}>
        {页签内容(tab, 主栏像素, 有效 === '三栏')}
      </div>
      <span
        className="dock-splitter"
        title="拖动分栏（双击复位 50%）"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整分栏"
        onPointerDown={startSplitDrag}
        onPointerMove={moveSplitDrag}
        onPointerUp={endSplitDrag}
        onPointerCancel={endSplitDrag}
        onDoubleClick={() => { setRatio(保存分栏比(undefined, 0.5)) }}
      />
      <div className="dock-pane side">
        <div className="dock-side-head">
          <TabIcon tab={side} />
          <span className="nm">{tabs.find((item) => item.id === side)?.label ?? side}</span>
          <span className="grow" />
          <button className="ib" title="关闭附栏（回单栏）" aria-label="关闭附栏" onClick={() => { 切布局('单栏') }}>✕</button>
        </div>
        {页签内容(side, 附栏像素, false)}
      </div>
    </div>
  )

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
          <span className="float-title">面板 · {tabs.find((item) => item.id === tab)?.label ?? tab}</span>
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
        {tabs.map((item) => (
          <button key={item.id} className={tab === item.id ? 'dock-tab active' : 'dock-tab'} onClick={() => { 切主栏(item.id) }}>
            {item.label}
          </button>
        ))}
        <span className="grow" />
        <span className="seg" role="group" aria-label="布局">
          {布局项.map((item) => (
            <button
              key={item}
              className={布局 === item ? 'on' : ''}
              title={item === '三栏' ? '文件树 + 预览 + 附栏（主栏=文件；窄了自动降级）' : item === '双栏' ? '主栏 + 附栏' : '只留主栏'}
              aria-pressed={布局 === item}
              onClick={() => { 切布局(item) }}
            >{item}</button>
          ))}
        </span>
        {有效 !== 布局 ? <span className="seg-note" title="窗口/面板不够宽，已按原型规则自动降级">自动降为{有效}</span> : null}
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

      {主体}

      <div className="dock-footer">
        <button className="status-line" title={facts?.root ?? '工作区'} onClick={() => { 切主栏('diff') }}>
          <span className="dot" style={{ background: 'var(--green)' }} />
          {facts?.branch === undefined ? (gitError === null ? '工作区已连接' : 'git 读不到') : facts.branch}
          {facts !== null && (facts.ahead ?? 0) > 0 ? <span className="dim">↑{facts.ahead}</span> : null}
          {facts !== null && (facts.behind ?? 0) > 0 ? <span className="dim">↓{facts.behind}</span> : null}
        </button>
        <span className="grow" />
        <button className="ft-r" title="打开改动" onClick={() => { 切主栏('diff') }}>
          {facts === null ? '' : `${String(facts.changed.length)} 个改动`}
        </button>
        <button className="ft-r" title="打开终端" onClick={() => { 切主栏('term') }}>
          {termStats.running} 个终端运行中
        </button>
        <button className="ft-r" title="新建终端" onClick={() => { if (tab !== 'term') 切主栏('term'); setTerminalSignal((value) => value + 1) }}>＋</button>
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
