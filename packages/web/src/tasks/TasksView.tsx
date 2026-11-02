/**
 * 任务区的两个视图（无 hooks、无 fetch）：
 * - **侧栏段**（`#taskarea.taskArea`）：`.taskHead`（`.taskTitle` 任务 + `#task-head-count`）+ `#tasklist`，
 *   行是 `.taskrow[data-state]` > `.tcmd` + `.tmeta`；空态 `.taskEmpty`；
 * - **菜单**（`#taskmenu[role=menu]`，旧页 `#tasks` 钮弹出）：行同款，另加「停止」钮（`button.btn`）与
 *   点开展开的 `pre.taskout`（输出尾巴）。
 *
 * DOM 形状照旧页 `renderTaskSection` / `renderTasks`（`page.js:5549`/`:5600` 一带），
 * 类名/属性逐字对齐 `packages/web/src/styles/page.css`（别在组件里另起一套）。
 */

import { Fragment } from 'react'
import type { CSSProperties, ReactElement, RefObject } from 'react'

import { emptyText, outputText, taskButtonText, taskButtonTitle, taskCountText } from './tasks.ts'

import type { TaskRowView } from './tasks.ts'

export interface TasksSectionViewProps {
  /** 行视图（`taskRows` 的产物；菜单与段共用同一种）。 */
  rows: readonly TaskRowView[]
  /** 取不到任务时的原因；null = 成功（空列表就画「还没有任务」）。 */
  error: string | null
}

/** 侧栏段（底部常驻）。计数为 0 时不画数字，列表区画空态。 */
export function TasksSectionView({ rows, error }: TasksSectionViewProps): ReactElement {
  return (
    <section className="taskArea" id="taskarea">
      <div className="taskHead">
        <span className="taskTitle">任务</span>
        <span className="taskCount" id="task-head-count">{taskCountText(rows.length)}</span>
      </div>
      <div id="tasklist">
        {rows.length === 0 ? (
          <div className="taskEmpty">{emptyText(error)}</div>
        ) : (
          rows.map((row) => (
            <div className="taskrow" data-state={row.state} key={row.info.taskId}>
              <span className="tcmd">{row.command}</span>
              <span className="tmeta">{row.meta}</span>
            </div>
          ))
        )}
      </div>
    </section>
  )
}

export interface TaskMenuViewProps {
  open: boolean
  rows: readonly TaskRowView[]
  error: string | null
  /** 展开着输出尾巴的那条任务（旧页点行切换 `pre.taskout`）。 */
  expandedId: string | null
  /** 点行：展开/收起输出。 */
  onToggleRow: (taskId: string) => void
  /** 点「停止」：停那条任务（跑着的行才有这颗钮）。 */
  onStop: (taskId: string) => void
  /** 菜单的定位（旧页挂在 `#tasks` 钮下方；无锚点时交给缺省样式）。 */
  style?: CSSProperties
  menuRef?: RefObject<HTMLDivElement | null>
}

/** 菜单（点 `#tasks` 才出现；没任务/失败时也要能打开看到原因）。 */
export function TaskMenuView({ open, rows, error, expandedId, onToggleRow, onStop, style, menuRef }: TaskMenuViewProps): ReactElement {
  return (
    <div className="taskmenu" id="taskmenu" role="menu" hidden={!open} style={style} ref={menuRef}>
      {rows.length === 0 ? (
        // 旧页这里什么都不画（0 个任务时菜单是空的）；只有**取不到**时才写一行原因——
        // 「点开什么都不显示」比「取不到任务：…」更误导。
        error === null ? null : <div className="taskEmpty">{emptyText(error)}</div>
      ) : (
        rows.map((row) => {
          const expanded = row.info.taskId === expandedId
          return (
            <Fragment key={row.info.taskId}>
              <div className="taskrow" data-state={row.state} role="menuitem" onClick={() => onToggleRow(row.info.taskId)}>
                <span className="tcmd">{row.command}</span>
                <span className="tmeta">{row.meta}</span>
                {row.info.status === 'running' ? (
                  <button
                    className="btn"
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onStop(row.info.taskId)
                    }}
                  >
                    停止
                  </button>
                ) : null}
              </div>
              {expanded ? <pre className="taskout">{outputText(row.info)}</pre> : null}
            </Fragment>
          )
        })
      )}
    </div>
  )
}

/** `#tasks` 触发钮（旧页在会话头；隐藏规则：0 个任务就不出现）。 */
export interface TasksButtonViewProps {
  count: number
  open: boolean
  onClick: () => void
  buttonRef?: RefObject<HTMLButtonElement | null>
}

export function TasksButtonView({ count, open, onClick, buttonRef }: TasksButtonViewProps): ReactElement {
  return (
    <button
      className="branchchip"
      id="tasks"
      type="button"
      ref={buttonRef}
      hidden={count === 0}
      aria-haspopup="menu"
      aria-expanded={open}
      title={taskButtonTitle(count)}
      onClick={onClick}
    >
      {taskButtonText(count)}
    </button>
  )
}
