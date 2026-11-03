/**
 * 右栏 dock（`spec/web-ui.md` 决策 24 / 55–56；`spec/web-frontend.md` 第 6 步）：
 * 标签式多面板容器 + 文件树 / 预览 / 变更 / 改动四类页 + 引导兜底页。
 *
 * 接口固定为**无 props** 的 `Dock()`：
 * - 开合 / 全屏 / 宽度在组件外的 `ui.ts` 小 store 里；会话头那枚 `#files` 用本文件重新导出的
 *   `useDockUi()` + `toggleDock()` 接线（`components/SessionHead.tsx` 已留 `dockOpen` /
 *   `onToggleDock` 两个口），**不再**在 Dock 里给 DOM 挂第二份监听（双入口会互抵）；
 * - 宽度走 `--dock-w`（旧页同一个 CSS 接缝）：并排写 px、占满写
 *   `calc(var(--ui-vw) - var(--rail-w, 280px))`；
 * - 标签表规则全部委托 `model.ts`（底层是 `core/dock.ts` 的四条旧规则）。
 *
 * 每枚标签一份页状态：`dockpages` 里所有已开页都保持挂载，只有当前那枚不 `hidden`
 * （旧页「切标签不重画」的语义；React 侧靠不卸载组件保证）。
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react'

import { dockMenuPos as dockMenuPosRaw } from '../core/dock-menu.ts'
import { railWidthNow as railWidthNowRaw } from '../core/dockw.ts'
import { resolveUiScale } from '../core/ui-scale.ts'
import { store } from '../state/store.ts'
import { useStore } from '../state/useStore.ts'
import { useWorkspaceWatch } from '../watch/useWorkspaceWatch.ts'

import { DiffPane } from './DiffPane.tsx'
import { DockView } from './DockView.tsx'
import { FilesPane } from './FilesPane.tsx'
import { GitPane } from './GitPane.tsx'
import { GuideView } from './GuideView.tsx'
import { TerminalPane } from '../terminal/TerminalPane.tsx'
import { PreviewPane } from './PreviewPane.tsx'
import {
  GUIDE_ENTRIES,
  canCloseTab,
  closeTab as closeTabModel,
  guideEntriesDescribed,
  makeTab,
  openTab,
  replaceGuideTab,
  seedGuideTab,
  tabAt,
  workspaceLabel,
} from './model.ts'
import { dockCssWidthOf, dockLayoutOf, draggedDockWidth, layoutPxOf, layoutWidthOf, steppedDockWidth } from './geometry.ts'
import { setDockFull, setDockOpen, setDockWidth, toggleDock, useDockUi } from './ui.ts'
import type { DockKind, DockTab } from './types.ts'

const railWidthNow = railWidthNowRaw as () => number

interface DockMenuRect {
  left: number
  top: number
  bottom: number
}

const dockMenuPos = dockMenuPosRaw as (btnRect: DockMenuRect, menuWidth: number, viewportWidth: number) => { left: number; top: number }

/**
 * 会话头那枚 `#files` 的接线面（按钮不在 dock 子树里，所以从这里导出）：
 * `useDockUi()` 取开合状态、`toggleDock()` / `setDockOpen()` 驱动它。
 * `components/SessionHead.tsx` 已留好 `dockOpen` + `onToggleDock` 两个口。
 */
export { setDockOpen, toggleDock, useDockUi }

export function Dock(): ReactElement {
  const ui = useDockUi()
  const state = useStore()
  // 工作区变更订阅：跟着会话走（一条 EventSource 扇出给各页；不连 store 改动的边）。
  const watch = useWorkspaceWatch(state.session === null ? null : state.session.name)
  const [tabs, setTabs] = useState<DockTab[]>([])
  const [current, setCurrent] = useState('')
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuPos, setMenuPos] = useState({ left: 0, top: 0 })
  const [dragging, setDragging] = useState(false)
  const [viewportTick, setViewportTick] = useState(0)
  const seq = useRef(0)
  const dragWidth = useRef<number | null>(null)
  const asideRef = useRef<HTMLElement>(null)
  const stripRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)

  const nextId = (): string => {
    seq.current += 1
    return `d${seq.current}`
  }

  // 窗口尺寸 / 左栏宽变化 ⇒ 重新解算形态（旧页 resize 时也重算；这里靠一次自增渲染）。
  // 左栏收起（280→56）是**另一个来源**：旧页 `setCollapsed` 手调 applyDockLayout（page.js:5140），
  // React 版左栏不归 dock 管，所以在这里盯它的 offsetWidth（ResizeObserver 一条，别处不用知道）。
  useEffect(() => {
    const onResize = (): void => setViewportTick((n) => n + 1)
    window.addEventListener('resize', onResize)
    let observer: ResizeObserver | null = null
    const rail = document.querySelector('aside')
    if (rail !== null && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(onResize)
      observer.observe(rail)
    }
    return () => {
      window.removeEventListener('resize', onResize)
      observer?.disconnect()
    }
  }, [])

  const winW = typeof window === 'undefined' ? 1280 : window.innerWidth
  const scale =
    typeof window === 'undefined'
      ? 1
      : (resolveUiScale(state.prefs.scale, winW, window.innerHeight) as number)
  const layoutWinW = layoutWidthOf(winW, scale)
  const railW =
    typeof document === 'undefined'
      ? 280
      : railWidthNow()
  // 没存过宽度（0）时按 **dsh 实测的缺省 = 45vw** 落（2026-11-03 第六批对账：dsh 右栏 1600→720、
  // 1400→630，正好 45%，两档线性；`core/dockw.ts` 的 352 只是坏值兜底、不再当产品缺省）。
  const wantedDockWidth = ui.width > 0 ? ui.width : Math.round(layoutWinW * 0.45)
  const layout = dockLayoutOf(layoutWinW, railW, wantedDockWidth, ui.full)
  const dockCssWidth = dockCssWidthOf(layout)
  // 占满由有效形态决定：窗口装不下时即使没点过全屏也要占满（按钮此时不摆）。
  const autoFull = layout.mode === 'fullscreen'

  // 宽度落到唯一的 CSS 接缝上（旧页 `--dock-w`）。关闭时也写：下次打开不闪一下旧宽度。
  useEffect(() => {
    document.documentElement.style.setProperty('--dock-w', dockCssWidth)
  }, [dockCssWidth])

  // 空栏展开 ⇒ 种兜底页（旧页 seedDock）；只在「开着且一枚都没有」时种一次。
  useEffect(() => {
    if (!ui.open || tabs.length > 0) return
    const tab = seedGuideTab(nextId)
    setTabs([tab])
    setCurrent(tab.id)
  }, [ui.open, tabs.length])

  // 「只看了 N 层目录」要如实说一声（旧页 /watch 的 ready 帧处理，page.js:2236-2238）。
  useEffect(() => {
    if (watch.ready === null || watch.ready.truncated !== true) return
    store.note(`变更订阅只看了 ${watch.ready.dirs} 层目录——有些子树的改动收不到（重开页面可再试）`)
  }, [watch.ready])

  // 开合状态同步到那个按钮的无障碍属性（旧页判据钉过这一对）。
  useEffect(() => {
    const trigger = document.getElementById('files')
    if (trigger !== null) trigger.setAttribute('aria-expanded', ui.open ? 'true' : 'false')
  }, [ui.open])

  // ＋菜单的定位：按钮矩形换算回布局空间（决策 62），再走 core 的 dockMenuPos。
  useEffect(() => {
    if (!menuOpen || typeof window === 'undefined') return
    const button = addButtonRef.current
    if (button === null) return
    const rect = button.getBoundingClientRect()
    setMenuPos(
      dockMenuPos(
        { left: layoutPxOf(rect.left, scale), top: layoutPxOf(rect.top, scale), bottom: layoutPxOf(rect.bottom, scale) },
        180,
        layoutWinW,
      ),
    )
  }, [menuOpen, scale, layoutWinW, viewportTick])

  // 菜单打开后点外面收起（旧页 document 级那一条）。
  useEffect(() => {
    if (!menuOpen) return
    const onDocumentClick = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (menuRef.current?.contains(target) === true) return
      if (addButtonRef.current?.contains(target) === true) return
      setMenuOpen(false)
    }
    document.addEventListener('click', onDocumentClick)
    return () => {
      document.removeEventListener('click', onDocumentClick)
    }
  }, [menuOpen])

  // 标题放不下时给尾部渐隐（旧页 paintChipClips 量真宽度；这里在布局后标 data-clipped）。
  useEffect(() => {
    const strip = stripRef.current
    if (strip === null) return
    for (const node of Array.from(strip.querySelectorAll('.docktabtitle'))) {
      if (node.scrollWidth > node.clientWidth + 1) node.setAttribute('data-clipped', '')
      else node.removeAttribute('data-clipped')
    }
  }, [tabs, current, ui.open, viewportTick])

  const focusTab = (id: string): void => setCurrent(id)

  const openPane = (kind: DockKind, address: string): void => {
    const existing = tabAt(tabs, kind, address)
    if (existing !== null) {
      setCurrent(existing.id)
      setDockOpen(true)
      return
    }
    const opened = openTab(tabs, kind, address, nextId)
    setTabs(opened.tabs)
    setCurrent(opened.tab.id)
    setDockOpen(true)
  }

  const openPreview = (path: string): void => openPane('preview', path)
  const openDiff = (path: string): void => openPane('diff', path)

  const openKind = (kind: DockKind): void => {
    setMenuOpen(false)
    if (kind === 'files' || kind === 'git' || kind === 'terminal' || kind === 'guide') openPane(kind, '')
  }

  const openFromGuide = (kind: DockKind): void => {
    const existing = tabAt(tabs, kind, '')
    if (existing !== null) {
      setCurrent(existing.id)
      setDockOpen(true)
      return
    }
    const guideTab = tabs.find((tab) => tab.kind === 'guide')
    const tab = makeTab(nextId(), kind, '')
    setTabs(guideTab === undefined ? [...tabs, tab] : replaceGuideTab(tabs, guideTab.id, tab))
    setCurrent(tab.id)
    setDockOpen(true)
  }

  const closeTab = (id: string): void => {
    if (!canCloseTab(tabs, id)) return
    const result = closeTabModel(tabs, current, id)
    setTabs(result.tabs)
    setCurrent(result.cur)
    if (result.collapse) setDockOpen(false)
  }

  // 起步宽度取**量到的实际宽**（旧页读 `$('rightdock').offsetWidth`）：CSS 的 max-width 可能
  // 把 `--dock-w` 再夹一次，实际值才是用户看到的那条边。
  const measuredDockWidth = (): number => {
    const node = asideRef.current
    const px = node === null ? 0 : node.offsetWidth
    return px > 0 ? px : layout.width
  }

  const onResizeStart = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    event.preventDefault()
    dragWidth.current = measuredDockWidth()
    setDragging(true)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 老引擎没有指针捕获：window 上的 pointermove 仍会到（旧页同款兜底）
    }
  }

  const onResizeMove = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (dragWidth.current === null) return
    const px = draggedDockWidth(event.clientX, layoutWinW, scale, railW)
    dragWidth.current = px
    setDockWidth(px, false)
  }

  const onResizeEnd = (): void => {
    setDragging(false)
    if (dragWidth.current === null) return
    // 松手落盘的是**实际宽度**（旧页 `$('rightdock').offsetWidth`），不是拖动表达式算出的愿望值。
    setDockWidth(measuredDockWidth(), true)
    dragWidth.current = null
  }

  const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const delta = event.key === 'ArrowLeft' ? 32 : -32
    setDockWidth(steppedDockWidth(measuredDockWidth(), delta, layoutWinW, railW), true)
  }

  const onToggleAddMenu = (event: ReactMouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    setMenuOpen((open) => !open)
  }

  const pages = tabs.map((tab) => (
    <div className="dockpage" data-kind={tab.kind} key={tab.id} hidden={tab.id !== current}>
      {tab.kind === 'files' ? (
        <FilesPane
          rootName={workspaceLabel(state.sessions, state.activeRoot)}
          onOpenPreview={openPreview}
          watchSubscribe={watch.subscribe}
        />
      ) : tab.kind === 'preview' ? (
        // 探针只盯**看得见**的那一份（旧页 `activePreviewCtx`：栏收起/当前页不是它就不探，
        // `page.js:7413-7418`）——它是在向读者报「你正看着的东西变了」，藏着的页不报。
        <PreviewPane
          path={tab.address}
          watchSubscribe={ui.open && tab.id === current ? watch.subscribe : null}
        />
      ) : tab.kind === 'git' ? (
        <GitPane onOpenDiff={openDiff} watchSubscribe={watch.subscribe} />
      ) : tab.kind === 'diff' ? (
        <DiffPane path={tab.address} />
      ) : tab.kind === 'terminal' ? (
        // 隐藏页不建 shell（旧页是「开标签才建页」；新 dock 会预挂载全部页，所以要 active 门）
        <TerminalPane session={state.session?.name ?? null} active={tab.id === current} />
      ) : (
        <GuideView entries={GUIDE_ENTRIES} described={guideEntriesDescribed()} onOpen={openFromGuide} />
      )}
    </div>
  ))

  return (
    <DockView
      open={ui.open}
      full={layout.full}
      autoFull={autoFull}
      dragging={dragging}
      tabs={tabs}
      current={current}
      menuOpen={menuOpen}
      menuPos={menuPos}
      pages={pages}
      asideRef={asideRef}
      stripRef={stripRef}
      menuRef={menuRef}
      addButtonRef={addButtonRef}
      onToggleFull={() => setDockFull(!ui.full)}
      onCollapse={() => setDockOpen(false)}
      onToggleAddMenu={onToggleAddMenu}
      onTabFocus={focusTab}
      onTabClose={closeTab}
      onOpenKind={openKind}
      onResizeStart={onResizeStart}
      onResizeMove={onResizeMove}
      onResizeEnd={onResizeEnd}
      onResizeKeyDown={onResizeKeyDown}
    />
  )
}
