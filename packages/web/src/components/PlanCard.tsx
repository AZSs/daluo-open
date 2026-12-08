import { useState } from 'react'

import { Icon } from '../icons.tsx'
import type { ThreadTodoData } from '../api.ts'

/**
 * 执行计划的呈现（`spec/web-ui.md` 决策 91，模块 23 帧 06/07 修订）：
 *
 * - `PlanMoved`：会话流里的一行**占位** —— 计划卡不再留在流里（它是跨回合的当前状态，
 *   留在流里会被后续内容顶走、看不到还剩几步）。占位行写明「N / M，已钉在输入卡上方」，
 *   回看时仍知道当时进度。
 * - `PlanBar`：输入卡上方的常驻条 —— 实时进度（与「待确认」「排队消息」同屏）。
 *
 * 两处共用同一份 `view.todos`（`todo_write` 的 fold 投影），不另立状态。
 */

/** 状态 → 行的 class（完成划线、当前步高亮）。 */
const 行状态 = (status: ThreadTodoData['status']): string | undefined =>
  status === 'completed' ? 'done' : status === 'in_progress' ? 'doing' : undefined

export function 已完成数(todos: readonly ThreadTodoData[]): number {
  return todos.filter((todo) => todo.status === 'completed').length
}

/**
 * 当前步骤：优先 `in_progress`；没有就顺延到第一条 `pending`；全完成 ⇒ `undefined`。
 *
 * 条上只放**一条**文案是刻意的：常驻条要能一眼看出「现在到哪一步」，
 * 全表在点开展开里（否则输入卡上方会常驻一大块，把对话挤没）。
 */
export function 当前步骤(todos: readonly ThreadTodoData[]): ThreadTodoData | undefined {
  return todos.find((todo) => todo.status === 'in_progress') ?? todos.find((todo) => todo.status === 'pending')
}

/** 清单本体（卡与条共用）。 */
export function PlanList({ todos }: { readonly todos: readonly ThreadTodoData[] }) {
  return (
    <ul className="plan-list">
      {todos.map((todo) => (
        <li key={todo.id} className={行状态(todo.status)}>
          <span className={todo.status === 'in_progress' ? 'tick g g-accent' : 'tick g'}>
            {todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '◌' : ''}
          </span>
          {todo.content}
        </li>
      ))}
    </ul>
  )
}

/**
 * 会话流里的**一行占位**（模块 23 帧 06）：计划卡搬去输入卡上方后，
 * 原位置只说明「这里有个计划、当时走到 N / M」，不再画一张能展开的卡。
 * 空清单不渲染（会话没有计划时这里什么都不出）。
 */
export function PlanMoved({ todos }: { readonly todos: readonly ThreadTodoData[] }) {
  if (todos.length === 0) return null
  return (
    <div className="flow-note plan-moved" data-dsh-part="plan-moved">
      <Icon name="plan" className="sm" />
      执行计划 {已完成数(todos)} / {todos.length}，已钉在输入卡上方
    </div>
  )
}

/**
 * 输入卡上方的常驻计划条（决策 91）：收起 = 一行「当前步骤 + N/M」，点开看全表。
 *
 * 为什么要有它：计划卡只在流开头，活跃会话的消息一多就滚出视野——用户看不到「跑到第几步」，
 * 也就没法在输入框边上针对某一步补话、打断、改方向（2026-12-04 用户实测反馈）。
 * 收起是缺省：这一条的职责是**不占地方地给出方向感**，要细节再展开。
 */
export function PlanBar({ todos }: { readonly todos: readonly ThreadTodoData[] }) {
  const [expanded, setExpanded] = useState(false)
  if (todos.length === 0) return null
  const done = 已完成数(todos)
  const current = 当前步骤(todos)
  return (
    <div className="plan-bar" data-dsh-part="plan-bar">
      <button
        className="plan-bar-head"
        type="button"
        aria-expanded={expanded}
        title={expanded ? '收起计划明细' : '展开计划明细'}
        onClick={() => { setExpanded((value) => !value) }}
      >
        <span className="g">◆</span>
        <span className="pb-title">执行计划</span>
        <span className="pb-step">{current === undefined ? '全部完成' : current.content}</span>
        <span className="pb-badge chip">{done} / {todos.length}</span>
        <span className="pb-chev" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
      </button>
      {expanded ? <PlanList todos={todos} /> : null}
    </div>
  )
}
