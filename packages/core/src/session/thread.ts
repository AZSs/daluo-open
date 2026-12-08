/**
 * 会话 thread 投影（模块 5：Web 会话页要「真数据」）——spec/web-ui.md 模块 5。
 *
 * 与 `foldSession` 的分工：fold 给的是**模型侧**的当前态（消息窗口、待确认、队列…），
 * 这里给的是**呈现侧**的回合视图（谁说了什么、哪次工具调用还没结果）。
 * 两者都从同一份事件重放、都是纯函数——**呈现不重算 fold，fold 不掺呈现**。
 *
 * 为什么不做流式增量：`assistant/delta` 在 fold 里被忽略（它是渲染侧消费的），
 * thread 视图也就不假装自己拼 delta——页面侧的「流式中」由它自己消费 delta 帧，落地后以本投影为准。
 */
import { 数据摘要简短 } from '../agent/tool-data-summary.ts'
import type { AskRequest } from './fold.ts'
import type { ContentPart, Goal, SessionEvent, Todo, UserImage } from './event/schema.ts'
import { isReasoningPart, isTextPart, isToolCallPart } from './event/schema.ts'
import { foldSession } from './fold.ts'

/** 一次工具调用在 thread 里的样子（`running` = 还没有 `tool/result`）。 */
export interface ThreadToolCall {
  readonly toolCallId: string
  readonly toolName: string
  readonly input: unknown
  readonly output?: unknown
  /** 结构化载荷（`X-01`，`spec/tool-result-data.md`）：给渲染层，不进 `to-llm`。 */
  readonly data?: unknown
  /** 由 `data` 算好的一行摘要（`数据摘要` 单点）；认不出形状时不给。 */
  readonly 摘要?: string
  readonly state: 'running' | 'done' | 'error'
}

/** 一个回合：用户的发言，或助手的一次产出（文本/思考/工具调用）。 */
export interface ThreadTurn {
  readonly seq: number
  readonly role: 'user' | 'assistant'
  readonly ts?: string
  /** 用户文本，或助手文本块拼接。 */
  readonly text: string
  /** 助手的思考块（折叠面板内容）；用户回合恒为空串。 */
  readonly reasoning: string
  readonly toolCalls: readonly ThreadToolCall[]
  /** `context` = 不是用户说的话，而是动态上下文注入（模���可见块），呈现时不做成用户气泡。 */
  readonly source?: 'context'
  /** 用户随这句话附的图（模块 17）：只记引用；页面据此画缩略图（`/file/raw` 读字节）。 */
  readonly images?: readonly UserImage[]
}

export interface ThreadInboxItem {
  readonly id: string
  readonly content: string
  readonly placement: 'queued' | 'steering'
}

/** 一页会话的呈现数据（整份日志的投影；分页由页面侧按回合切片，见 spec 的边界）。 */
export interface ThreadView {
  readonly turns: readonly ThreadTurn[]
  readonly goal?: Goal
  readonly planMode: boolean
  /** 会话内权限档（`policy/profile` 最新值）；undefined = 跟随启动环境的缺省档。 */
  readonly profile?: 'read-only' | 'workspace' | 'danger-full'
  readonly todos: readonly Todo[]
  readonly inbox: { readonly pending: readonly ThreadInboxItem[] }
  /**
   * 待应答的审批/提问（`ask/requested − ask/answered`，fold 的 `asks.pending`）。
   * 详情字段（permissionOptions / allowModify / input / riskLevel / origin / multiSelect / expiresAt）
   * 原样带出：**呈现层据此决定卡片形态**，不在投影里丢信息。
   */
  readonly asks: { readonly pending: readonly AskRequest[] }
  readonly sessionId?: string
  readonly title?: string
  readonly model?: string
  readonly total: number
  /**
   * **终止态**（`run/aborted`，`D-24` 选 A）：应用退出时服务端补的终止记录。
   * 只在它是日志**最后一条**时给出——之后又落了任何事件（消息/工具结果）说明这一轮继续了，
   * 那时它不再是"当前态"（仍留在日志里可审计）。
   */
  readonly aborted?: { readonly seq: number; readonly ts: string; readonly reason: 'app-exit' }
  /**
   * **最后一次上下文水位**（模块 23 帧 08；`context/report` 的读侧）。
   * 不从 fold 取：该事件是纯遥测、不进投影态（见 `fold.ts` 的同名 case），
   * 但呈现层需要它回答「这个会话离上下文上限还有多远」。缺省 = 这份日志没有报过水位。
   */
  readonly context?: {
    readonly seq: number
    readonly ts?: string
    readonly tokens: number
    readonly historyTokens?: number
    readonly window?: number
    readonly threshold?: number
  }
}

/** 可变的中间态（对外只读，内部装配需要就地补 tool/result）。 */
interface DraftTurn {
  seq: number
  role: 'user' | 'assistant'
  ts?: string
  text: string
  reasoning: string
  toolCalls: ThreadToolCall[]
  source?: 'context'
}

const 错误输出 = (output: unknown): boolean => {
  if (typeof output !== 'object' || output === null) return false
  const record = output as Record<string, unknown>
  return typeof record.error === 'string' || record.ok === false
}

/** 从事件日志投影出 thread（同输入恒等；不读盘、不碰运行态）。 */
export function buildThread(events: readonly SessionEvent[]): ThreadView {
  const turns: DraftTurn[] = []
  const calls = new Map<string, { turn: DraftTurn; index: number }>()
  const folded = foldSession(events)
  // 最后一次 `context/report`（纯遥测，不进 fold；呈现只需要「此刻」那一行）
  let context: ThreadView['context']

  for (const event of events) {
    if (event.type === 'message/user') {
      turns.push({
        seq: event.seq,
        role: 'user',
        ...(typeof event.ts === 'string' && event.ts !== '' ? { ts: event.ts } : {}),
        text: String((event as unknown as { content?: unknown }).content ?? ''),
        reasoning: '',
        toolCalls: [],
        ...(event.images === undefined || event.images.length === 0 ? {} : { images: event.images }),
      })
      continue
    }
    if (event.type === 'context/injected') {
      turns.push({
        seq: event.seq,
        role: 'user',
        text: String((event as unknown as { content?: unknown }).content ?? ''),
        reasoning: '',
        toolCalls: [],
        source: 'context',
      })
      continue
    }
    if (event.type === 'message/assistant') {
      const parts = ((event as unknown as { content?: ContentPart[] }).content ?? []) as ContentPart[]
      const turn: DraftTurn = {
        seq: event.seq,
        role: 'assistant',
        ...(typeof event.ts === 'string' && event.ts !== '' ? { ts: event.ts } : {}),
        text: parts.filter(isTextPart).map((part) => part.text).join(''),
        reasoning: parts.filter(isReasoningPart).map((part) => part.text).join(''),
        toolCalls: [],
      }
      for (const part of parts.filter(isToolCallPart)) {
        calls.set(part.toolCallId, { turn, index: turn.toolCalls.length })
        turn.toolCalls.push({ toolCallId: part.toolCallId, toolName: part.toolName, input: part.input, state: 'running' })
      }
      turns.push(turn)
      continue
    }
    if (event.type === 'context/report') {
      context = {
        seq: event.seq,
        ...(typeof event.ts === 'string' && event.ts !== '' ? { ts: event.ts } : {}),
        tokens: event.tokens,
        ...(event.historyTokens === undefined ? {} : { historyTokens: event.historyTokens }),
        ...(event.window === undefined ? {} : { window: event.window }),
        ...(event.threshold === undefined ? {} : { threshold: event.threshold }),
      }
      continue
    }
    if (event.type === 'tool/result') {
      const call = calls.get(event.toolCallId)
      if (call === undefined) continue
      const 摘要 = 数据摘要简短(event.data)
      call.turn.toolCalls[call.index] = {
        ...call.turn.toolCalls[call.index]!,
        output: event.output,
        ...(event.data === undefined ? {} : { data: event.data }),
        ...(摘要 === undefined ? {} : { 摘要 }),
        state: 错误输出(event.output) ? 'error' : 'done',
      }
    }
  }

  const last = events[events.length - 1]
  return {
    turns,
    ...(folded.goal === undefined ? {} : { goal: folded.goal }),
    planMode: folded.planMode,
    ...(folded.profile === undefined ? {} : { profile: folded.profile }),
    todos: folded.todos,
    inbox: { pending: folded.inbox.pending.map((item) => ({ id: item.id, content: item.content, placement: item.placement })) },
    asks: { pending: folded.asks.pending },
    ...(folded.sessionId === undefined ? {} : { sessionId: folded.sessionId }),
    ...(folded.title === undefined ? {} : { title: folded.title }),
    ...(folded.model === undefined ? {} : { model: folded.model }),
    ...(last !== undefined && last.type === 'run/aborted'
      ? { aborted: { seq: last.seq, ts: last.ts, reason: last.reason } }
      : {}),
    ...(context === undefined ? {} : { context }),
    total: last === undefined ? 0 : last.seq,
  }
}
