import { useState } from 'react'

import type { ThreadTodoData } from '../api.ts'

/**
 * 执行计划的两种呈现（`spec/web-ui.md` 决策 91）：
 *
 * - `PlanCard`：会话流顶部那张卡 —— **历史**（回看、分叉、重答时它是那段流的一部分）。
 * - `PlanBar`：输入卡上方的常驻条 —— **实时进度**（与「运行中 · Ns」「排队消息」同屏）。
 *
 * 两处共用同一份 `view.todos`（`todo_write` 的 fold 投影），不另立状态：
 * 条上的进度永远等于卡上的进度，刷新/轮询后自动一致。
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

/** 流内卡：空清单不渲染（会话没有计划时这里什么都不出）。 */
export function PlanCard({ todos }: { readonly todos: readonly ThreadTodoData[] }) {
  if (todos.length === 0) return null
  return (
    <div className="plan" data-dsh-part="plan-card">
      <div className="plan-head">
        <span className="g">◆</span>
        <span>执行计划</span>
        <span className="badge chip">{已完成数(todos)} / {todos.length}</span>
      </div>
      <PlanList todos={todos} />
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
