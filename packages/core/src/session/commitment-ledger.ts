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

export type CommitmentStatus = 'pending' | 'resolved' | 'broken' | 'abandoned'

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
  /** 未完成项**被删掉**（整表替换时消失）——**不是兑现**（自审：旧规则把「换了一批 todo」当兑现）。 */
  | { type: 'abandon'; id: string }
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
      // **同一 id 只有「还挂着」时才算重复**（自审修正）：已 resolved/broken 的 id 再次挂起 ⇒ 重新入账。
      // 旧规则「见过这个 id 就永不入账」会让「同一件事重开」静默漏报——而漏报正是本条要防的。
      const 同Id在挂 = state.commitments.some((c) => c.id === action.id && (c.status === 'pending' || c.status === 'abandoned'))
      if (同Id在挂) return { state, ops: [] }
      return {
        state: {
          ...state,
          commitments: [...state.commitments, { id: action.id, desc: action.desc, status: 'pending', plantedTurn: state.currentTurn }],
        },
        ops: [],
      }
    }
    case 'resolve': {
      // 只结算**最新那条还挂着的**（先 resolve 再重开的情形下，旧条目不该被二次结算）
      const idx = state.commitments.map((c, i) => ({ c, i })).filter(({ c }) => c.id === action.id && c.status === 'pending').at(-1)?.i
      if (idx === undefined) return { state, ops: [] }
      const commitments = state.commitments.map((c, i) => (i === idx ? { ...c, status: 'resolved' as const, resolvedTurn: state.currentTurn } : c))
      return { state: { ...state, commitments }, ops: [] }
    }
    case 'abandon': {
      // 「不在册」= 放弃（不是兑现）：仍算未兑现 ⇒ 照样进 checkBroken 的候选
      const idx = state.commitments.map((c, i) => ({ c, i })).filter(({ c }) => c.id === action.id && c.status === 'pending').at(-1)?.i
      if (idx === undefined) return { state, ops: [] }
      const commitments = state.commitments.map((c, i) => (i === idx ? { ...c, status: 'abandoned' as const } : c))
      return { state: { ...state, commitments }, ops: [] }
    }
    case 'checkBroken': {
      const ops: CommitmentOp[] = []
      const commitments = state.commitments.map((c) => {
        // 已 resolved 的不查；已 broken 的不重复告警（幂等）；**abandoned 要查**（放弃 ≠ 兑现）
        if (c.status === 'resolved' || c.status === 'broken') return c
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
  let 轮 = 0
  for (const event of events) {
    // **轮 = 用户消息条数**（自审修正）：原先用事件 seq 当轮，而真实会话一个用户轮能有上百个事件
    //（实测 2/6/5/111、2/90…）⇒ 阈值 30「轮」不到一个用户轮，同一 run 内就会误报「久未兑现」。
    if (event.type === 'message/user') {
      轮 += 1
      state = { ...state, currentTurn: 轮 }
      continue
    }
    if (event.type !== 'todo/update') continue
    state = { ...state, currentTurn: 轮 }
    const 在册 = new Map(event.todos.map((t) => [t.id, t]))
    // 先 plant（未完成项），再结算：**只有 completed 才算兑现**；被删掉的 ⇒ abandon（不是兑现）
    for (const t of event.todos) {
      if (t.status === 'completed') continue
      state = advanceCommitments(state, { type: 'plant', id: t.id, desc: t.content }).state
    }
    for (const c of state.commitments) {
      if (c.status !== 'pending') continue
      const 现 = 在册.get(c.id)
      if (现 === undefined) state = advanceCommitments(state, { type: 'abandon', id: c.id }).state
      else if (现.status === 'completed') state = advanceCommitments(state, { type: 'resolve', id: c.id }).state
    }
  }
  return state
}

/** 断线告警的人话（直接进提醒块；带 id 与埋设轮次，便于模型回看那一轮发生了什么）。 */
export function describeBroken(op: CommitmentOp): string {
  return `承诺 \`${op.id}\` 自第 ${op.plantedTurn} 轮起一直未兑现（列表里还挂着）：要么现在做掉并标完成，要么明确说清不做了——**不要让它一直挂着**。`
}
