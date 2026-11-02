/**
 * 会话头（旧 `packages/server/src/ui/html.ts` 的 `#sesshead` 形态）：
 * 标题行（标题 + 导出 / 更多动作 / 右栏开关）——**没选会话就没有这一块**（空态交给 hero）。
 *
 * 标题显示**人话名字**（`/sessions` 的派生 title），文件名退到 tooltip——它仍是 `--resume` 要用的东西。
 * 改名是行内输入框（不弹原生 prompt：它挡整页、样式不可控），靠 store.rename 落服务端后重列。
 */
import { useState, type ReactNode } from 'react'

import { store } from '../state/store.ts'
import { TaskMenu } from '../tasks/Tasks.tsx'
import { TrajectoryTabs, type TrajViewMode } from '../traj/TrajectoryView.tsx'
import { SessionMenu } from './sessionActions.tsx'

export interface SessionHeadProps {
  /** 当前会话（根 + 文件名）；为 null 时整块不画。 */
  session: { root: string; name: string } | null
  /** 右栏是否开着（按钮的 aria-expanded / 收起态）；接线方不传时右栏按钮不画。 */
  dockOpen?: boolean
  onToggleDock?: () => void
  /** 「对话 / 轨迹」当前档；不传则页签不画（保持老调用面的形态）。 */
  view?: TrajViewMode
  onView?: (mode: TrajViewMode) => void
}

export function SessionHead({ session, dockOpen, onToggleDock, view, onView }: SessionHeadProps): ReactNode {
  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')

  if (session === null) return null
  const title = store.titleOf(session.name)

  const commit = (next: string): void => {
    setRenaming(false)
    const trimmed = next.trim()
    if (trimmed === '' || trimmed === title) return
    void store.rename(session.name, trimmed)
  }

  return (
    <div className="sesshead">
      <div className="titleRow">
        <div className="titleCluster">
          {renaming ? (
            <input
              className="sessname"
              aria-label="新名字"
              autoFocus
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commit(draft)
                }
                if (event.key === 'Escape') {
                  event.preventDefault()
                  setRenaming(false)
                }
              }}
              onBlur={() => commit(draft)}
            />
          ) : (
            <span className="meta" id="title" title={session.name} onDoubleClick={() => {
              setDraft(title)
              setRenaming(true)
            }}>
              {title}
            </span>
          )}
        </div>
        <div className="headerUtilities" style={{ position: 'relative' }}>
          <TaskMenu />
          <a className="btn" id="export" download href={store.exportUrl(session.name)} title="把这条会话的原始 JSONL 导出来">
            导出此会话
          </a>
          <button
            className="iconButton"
            id="more"
            title="更多会话操作（重命名 / 分支 / 归档 / 删除）"
            aria-haspopup="menu"
            aria-expanded={menuOpen ? 'true' : 'false'}
            aria-label="更多会话操作"
            onClick={() => setMenuOpen((open) => !open)}
          >
            ⋯
          </button>
          {menuOpen ? (
            <SessionMenu
              name={session.name}
              title={title}
              archived={false}
              style={{ top: 36, right: 36 }}
              onRename={() => {
                setDraft(title)
                setRenaming(true)
              }}
              onClose={() => setMenuOpen(false)}
            />
          ) : null}
          {onToggleDock === undefined ? null : (
            <button
              className="iconButton"
              id="files"
              title="右侧栏（文件 / 预览 / 终端）"
              aria-expanded={dockOpen === true ? 'true' : 'false'}
              aria-controls="rightdock"
              aria-label="右侧栏"
              onClick={onToggleDock}
            >
              ▤
            </button>
          )}
        </div>
      </div>
      {view === undefined || onView === undefined ? null : (
        <div className="viewTabs" role="tablist" aria-label="会话视图">
          <TrajectoryTabs mode={view} onMode={onView} />
        </div>
      )}
    </div>
  )
}
