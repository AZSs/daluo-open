/**
 * 右栏 dock 的**呈现层**（旧页 `html.ts` 的 `.docktabs` / `.dockstrip` / `.dockpage` 结构逐块对应）：
 * 标签胶囊条（当前胶囊填色、槽心竖线、关闭钮悬停才现）、控制钮（＋ / 全屏 / 收起）、
 * ＋菜单、页容器、拖宽手柄。class/id 与旧页一致，`page.css` 一行不改。
 *
 * 这里**没有状态**：开合/全屏/宽度/标签表/菜单位置都由 `Dock` 传入（`DockView` 因此可以直接
 * `renderToStaticMarkup` 判结构），每条交互只回调。
 */
import {
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react'

import { KindGlyph } from './FileIcon.tsx'
import { DOCK_KIND_TITLES, DOCK_MENU_KINDS, canCloseTab, neighborTab } from './model.ts'
import type { DockKind, DockTab } from './types.ts'

export interface DockViewProps {
  open: boolean
  /** 有效占满（用户要求或窗口装不下）。 */
  full: boolean
  /** 窗口装不下导致的自动占满——全屏钮此时不摆（按了也改变不了形态）。 */
  autoFull: boolean
  /** 正在拖宽（给手柄上 `data-dragging`，CSS 用它高亮）。 */
  dragging: boolean
  tabs: readonly DockTab[]
  current: string
  menuOpen: boolean
  menuPos: { left: number; top: number }
  pages: ReactNode
  asideRef?: Ref<HTMLElement>
  stripRef?: Ref<HTMLDivElement>
  menuRef?: Ref<HTMLDivElement>
  addButtonRef?: Ref<HTMLButtonElement>
  onToggleFull: () => void
  onCollapse: () => void
  onToggleAddMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void
  onTabFocus: (id: string) => void
  onTabClose: (id: string) => void
  onOpenKind: (kind: DockKind) => void
  onResizeStart: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onResizeMove: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onResizeEnd: (event: ReactPointerEvent<HTMLButtonElement>) => void
  onResizeKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void
}

/** 一枚标签胶囊（旧页 `dockChip`：标题带类型字形；关得到时才有 `.dockx`）。 */
function TabChip({
  tab,
  current,
  closable,
  onFocus,
  onClose,
  onStep,
}: {
  tab: DockTab
  current: boolean
  closable: boolean
  onFocus: (id: string) => void
  onClose: (id: string) => void
  onStep: (id: string, step: number) => void
}): ReactElement {
  return (
    <div
      className={`docktab${current ? ' cur' : ''}${closable ? '' : ' quiet'}`}
      role="tab"
      aria-selected={current}
      tabIndex={current ? 0 : -1}
      title={tab.address === '' ? tab.title : tab.address}
      onClick={() => onFocus(tab.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onFocus(tab.id)
          return
        }
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          event.preventDefault()
          onStep(tab.id, event.key === 'ArrowRight' ? 1 : -1)
          return
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault()
          onClose(tab.id)
        }
      }}
    >
      <span className="docktabtitle">
        <KindGlyph kind={tab.kind} size={16} />
        <span>{tab.title}</span>
      </span>
      {closable ? (
        <button
          className="dockx"
          type="button"
          aria-label={`关闭 ${tab.title}`}
          onClick={(event) => {
            event.stopPropagation()
            onClose(tab.id)
          }}
        >
          <svg width={14} height={14} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" fill="none" />
          </svg>
        </button>
      ) : null}
    </div>
  )
}

export function DockView(props: DockViewProps): ReactElement {
  const {
    open,
    full,
    autoFull,
    dragging,
    tabs,
    current,
    menuOpen,
    menuPos,
    pages,
    asideRef,
    stripRef,
    menuRef,
    addButtonRef,
  } = props
  return (
    <Fragment>
      <button
        className="fresize"
        id="fresize"
        type="button"
        title="拖动调宽（只影响这台浏览器）"
        aria-label="调整右侧栏宽度"
        hidden={!open || full}
        data-dragging={dragging ? '1' : undefined}
        onPointerDown={props.onResizeStart}
        onPointerMove={props.onResizeMove}
        onPointerUp={props.onResizeEnd}
        onPointerCancel={props.onResizeEnd}
        onKeyDown={props.onResizeKeyDown}
      />
      <aside ref={asideRef} className={full ? 'rightdock full' : 'rightdock'} id="rightdock" hidden={!open} aria-label="右侧栏">
        <div className="docktabs">
          <div className="dockstrip" ref={stripRef} role="tablist" aria-label="面板">
            {tabs.map((tab, index) => (
              <Fragment key={tab.id}>
                {index > 0 ? <div className="dockslot" /> : null}
                <TabChip
                  tab={tab}
                  current={tab.id === current}
                  closable={canCloseTab(tabs, tab.id)}
                  onFocus={props.onTabFocus}
                  onClose={props.onTabClose}
                  onStep={(id, step) => {
                    const next = neighborTab(tabs, id, step)
                    if (next !== id) props.onTabFocus(next)
                  }}
                />
              </Fragment>
            ))}
          </div>
          <div className="dockfill" />
          <div className="dockchrome">
            <button
              ref={addButtonRef}
              className="dockadd"
              id="dock-add"
              type="button"
              title="打开一个面板"
              aria-label="打开一个面板"
              aria-haspopup="menu"
              aria-expanded={menuOpen ? 'true' : 'false'}
              onClick={props.onToggleAddMenu}
            >
              <svg width={14} height={14} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" />
              </svg>
            </button>
            {autoFull ? null : (
              <button
                className="iconButton"
                id="dock-full"
                type="button"
                title={full ? '退出占满' : '右栏占满窗口'}
                aria-label={full ? '退出占满' : '右栏占满窗口'}
                aria-pressed={full}
                onClick={props.onToggleFull}
              >
                <svg width={15} height={15} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path
                    d="M6 2H2v4M10 2h4v4M6 14H2v-4M10 14h4v-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )}
            <button className="iconButton" id="dock-collapse" type="button" title="收起右栏" aria-label="收起右栏" onClick={props.onCollapse}>
              <svg width={15} height={15} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <rect x={1.6} y={2.6} width={12.8} height={10.8} rx={2.4} fill="none" stroke="currentColor" strokeWidth={1.4} />
                <path d="M10.4 2.6v10.8" stroke="currentColor" strokeWidth={1.4} />
              </svg>
            </button>
          </div>
        </div>
        <div
          className="appmenu dockmenu"
          ref={menuRef}
          role="menu"
          hidden={!menuOpen}
          style={{ left: menuPos.left, top: menuPos.top, width: 180 }}
        >
          {DOCK_MENU_KINDS.map((kind) => {
            const opened = tabs.some((tab) => tab.kind === kind && tab.address === '')
            return (
              <button
                key={kind}
                className={opened ? 'on' : undefined}
                type="button"
                role="menuitem"
                onClick={() => props.onOpenKind(kind)}
              >
                {DOCK_KIND_TITLES[kind]}
              </button>
            )
          })}
        </div>
        <div className="dockpages">{pages}</div>
      </aside>
    </Fragment>
  )
}
