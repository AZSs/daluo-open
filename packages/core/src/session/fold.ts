/**
 * 会话真相投影 fold v1（spec: spec/fold.md）。
 * 三原则①的重放侧：确定性纯函数，同输入任意次 fold 深比较相等。
 */
import type { SessionEvent, ContentPart, Todo, Goal } from './event/schema.ts'
import { isToolCallPart } from './event/schema.ts'

/** 投影出的用户消息（message/user 的投影形态）。 */
export interface FoldedUserMessage {
  role: 'user'
  content: string
}

/** 投影出的 assistant 消息（message/assistant 的投影形态，content 不含 result）。 */
export interface FoldedAssistantMessage {
  role: 'assistant'
  content: ContentPart[]
}

export type SessionMessage = FoldedUserMessage | FoldedAssistantMessage

/** 工具调用事实：从 assistant 消息的 tool-call 块扫描建 entry，被 tool/result 补 output。 */
export interface ToolCallState {
  toolCallId: string
  toolName: string
  input: unknown
  output?: unknown
}

/** 团队协作态（spec/agent-team.md）：roster + 消息 + 任务板——全部从 `team/*` 事件重放。 */
export interface FoldedTeam {
  /** 花名册（扁平，名字唯一；含 provisioning/failed 占位）。 */
  members: { name: string; context: 'fresh' | 'fork'; phase: 'provisioning' | 'active' | 'failed' }[]
  /** 收件箱已读游标（成员名 → 已消费前缀长度）。 */
  inboxCursors: Map<string, number>
  /** 消息流水（按 appends 序，可回放重建协作过程）。 */
  messages: { id: string; senderName: string; targetName: string; content: string }[]
  /** 共享任务板（按 id 去重，revision 单调）。 */
  tasks: { id: string; subject: string; status: 'pending' | 'in_progress' | 'completed' | 'deleted'; ownerName?: string; blockedBy: string[]; revision: number }[]
}

export interface FoldedSession {
  sessionId?: string
  messages: SessionMessage[]
  toolCalls: Map<string, ToolCallState>
  /** agent 进度清单（todo/update 最新整表；compaction 不触碰——见 foldEvent 的 todo/update case）。 */
  todos: Todo[]
  /** 计划模式（plan/mode 最新值；compaction 不触碰）。 */
  planMode: boolean
  /** 会话目标（goal/set 最新 upsert；compaction 不触碰）。 */
  goal?: Goal
  /** 团队协作态（team/* 重放；compaction 不触碰）。 */
  team: FoldedTeam
}

export function emptySession(): FoldedSession {
  return {
    messages: [],
    toolCalls: new Map(),
    todos: [],
    planMode: false,
    team: { members: [], messages: [], tasks: [], inboxCursors: new Map() },
  }
}

/** 从 assistant 消息 content 的 tool-call 块建 toolCalls entry。 */
function scanToolCalls(state: FoldedSession, content: ContentPart[]): void {
  for (const part of content) {
    if (isToolCallPart(part)) {
      state.toolCalls.set(part.toolCallId, {
        toolCallId: part.toolCallId,
        toolName: part.toolName,
        input: part.input,
      })
    }
  }
}

/**
 * 把单个事件折叠进投影（原地变异 state）。未知 type / result 先于 call → throw。
 * 注意：调用方必须从 `emptySession()`（或上次 fold 结果）起步，勿对同一 state 折叠两次。
 */
export function foldEvent(state: FoldedSession, event: SessionEvent): FoldedSession {
  switch (event.type) {
    case 'session/created':
      state.sessionId = event.sessionId
      return state
    case 'message/user':
      state.messages.push({ role: 'user', content: event.content })
      return state
    case 'message/assistant':
      state.messages.push({ role: 'assistant', content: event.content })
      scanToolCalls(state, event.content)
      return state
    case 'tool/result': {
      const target = state.toolCalls.get(event.toolCallId)
      if (!target) {
        throw new Error(`fold: tool/result 找不到对应 tool-call '${event.toolCallId}'`)
      }
      target.output = event.output
      return state
    }
    case 'assistant/delta':
      // 增量事件是渲染过程态，不改变投影事实（spec fold.md 决策 5）。
      return state
    case 'compaction/summary': {
      // 折叠旧历史（spec/compaction.md）：messages = [摘要] + 保留最近 keepMessages 条；清被遮蔽 tool result。
      // 摘要消息是 fold 投影产物（非事件）——真相是 compaction/summary 事件，重放时重新生成。
      const summaryMessage: SessionMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: `[前文摘要] ${event.summary}` }],
      }
      const kept = event.keepMessages === 0 ? [] : state.messages.slice(-event.keepMessages)
      state.messages = [summaryMessage, ...kept]
      for (const id of event.shadowedToolCallIds) state.toolCalls.delete(id)
      return state
    }
    case 'subagent/start':
    case 'subagent/report':
      // 子代理生命周期记录（spec/a3-subagent.md）：不进主会话 messages 投影——
      // 子代理中间态非主消息，结果经 report 文本由主代理消费。日志可审计可重放。
      return state
    case 'todo/update':
      // 进度清单（spec/todo.md）：整表覆盖（全量替换语义，幂等）。
      // 关键：compaction 会 toolCalls.delete + messages 替换，但 todos 是 fold 自有字段、不被触碰——
      // 故「从 tool-call input 反推 todo」在压缩后会丢，只有这里的显式投影字段跨压缩存活。
      state.todos = event.todos
      return state
    case 'plan/mode':
      // 计划模式开关（spec/plan-mode.md）：跨回合状态，fold 自有字段、不被 compaction 触碰。
      state.planMode = event.active
      return state
    case 'goal/set':
      // 会话目标（spec/goal.md）：upsert 覆盖（唯一目标），fold 自有字段、不被 compaction 触碰。
      state.goal = { goalId: event.goalId, objective: event.objective, status: event.status, ...(event.criteria ? { criteria: event.criteria } : {}) }
      return state
    case 'workflow/start':
    case 'workflow/end':
      // workflow 编排（spec/workflow.md）：只记日志可审计、不投影主 messages（对齐 subagent）。
      // DAG 定义 + node 结果可回放重建执行轨迹；结果经 tool/result 返回 LLM，fold 不需投影。
      return state
    case 'team/member': {
      // 对等团队成员（spec/agent-team.md）：名字唯一（扁平花名册），后写覆盖同名的 phase 演进。
      const members = state.team.members.filter((m) => m.name !== event.member.name)
      members.push(event.member)
      state.team = { ...state.team, members }
      return state
    }
    case 'team/message':
      // 对等消息（spec/agent-team.md）：按序累积（可回放重建协作过程）。投递语义在团队服务层。
      state.team = { ...state.team, messages: [...state.team.messages, event.message] }
      return state
    case 'team/inbox-read': {
      // 已读游标（spec 决策 10）：单调推进（取 max，防乱序事件让游标回退 → 重复消费）。
      const prev = state.team.inboxCursors.get(event.member) ?? 0
      if (event.cursor > prev) {
        const cursors = new Map(state.team.inboxCursors)
        cursors.set(event.member, event.cursor)
        state.team = { ...state.team, inboxCursors: cursors }
      }
      return state
    }
    case 'team/task': {
      // 共享任务板（spec/agent-team.md）：**全量快照**覆盖同 id（revision 单调由服务层保证）。
      const tasks = state.team.tasks.filter((t) => t.id !== event.task.id)
      tasks.push(event.task)
      state.team = { ...state.team, tasks }
      return state
    }
    default: {
      // 穷尽检查：契约加新事件但 fold 未跟进时，tsc 在此红（typecheck 零容忍闸门提前拦）。
      const _exhaustive: never = event
      // 运行时兜底：对类型断言/脏输入仍 fail loud。
      throw new Error(
        `fold: 无法识别的未知事件 type '${(_exhaustive as { type?: unknown }).type}'（契约演进越界）`,
      )
    }
  }
}

/** 从事件日志重放得到当前会话状态（全量 reduce）。 */
export function foldSession(events: readonly SessionEvent[]): FoldedSession {
  return events.reduce(foldEvent, emptySession())
}
