/**
 * 工作区菜单 / 项目选择器的**纯呈现**（旧页 `#wsmenu` 与 `#picker` 的 DOM 逐字对齐）。
 *
 * 无 hooks、不取数：数据与回调由 `hooks.ts` 的 `useWorkspaceSwitcher` 注入 ⇒ 判据可以直接调函数
 * 拿元素树、`renderToStaticMarkup` 断骨架，还能 `invoke` 回调（本仓 `.ts` + 无 jsdom 的既有做法，
 * 见 `packages/web/test/tasks/view.test.ts`）。
 *
 * class/id 沿用旧页（`packages/web/src/styles/page.css` 已逐字迁入：`:988-1013` 菜单、`:793-815` 选择器）：
 *   · `#wsmenu.wsmenu` → `.wsmrow` > `button`（`.wsm-sub` + 可选 `button.wsmdel`）+ 「浏览目录…」
 *   · `#picker.modal[dialog]` → `.box` > `.phead` / `.ppath#picker-path` / `.plist#picker-list` / `.pfoot#picker-note`
 */
import type { JSX, RefObject } from 'react'

import type { DirListing, WorkspaceMenuRow } from './model.ts'

export interface WorkspaceMenuProps {
  /** 菜单是否展开（旧页 `box.hidden` 的反面；`aria-expanded` 也跟它走）。 */
  open: boolean
  rows: WorkspaceMenuRow[]
  /** 菜单内提示行（读不到工作区列表 / 切不过去 / 移除失败）；`''` = 不画。 */
  note: string
  loading: boolean
  /** 一行被点了（**只有非当前项**才会调；当前项点击只收起菜单，旧页 `page.js:1437` 同款）。 */
  onSwitch: (root: string) => void
  onUnregister: (row: WorkspaceMenuRow) => void
  /** 最后一项「浏览目录…」（旧页 `page.js:1464-1471`：先收菜单再开 picker）。 */
  onBrowse: () => void
  /** 点行 / 浏览时先收起菜单（旧页 `box.hidden = true`；不传则保持展开由调用方处理）。 */
  onClose?: () => void
}

export function WorkspaceMenu({
  open,
  rows,
  note,
  loading,
  onSwitch,
  onUnregister,
  onBrowse,
  onClose,
}: WorkspaceMenuProps): JSX.Element {
  return (
    <div id="wsmenu" className="wsmenu" hidden={!open}>
      {rows.map((row) => (
        <div className="wsmrow" key={row.workspaceId}>
          <button
            aria-current={row.active ? 'true' : 'false'}
            className={row.exists === false ? 'gone' : undefined}
            onClick={() => {
              onClose?.()
              if (!row.active) onSwitch(row.root)
            }}
          >
            {row.name}
            <span className="wsm-sub">{row.sub}</span>
          </button>
          {row.canUnregister ? (
            <button
              className="wsmdel"
              title="移除这条工作区登记（目录里的会话文件不动，只是不再出现在菜单里）"
              aria-label={`移除登记：${row.name}`}
              onClick={(event) => {
                event.stopPropagation()
                onUnregister(row)
              }}
            >
              移除
            </button>
          ) : null}
        </div>
      ))}
      {loading ? <div className="fnote">读取中…</div> : null}
      {note === '' ? null : <div className="fnote">{note}</div>}
      <button
        onClick={() => {
          onClose?.()
          onBrowse()
        }}
      >
        浏览目录…
        <span className="wsm-sub">登记新项目</span>
      </button>
    </div>
  )
}

export interface WorkspacePickerProps {
  open: boolean
  /** `null` = 这一层还没读到（加载中或失败）——**此时不许画「这里没有子目录」**。 */
  listing: DirListing | null
  /** 页脚提示：`读取中…` / `切换中…` / `读不到：…` / `切不了：…` / `''`（旧页 `#picker-note`）。 */
  note: string
  /** 有请求在飞（只用来标 `aria-busy`，不禁按钮：旧页 page.js 也没有禁）。 */
  busy: boolean
  onEnter: (path: string) => void
  onUp: (path: string) => void
  onChoose: () => void
  onClose: () => void
  /** 点外面/Esc 要判「点在浮层里没有」——容器 ref 由 hook 持有。 */
  boxRef?: RefObject<HTMLDivElement | null>
}

export function WorkspacePicker({
  open,
  listing,
  note,
  busy,
  onEnter,
  onUp,
  onChoose,
  onClose,
  boxRef,
}: WorkspacePickerProps): JSX.Element {
  return (
    <div id="picker" className="modal" hidden={!open} role="dialog" aria-label="选择项目目录">
      <div className="box" ref={boxRef} aria-busy={busy ? 'true' : undefined}>
        <div className="phead">
          <span>选择项目目录</span>
          <span className="spacer" />
          <button id="picker-close" className="btn" title="关闭" onClick={onClose}>
            ×
          </button>
        </div>
        <div id="picker-path" className="ppath">
          {listing === null ? '' : listing.path}
        </div>
        <div id="picker-list" className="plist">
          {listing === null ? null : (
            <>
              {listing.parent === null ? null : (
                <button className="prow up" onClick={() => onUp(listing.parent ?? '')}>
                  ↑ 上一层
                </button>
              )}
              {listing.dirs.map((dir) => (
                <button className="prow" key={dir.path} onClick={() => onEnter(dir.path)}>
                  {dir.name}/
                </button>
              ))}
              {listing.dirs.length === 0 ? <div className="fnote">（这里没有子目录）</div> : null}
              {listing.truncated ? <div className="fnote">（目录太多，只显示了一部分）</div> : null}
            </>
          )}
        </div>
        <div className="pfoot">
          <span id="picker-note" className="fnote">
            {note}
          </span>
          <span className="spacer" />
          <button id="picker-choose" className="btn" onClick={onChoose}>
            选中此目录
          </button>
        </div>
      </div>
    </div>
  )
}
