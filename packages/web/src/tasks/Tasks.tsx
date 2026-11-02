/**
 * 任务区的两个**接线组件**（唯一允许 hooks/fetch 的地方）：
 * - `TasksSection`：侧栏底部那段（自拉 `/tasks`；没在跑的时候不轮询）；
 * - `TaskMenu`：会话头那颗 `#tasks` 钮 + 它的菜单（钮和菜单同一个 feed，打开菜单时轮询）。
 *
 * 为什么把钮和菜单放在一个组件里：`.taskmenu` 是 `position:fixed`，DOM 挂在钮旁边即可，落点由
 * 钮的矩形算（与旧页 `openTaskMenu` 一致）——这样接线方只需在会话头放一个 `<TaskMenu />`。
 */

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactElement } from 'react'

import { taskMenuStyleFor } from './position.ts'
import { TaskMenuView, TasksButtonView, TasksSectionView } from './TasksView.tsx'
import { useTasks } from './useTasks.ts'

/** 侧栏底部任务段（spec/web-ui.md 决策 63：行比菜单收一档——只有命令 + 状态·用时）。 */
export function TasksSection({ watching = false }: { watching?: boolean }): ReactElement {
  const { rows, error } = useTasks({ watching })
  return <TasksSectionView rows={rows} error={error} />
}

/** 会话头那颗钮 + 菜单（0 个任务时钮不出现，菜单打开时轮询）。 */
export function TaskMenu({ watching = false }: { watching?: boolean }): ReactElement {
  const [open, setOpen] = useState(false)
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const { rows, error, stop } = useTasks({ watching: open || watching })

  // 打开时才量钮（菜单是 fixed：落点必须在打开那一刻按钮的矩形算）
  useEffect(() => {
    if (!open) return
    const button = buttonRef.current
    setStyle(button === null ? undefined : taskMenuStyleFor(button))
  }, [open])

  return (
    <>
      <TasksButtonView
        count={rows.length}
        open={open}
        buttonRef={buttonRef}
        onClick={() => {
          setOpen((value) => !value)
        }}
      />
      <TaskMenuView
        open={open}
        rows={rows}
        error={error}
        expandedId={expandedId}
        style={style}
        onToggleRow={(taskId) => {
          setExpandedId((current) => (current === taskId ? null : taskId))
        }}
        onStop={(taskId) => {
          stop(taskId)
        }}
      />
    </>
  )
}
