/**
 * 轨迹投影（spec/trajectory.md）：把事件日志派生成**呈现导向**的结构（turn → step → cell）。
 *
 * **三条纪律**（spec 决策 1–3）：
 * 1. **纯函数**：输入只有事件数组——不读时钟、不读磁盘、不写任何东西（同 `foldSession` 的确定性要求）。
 * 2. **不是第二真相**：派生结果不进日志、不参与模型上下文；**每格只引用 seq（+ 标识指针）**，
 *    不复制事件正文——复制就有两份可漂移的真相；调用方拿 seq 与 `/page` 对账。
 * 3. **不漏格**：未分类的事件类型兜成 `kind: 'event'`（新事件类型不会让轨迹静默丢内容）。
 *
 * **为什么与 `fold` 分开**：fold 服务模型上下文与完成门（谁在跑/谁被阻塞）；轨迹服务呈现
 * （这一轮长什么样）。塞一起会让完成门依赖呈现细节。
 */
import type { SessionEvent } from './event/schema.ts'

/** 呈现的最小单位。**只带指针**（seq 与标识），不带事件正文。 */
export type TrajectoryCellKind =
  | 'user' | 'assistant-text' | 'tool-call' | 'compaction' | 'ask' | 'inbox' | 'feedback'
  | 'goal' | 'todo' | 'subagent' | 'workflow' | 'team'
  /** 未分类事件的兜底（保证不漏格；见文件头第 3 条纪律）。 */
  | 'event'

export interface TrajectoryCell {
  kind: TrajectoryCellKind
  fromSeq: number
  toSeq: number
  /** 关联标识（toolCallId / 审批 id / 待发项 id / 反馈 id）——**指针**，用于把格与事件对上，不是正文。 */
  ref?: string
}

/** 一步：一次 assistant 产物 + 它触发的工具往返（工具调用格会延展到它的结果）。 */
export interface TrajectoryStep {
  fromSeq: number
  toSeq: number
  cells: TrajectoryCell[]
}

/** 一回合：从一个**真实 user 消息**起（`[system 纠正]` 那种 harness 注入不开新回合）。 */
export interface TrajectoryTurn {
  fromSeq: number
  toSeq: number
  /** 不属于「assistant 产物/工具往返」的格（user 消息 + 元数据事件），按 seq 序。 */
  cells: TrajectoryCell[]
  /** assistant 产物及其工具往返（按发生序）。 */
  steps: TrajectoryStep[]
}

export interface Trajectory {
  /** 第一个真实 user 消息**之前**的事件（如 `goal/set`）——单列一节，不为它们造空回合。 */
  preamble: TrajectoryCell[]
  turns: TrajectoryTurn[]
}

/**
 * harness 注入的纠正消息前缀（`completion-guard` 追加的那类）——**它不算用户开新回合**。
 *
 * **单一来源**（2026-09-16 收口）：此前 `text-loop.ts` 与本文各写一份同值常量（都是模块私有），
 * 而网页侧（`packages/server/src/ui.ts`）又要按它把「系统注入」与人说的话分开——
 * 三处各写一遍，改一处漏两处就是静默错渲染。现在本文导出、`text-loop.ts` 引用，
 * 网页那一份由 `ui.test.ts` 判据 24 断言与它同源（页面是独立字符串，import 不了 core）。
 */
export const CORRECTION_PREFIX = '[system 纠正]'

/** 元数据事件 → 格种类。表里没有的走兜底 `'event'`（不漏格）。 */
const META_KINDS: Record<string, TrajectoryCellKind> = {
  'compaction/summary': 'compaction',
  'ask/requested': 'ask',
  'ask/answered': 'ask',
  'inbox/queued': 'inbox',
  'inbox/edited': 'inbox',
  'inbox/removed': 'inbox',
  'inbox/requeued': 'inbox',
  'feedback/recorded': 'feedback',
  'feedback/retracted': 'feedback',
  'goal/set': 'goal',
  'goal/cleared': 'goal',
  'todo/update': 'todo',
  'subagent/start': 'subagent',
  'subagent/report': 'subagent',
  'workflow/start': 'workflow',
  'workflow/end': 'workflow',
}

/** 明确**不进轨迹**的事件（不是漏：它们要么是身份元数据，要么是产物的一部分）。 */
const SKIP_TYPES = new Set([
  'session/created', 'session/renamed', 'session/archived', // 身份/元数据（不属于任何回合的呈现）
  'assistant/delta', // 流式片段：产物本身由 message/assistant 的格代表，信息不丢
  'command/run', 'command/done', // 宿主动作（spec/commands.md：log-only，不进对话投影）
])

/** 取事件的「标识指针」（有则带上，用于把格与事件对上）。 */
function refOf(event: SessionEvent): string | undefined {
  const e = event as unknown as Record<string, unknown>
  for (const key of ['toolCallId', 'id', 'messageId', 'goalId']) {
    const value = e[key]
    if (typeof value === 'string') return value
  }
  return undefined
}

/**
 * 把事件数组派生成轨迹（**纯函数**：同一输入任意次调用深比较相等，且不改动输入）。
 * 调用方负责只喂一个会话的事件（跨会话的事件不在本函数职责内）。
 */
export function buildTrajectory(events: readonly SessionEvent[]): Trajectory {
  const preamble: TrajectoryCell[] = []
  const turns: TrajectoryTurn[] = []
  let turn: TrajectoryTurn | undefined
  let step: TrajectoryStep | undefined
  /** toolCallId → 它的工具调用格（把结果延展回同一格）。 */
  const callCells = new Map<string, TrajectoryCell>()

  const cellOf = (event: SessionEvent, kind: TrajectoryCellKind, ref?: string): TrajectoryCell => ({
    kind, fromSeq: event.seq, toSeq: event.seq, ...(ref !== undefined ? { ref } : {}),
  })

  /** 进**当前步**：只给「assistant 产物」与「工具往返」用（见文件头的分组口径）。 */
  const addToStep = (cell: TrajectoryCell): void => {
    if (step === undefined) return addToTurn(cell)
    step.cells.push(cell)
    step.toSeq = cell.toSeq
    if (turn !== undefined) turn.toSeq = Math.max(turn.toSeq, cell.toSeq)
  }

  /** 进**回合**（user 消息与元数据事件）：步开着也不进步——它们不属于那一份产物。 */
  const addToTurn = (cell: TrajectoryCell): void => {
    if (turn === undefined) {
      preamble.push(cell)
      return
    }
    turn.cells.push(cell)
    turn.toSeq = Math.max(turn.toSeq, cell.toSeq)
  }

  for (const event of events) {
    if (SKIP_TYPES.has(event.type)) continue
    // team 事件带 teamId 路由，但轨迹只关心「这一轮发生了什么」——归到 team 格即可（不按队伍过滤：
    // 过滤是 fold 的职责，轨迹是呈现，漏掉别的队伍的事件反而会让人看不见发生过什么）。
    if (event.type.startsWith('team/')) {
      addToTurn(cellOf(event, 'team', refOf(event)))
      continue
    }
    const meta = META_KINDS[event.type]
    if (meta !== undefined) {
      addToTurn(cellOf(event, meta, refOf(event)))
      continue
    }
    if (event.type === 'message/user') {
      const isCorrection = event.content.startsWith(CORRECTION_PREFIX)
      if (!isCorrection) {
        // 真实 user 消息：**开新回合**（并把当前 step 关掉——新回合不再属于上一步）
        turn = { fromSeq: event.seq, toSeq: event.seq, cells: [], steps: [] }
        turns.push(turn)
        step = undefined
      }
      addToTurn(cellOf(event, 'user'))
      continue
    }
    if (event.type === 'message/assistant') {
      // 一次 assistant 产物 = 一步；文本块与工具调用块各自成格（工具调用格等它的结果来延展）
      if (turn === undefined) turn = { fromSeq: event.seq, toSeq: event.seq, cells: [], steps: [] }
      if (turn !== undefined && turns[turns.length - 1] !== turn) turns.push(turn)
      step = { fromSeq: event.seq, toSeq: event.seq, cells: [] }
      turn.steps.push(step)
      turn.toSeq = event.seq
      for (const part of event.content) {
        if (part.type === 'text') {
          step.cells.push(cellOf(event, 'assistant-text'))
        } else if (part.type === 'tool-call') {
          const cell = cellOf(event, 'tool-call', part.toolCallId)
          step.cells.push(cell)
          callCells.set(part.toolCallId, cell)
        }
        // 思维链分片**不占格**（spec/llm-transport.md 演进3）：它是那一轮的推理，不是独立步骤
      }
      continue
    }
    if (event.type === 'tool/result') {
      const cell = callCells.get(event.toolCallId)
      if (cell !== undefined) cell.toSeq = event.seq // 延展到结果：「含成败」而**不复制**结果正文
      else addToStep(cellOf(event, 'tool-call', event.toolCallId)) // 无对应调用（不该发生）：仍然留格，不漏
      if (step !== undefined) step.toSeq = event.seq
      else if (turn !== undefined) turn.toSeq = event.seq
      continue
    }
    addToTurn(cellOf(event, 'event', refOf(event)))
  }
  return { preamble, turns }
}
