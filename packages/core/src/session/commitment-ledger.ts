/**
 * 未兑现承诺账本（spec/agent-runner.md 演进「承诺账本」，G4-38 / H#5、H§2.3#1、H§4#9）。
 *
 * **缺陷对象**：agent 在对话里许下的承诺、留下的待办（`todo` 清单）、未验证的假设——**没有任何检测器**盯着它们。
 * `goal`/`todo` 只是「记下来」，没有「久了没兑现就告警」；而这正是长任务最常见的失信形态：
 * 说过要补测试、要更新文档、要回头验证某个假设，然后**再也没有回头**。
 *
 * **参考实现**：spica `src/workflow/foreshadow-machine.ts:40`（`advanceForeshadow`：
 * `plant`/`resolve`/`checkBroken` 三动作，**纯函数**返回 `{state, ops}`；超阈值（它默认 50 章）未回收
 * 标 `broken` 并**产出 op**，副作用交编排层）。把「伏笔」抽象掉就是**「任何被承诺但未完成的事」**。
 *
 * **本仓的取舍**：①账本**从事件日志推导**（`commitmentsFromEvents` 读 `todo/update`）——不另立真相，
 * 与三原则①一致；②「轮」用**事件的 seq**（本仓天然的游标，不引第二个时钟）；③状态机**自己不做副作用**：
 * 产出 `ops`，由调用方（`request-step`）决定怎么用——本仓把它落成 model-visible 的提醒
 * （`context/injected` 块），**不新开事件类型**（新开一个只在日志里躺着的事件，正是本条要防的
 * 「只写日志、没人看见」）。
 */
import type { SessionEvent } from './event/schema.ts'

/** 断线阈值默认值（**轮**）：超过这么多轮还没兑现 ⇒ 标断线并告警。 */
export const DEFAULT_BROKEN_TURNS = 30

export type CommitmentStatus = 'pending' | 'resolved' | 'broken'

export interface Commitment {
  id: string
  desc: string
  status: CommitmentStatus
  /** 埋设轮次（= 承诺出现时的事件 seq）。 */
  plantedTurn: number
  /** 回收轮次（resolve 时记）。 */
  resolvedTurn?: number
}

/** 状态机状态（对齐 spica 的 `{currentChapter, hooks}`：本仓的「章」= 事件 seq）。 */
export interface CommitmentState {
  currentTurn: number
  commitments: readonly Commitment[]
}

/** 状态机动作（纯决策输入）。 */
export type CommitmentAction =
  | { type: 'plant'; id: string; desc: string }
  | { type: 'resolve'; id: string }
  | { type: 'checkBroken'; threshold: number }

/** 待编排层执行的副作用（状态机自己不落盘、不提醒）。 */
export type CommitmentOp = { kind: 'warn-broken'; id: string; plantedTurn: number }

/**
 * 推进承诺状态机（**纯函数**：返回 `{state, ops}`，不碰 IO）。
 *
 * 幂等三条：①`plant` 同 id **不覆盖**（原话与原轮次才是「承诺」的证据）；
 * ②`resolve` 不存在的 id **无副作用**（连状态对象都不新建）；③`checkBroken` 对已 broken 的不重复告警。
 */
export function advanceCommitments(
  state: CommitmentState,
  action: CommitmentAction,
): { state: CommitmentState; ops: CommitmentOp[] } {
  switch (action.type) {
    case 'plant': {
      if (state.commitments.some((c) => c.id === action.id)) return { state, ops: [] }
      return {
        state: {
          ...state,
          commitments: [...state.commitments, { id: action.id, desc: action.desc, status: 'pending', plantedTurn: state.currentTurn }],
        },
        ops: [],
      }
    }
    case 'resolve': {
      const 目标 = state.commitments.find((c) => c.id === action.id)
      if (目标 === undefined || 目标.status !== 'pending') return { state, ops: [] }
      return {
        state: {
          ...state,
          commitments: state.commitments.map((c) => (c.id === action.id ? { ...c, status: 'resolved' as const, resolvedTurn: state.currentTurn } : c)),
        },
        ops: [],
      }
    }
    case 'checkBroken': {
      const ops: CommitmentOp[] = []
      const commitments = state.commitments.map((c) => {
        if (c.status !== 'pending') return c // 已回收的不查；已 broken 的不重复告警（幂等）
        if (state.currentTurn - c.plantedTurn > action.threshold) {
          ops.push({ kind: 'warn-broken', id: c.id, plantedTurn: c.plantedTurn })
          return { ...c, status: 'broken' as const }
        }
        return c
      })
      return { state: { ...state, commitments }, ops }
    }
  }
}

/**
 * 从**事件日志**推导账本（不另立真相）：`todo/update` 的整表快照里，
 * 未完成项（`pending`/`in_progress`）⇒ `plant`；曾经在册、这次不在或已完成 ⇒ `resolve`。
 *
 * 为什么用 todo 当承诺来源：它本来就是「我打算做的事」的账（模型自己写的），而 commit 语义
 * （「说了要做」）在模型视角就是 todo 条目。后续可再接别的来源（goal 判据、显式承诺），
 * 状态机不用改——它只吃 `plant`/`resolve`。
 */
export function commitmentsFromEvents(events: readonly SessionEvent[]): CommitmentState {
  let state: CommitmentState = { currentTurn: 0, commitments: [] }
  for (const event of events) {
    state = { ...state, currentTurn: event.seq }
    if (event.type !== 'todo/update') continue
    const 未完成 = new Set(event.todos.filter((t) => t.status !== 'completed').map((t) => t.id))
    // 先 plan（新增的未完成项），再 resolve（这轮不在册或已完成的）
    for (const t of event.todos) {
      if (t.status === 'completed') continue
      state = advanceCommitments(state, { type: 'plant', id: t.id, desc: t.content }).state
    }
    for (const c of state.commitments) {
      if (c.status !== 'pending') continue
      if (!未完成.has(c.id)) state = advanceCommitments(state, { type: 'resolve', id: c.id }).state
    }
  }
  return state
}

/** 断线告警的人话（直接进提醒块；带 id 与埋设轮次，便于模型回看那一轮发生了什么）。 */
export function describeBroken(op: CommitmentOp): string {
  return `承诺 \`${op.id}\` 自第 ${op.plantedTurn} 轮起一直未兑现（列表里还挂着）：要么现在做掉并标完成，要么明确说清不做了——**不要让它一直挂着**。`
}
