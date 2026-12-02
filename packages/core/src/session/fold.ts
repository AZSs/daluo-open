/**
 * 会话真相投影 fold v1（spec: spec/fold.md）。
 * 三原则①的重放侧：确定性纯函数，同输入任意次 fold 深比较相等。
 */
import type { SessionEvent, ContentPart, Todo, Goal, ToolResultImage, UserImage, AskOrigin } from './event/schema.ts'
import { isToolCallPart } from './event/schema.ts'
import { 应用裁剪 } from './fold-prune.ts'
import type { PermissionOption, RiskLevel } from '../agent/permission-options.ts'
import { isNormalizedWriteScope } from './team-write-scope.ts'
import { renderCompactionAttachments } from './compaction.ts'
import { BRANCH_SUMMARY_PREFIX, foldedNote, SUMMARY_PREFIX } from './summary-mark.ts'
import { emptySession } from './fold-empty.ts'

/** 投影出的用户消息（message/user 的投影形态）。 */
export interface FoldedUserMessage {
  role: 'user'
  content: string
  /**
   * 这条消息来自**哪条日志事件**（`seq`）。压缩摘要要给出「被折叠事件的 seq 区间」时按它算
   * min/max——区间因此是**事件的纯函数**：老日志重放同样算得出，零迁移（`spec/compaction.md`
   * 演进「折叠边界给 seq 区间」）。可选：SDK 侧手搓投影消息（不经事件）时没有来源 seq。
   */
  seq?: number
  /**
   * 用户随这条消息附上的图（刀72）。**只记引用**（路径/mime/字节/宽高），字节在磁盘上：
   * 请求侧按 `planUserImages` 决定这次附不附、附哪几张（模型声明没声明视觉）。
   */
  images?: UserImage[]
  /** 该消息来自哪条待发项（spec/input-queue.md 的投递回执；只有经队列投递的才有）。 */
  inboxId?: string
  /**
   * `'context'` = 这条不是用户说的话，而是**动态上下文块的注入**（`context/injected`，
   * `spec/system-prompt.md` 决策 7）。判据/去重据此把它与真实用户消息分开。
   */
  source?: 'context'
}

/** 一条反馈（spec/message-feedback.md）。 */
export interface FeedbackEntry {
  id: string
  kind: 'message' | 'session'
  rating?: 'positive' | 'negative'
  messageSeq?: number
  category?: string
  note?: string
}

/** 待应答的审批/提问（spec/ask-channel.md）。 */
export interface AskRequest {
  id: string
  kind: 'permission' | 'question'
  question: string
  options?: { label: string; description?: string }[]
  /**
   * 权限确认的选项（`spec/permission-response.md` 决策 1）：**由请求方给出**，含选中效果。
   * 与上面的 `options`（结构化提问的候选）是两个字段——形状不同，见 `event/schema.ts` 的说明。
   */
  permissionOptions?: PermissionOption[]
  /** 这次确认是否允许「改后批准」。 */
  allowModify?: boolean
  /** 被确认的工具输入（呈现方据此预填「要改什么」——见 `event/schema.ts` 的说明）。 */
  input?: unknown
  /** 这次确认的风险档（`spec/permission-response.md` 演进 S-03）——pending 重放不丢档。 */
  riskLevel?: RiskLevel
  /** 这次确认的**来源**（`spec/permission-provenance.md`）——pending 重放同样不丢来源。 */
  origin?: AskOrigin
  multiSelect?: boolean
  toolName?: string
  expiresAt?: string
}

/** 输入队列项（spec/input-queue.md）：待发的一条用户输入。 */
export interface InboxItem {
  id: string
  content: string
  /** `steering` = 下一轮 request 就带上；`queued` = 这一轮跑完当下一回合的输入。 */
  placement: 'queued' | 'steering'
}

/** 投影出的 assistant 消息（message/assistant 的投影形态，content 不含 result）。 */
export interface FoldedAssistantMessage {
  role: 'assistant'
  content: ContentPart[]
  /** 来源事件 seq（同 `FoldedUserMessage.seq`：压缩摘要的折叠区间靠它算；摘要消息自身取 `compaction/summary` 的 seq）。 */
  seq?: number
}

export type SessionMessage = FoldedUserMessage | FoldedAssistantMessage

/** 工具调用事实：从 assistant 消息的 tool-call 块扫描建 entry，被 tool/result 补 output。 */
export interface ToolCallState {
  toolCallId: string
  toolName: string
  input: unknown
  output?: unknown
  /**
   * 该次结果带回的图像引用（spec/mcp-client.md 演进节）。**只记「图在哪」**：字节在 artifact 目录里，
   * 请求侧按「模型声明视觉与否 + 上限」决定附不附上去。
   */
  images?: ToolResultImage[]
  /**
   * **执行意图**（`tool/intent`，`P0-1`）：有它 = 这次调用**真的开始执行过**（pre-execute / 权限 / 文件门
   * 都过了，正在跑或曾跑过）。撕裂 turn 闭合据此分「结果未知」与「未开始」两码
   * （`session/recovery.ts`）。旧日志没有它 ⇒ undefined（读侧按「未开始」处理，见 recovery）。
   */
  intent?: { inputDigest: string; inputChars: number }
  /** 投影裁剪（`compaction/prune`，`P0-4`）：有损视图，原文仍在 `tool/result` 事件里。 */
  clipped?: { headChars: number; tailChars: number; originalChars: number }
}

/** 团队协作态（spec/agent-team.md）：roster + 消息 + 任务板——全部从 `team/*` 事件重放。 */
export interface FoldedTeam {
  /**
   * 花名册（**按身份 id 去重**，含 provisioning/failed/released 墓碑）。
   *
   * 按 id 而非名字建索引（决策 20）：`released` 释放名字后同名可重用，同名会对应
   * **多个不同的人**（不同 id）。按名建索引会把新成员判成「墓碑复活」而整条拒收（实测 bug）。
   * 名字的约束降级为「**活跃期**唯一」——见 fold 的 team/member 校验。
   */
  members: { id: string; name: string; description: string; context: 'fresh' | 'fork'; kind: 'temp' | 'seat'; phase: 'provisioning' | 'active' | 'failed' | 'released'; error?: string }[]
  /**
   * 已投递的消息 id 集（对齐 dsh：pending = queued − delivered）。
   * 取代原「已读游标」（决策 10）：per-message 确认更精确（乱序/部分消费都不失真），
   * 且与 dsh 的 `team/message/delivered` 同构。
   */
  delivered: Set<string>
  /**
   * 任务**执行回执**流水（append-only，按 appends 序）。同一任务可有多条（失败一次、返工后再成功），
   * 取**最后一条**为当前回执——`reconvene` 据此读失败原因。
   */
  results: {
    taskId: string
    status: 'completed' | 'failed' | 'interrupted'
    summary: string
    evidence: { command: string; exitCode: number; output?: string }[]
    metrics?: { toolUses: number; durationMs: number; tokens?: number }
    error?: string
    by: string
  }[]
  /** 消息流水（按 appends 序，可回放重建协作过程）。 */
  messages: { id: string; senderId: string; senderName: string; targetId: string; targetName: string; content: string }[]
  /** 共享任务板（按 id 去重，revision 单调）。 */
  tasks: { id: string; subject: string; description: string; status: 'pending' | 'in_progress' | 'completed' | 'deleted'; ownerName?: string; blockedBy: string[]; writeScopes: string[]; obligations: string[]; revision: number }[]
  /**
   * 投影期发现并**拒绝应用**的语义违规（空 = 投影可信）。
   *
   * 为什么是「记录」而非 throw：`EventLog` 的不变式是 `current === foldSession(events)`
   * 恒成立，若 fold 对已落盘事件抛错，那条事件已写盘却进不了内存态 → 磁盘/内存分叉
   * （比 spec/event-log.md 的 H1 更严重）。故**拒应用 + 记录**：state 保持「最后一个合法状态」，
   * 违规显式可见而非静默污染（对齐 dsh 投影层的 `failure`，但 dsh 是整体冻结，daluo 是逐条拒绝）。
   *
   * 校验只存在于 TeamService 是不够的——service 不是唯一写入方（另一进程/另一入口/
   * 类型断言/并发写坏都能绕过）。审计 A4：此前 fold 零校验，`log.state.team` 只是「最近写过什么」。
   */
  failures: string[]
}

export interface FoldedSession {
  sessionId?: string
  messages: SessionMessage[]
  /**
   * 已激活的工具组（`V-07`，spec/tool-groups.md）：`tools/activated` 的**并集、去重、保序**。
   * **只增不减**（v1 不做反激活）；未配置工具组的会话恒为空数组。
   */
  activatedToolGroups: string[]
  toolCalls: Map<string, ToolCallState>
  /** 工具域投影期拒绝应用的违规（issue #67：孤儿 `tool/intent`）——同 team/asks 的 failures 口径。 */
  toolFailures: string[]
  /** agent 进度清单（todo/update 最新整表；compaction 不触碰——见 foldEvent 的 todo/update case）。 */
  todos: Todo[]
  /** 计划模式（plan/mode 最新值；compaction 不触碰）。 */
  planMode: boolean
  /** 会话目标（goal/set 最新 upsert；compaction 不触碰）。 */
  goal?: Goal
  /** 会话显示名（session/renamed 最新值；元数据，compaction 不触碰——同 goal/todos 既有约定）。 */
  title?: string
  /**
   * 最后一次 run 终止记录（`run/aborted`，`D-24` 终止态）：**应用退出**时补的终止事实。
   * 元数据事件——不进 messages、compaction 不触碰（同 goal/todos 的既有约定）。
   * 呈现层只在它是日志**最后一条**时当成当前态（见 `buildThread` 的 `aborted`）。
   */
  abortedRun?: { seq: number; ts: string; reason: 'app-exit' }
  /**
   * 这个名字**谁起的**（`G3-41`）：`'user'`（含旧日志缺省）还是 `'auto'`（自动标题）。
   * 投影层据此**拒绝自动标题覆盖用户名字**——「永不覆盖」在 fold 里成立，而不是靠调用方自觉。
   */
  titleSource?: 'user' | 'auto'
  /** 会话内模型（session/model-changed 最新值；缺省 undefined = 用配置默认）。 */
  model?: string
  /**
   * 会话内**提供方 id**（同一条 `session/model-changed` 的 `provider`；缺省 undefined = 沿用当前提供方）。
   * 与 `model` 同生同灭：**跨家切换**才写它（老日志没有这个字段，读出来就是 undefined）。
   * 只存 id：baseUrl 与密钥从不进会话日志（日志会被分享/导入）。
   */
  provider?: string
  /**
   * **当前工作目录**（`working-directory/change` 最新值；`G3-43`）。
   * 缺省 undefined = 用**会话起点根**（本次 run 的 env.cwd）。**不进 messages**、
   * compaction 不触碰（同 model/title/goal/todos）——它是会话状态，不是对话内容。
   */
  workingDirectory?: string
  /**
   * 那条切换事件的 **seq**（`G3-43`）：模型可见块用它当**新旧标记**——块的去重是按
   * 「内容与最近 5 条相等或为其前缀」判的，切回一个**用过的**目录会产生内容相同的块而被吞掉
   * （模型于是永远看不到「已经回来了」）。带 seq 的块必然与历史不同 ⇒ 每次真变更都有一条可见通知。
   */
  workingDirectorySeq?: number
  /**
   * 会话内**权限档**（policy/profile 最新值；缺省 undefined = 用启动环境那一档）。
   * 两个写者（用户芯片 / agent 的 escalate）写同一个事件；"只能升"约束在工具那一侧。
   */
  profile?: 'read-only' | 'workspace' | 'danger-full'
  /** 归档位（session/archived 最新值；缺省 false；compaction 不触碰）。 */
  archived: boolean
  /** fork 出生记录（随 `session/created` 一起来：源文件名 / 切割 seq / 源 sessionId）。 */
  forkedFrom?: { file: string; seq: number; sessionId: string }
  /**
   * 外部会话导入的**源身份与游标**（`session/imported` 最新值；缺省 undefined = 不是导入来的）。
   * resync 与去重都读它（`spec/external-import.md`）——它进 fold 就是为了「单一真相」：
   * 游标不是进程内状态，重放同一份日志得到同一个游标。
   */
  importedFrom?: { file: string; format: 'claude' | 'codex'; sessionId?: string; entries: number; digest: string }
  /**
   * 输入队列（spec/input-queue.md）：`pending = queued − removed − delivered`。
   * 与团队消息同构（`FoldedTeam.delivered` 的注释即 pending = queued − delivered）——
   * 投递回执就是那条带 `inboxId` 的 `message/user`。compaction 不触碰（它折叠的是消息窗口）。
   */
  inbox: { pending: InboxItem[]; failures: string[] }
  /**
   * 审批 / 提问（spec/ask-channel.md）：`pending = requested − answered`。
   * 元数据（不进 messages）——「LLM 看不到提问过程」照旧（c1 决策 5）。
   */
  asks: { pending: AskRequest[]; failures: string[] }
  /**
   * 消息/会话反馈（spec/message-feedback.md）：`entries = recorded − retracted`。
   * 元数据（不进 messages）——「不进模型历史」照旧（这是 dsh 那句 does not start model work 的落法）。
   */
  feedback: { entries: FeedbackEntry[]; failures: string[] }
  /** 团队协作态（team/* 重放；compaction 不触碰）。 */
  team: FoldedTeam
}

export { emptySession } from './fold-empty.ts'

/** 拒绝应用一条 team 事件并记录违规（state 保持「最后一个合法状态」）。 */
function rejectTeam(state: FoldedSession, reason: string): FoldedSession {
  state.team = { ...state.team, failures: [...state.team.failures, reason] }
  return state
}

/** 拒绝应用一条 feedback 事件并记录违规（同 rejectTeam 的语义与理由）。 */
function rejectFeedback(state: FoldedSession, reason: string): FoldedSession {
  state.feedback = { ...state.feedback, failures: [...state.feedback.failures, reason] }
  return state
}

/** 拒绝应用一条 ask 事件并记录违规（同 rejectTeam 的语义与理由）。 */
function rejectAsk(state: FoldedSession, reason: string): FoldedSession {
  state.asks = { ...state.asks, failures: [...state.asks.failures, reason] }
  return state
}

/** 拒绝应用一条 inbox 事件并记录违规（同 rejectTeam 的语义与理由）。 */
function rejectInbox(state: FoldedSession, reason: string): FoldedSession {
  state.inbox = { ...state.inbox, failures: [...state.inbox.failures, reason] }
  return state
}

/**
 * 对**待发项**做一次变换；id 不在 pending（未知 / 已投递 / 已移除）→ 拒应用 + 记录（不静默）。
 * 与 rejectTeam 同款语义：已落盘的事件不能抛错（否则磁盘/内存分叉），故拒应用而非 throw。
 */
function updatePending(
  state: FoldedSession,
  id: string,
  who: string,
  map: (item: InboxItem) => InboxItem | undefined,
): FoldedSession {
  const idx = state.inbox.pending.findIndex((item) => item.id === id)
  if (idx === -1) return rejectInbox(state, `${who} 指向不在待发队列里的 id：${id}`)
  const next = map(state.inbox.pending[idx]!)
  const rest = state.inbox.pending.filter((_, i) => i !== idx)
  state.inbox = { ...state.inbox, pending: next === undefined ? rest : [...rest.slice(0, idx), next, ...rest.slice(idx)] }
  return state
}

/**
 * 事件流里的任务图是否有环（含自环）——fold 层守卫（spec 判据「blockedBy 环拒」）。
 *
 * 与 `TeamService.assertNoCycle` 的关系：service 那版是**主校验**（抛 TEAM_TASK_CYCLE、
 * 排除 deleted 墓碑、给模型可懂的报错）；这版是**投影层兜底**（拒应用 + 记录），
 * 防的是绕过 service 的写入（别的进程/手写日志/并发写坏）。
 * 两者语义不同（throw vs 记录、是否滤 deleted），故不强行合并。
 */
function hasTaskCycle(tasks: readonly { id: string; blockedBy: readonly string[] }[]): boolean {
  const deps = new Map(tasks.map((t) => [t.id, t.blockedBy]))
  const seen = new Map<string, 'visiting' | 'done'>()
  const visit = (id: string): boolean => {
    const st = seen.get(id)
    if (st === 'visiting') return true
    if (st === 'done') return false
    seen.set(id, 'visiting')
    for (const dep of deps.get(id) ?? []) {
      if (deps.has(dep) && visit(dep)) return true
    }
    seen.set(id, 'done')
    return false
  }
  for (const id of deps.keys()) if (visit(id)) return true
  return false
}

/**
 * 从 assistant 消息 content 的 tool-call 块建 toolCalls entry。
 *
 * **同一条消息里 id 重复 = throw**（issue #17）：`Map.set` 会**静默**用后一条覆盖前一条，而两条调用的
 * `input` 是不同的（模型要干两件不同的事）⇒ 投影里只剩一个，`to-llm` 却按 content 逐块发两条同 id 的
 * `tool_calls`。这条在 schema（`MessageAssistantSchema` 的 refine）已拒，写侧/读侧都过不去；这里再判一次
 * 是给**绕开 parse 直接调 `foldSession`/`foldEvent` 的调用方**（SDK 面导出）兜底——「静默覆盖」这个
 * 后果不该取决于谁喂的事件。
 */
function scanToolCalls(state: FoldedSession, content: ContentPart[]): void {
  const 本消息 = new Set<string>()
  for (const part of content) {
    if (!isToolCallPart(part)) continue
    if (本消息.has(part.toolCallId)) {
      throw new Error(
        `fold: 同一条 assistant 消息里 tool-call id 重复 '${part.toolCallId}'——结果只按 id 配对，` +
          `放过去会让后一条静默覆盖前一条（两份 input 只剩一份）`,
      )
    }
    本消息.add(part.toolCallId)
    state.toolCalls.set(part.toolCallId, {
      toolCallId: part.toolCallId,
      toolName: part.toolName,
      input: part.input,
    })
  }
}

/**
 * 从一批**保留下来**的消息重新推导「还活着的 tool-call id」。
 *
 * 为什么要从消息推导（issue #19）：`compaction/summary` 事件里的 `shadowedToolCallIds` 是**写入方自报**
 * 的清单，schema 管不了它是否真的覆盖了被折叠的消息。旧实现在投影里直接信它 ⇒ 清单漏列时留下一个
 * 已经从 `messages` 里消失的悬空调用，下一次 `closeInterruptedTurn` 就为它 **append 一条 `tool/result`**
 * ——为模型已经看不见的调用伪造了结果（若它是 `bash` 这类危险操作，中断提示还会诱导重跑）。
 * 投影的真相是「模型现在看得见什么」，那就该由看得见的消息说了算。
 */
function 存活toolCallIds(messages: readonly SessionMessage[]): Set<string> {
  const ids = new Set<string>()
  for (const message of messages) {
    if (message.role !== 'assistant') continue // 只有 assistant 消息带 tool-call 块
    for (const part of message.content) if (isToolCallPart(part)) ids.add(part.toolCallId)
  }
  return ids
}

/**
 * 被折叠消息对应的**事件 seq 区间**，供摘要的折叠边界行给出直达坐标（`V-01`）。
 *
 * **左界**（`from`）= 被折消息的来源 seq 最小值——即这批对话在日志里最早出现的位置。
 * **右界**（`to`）不取"被折消息的最大 seq"：被折前缀的最后一条可能是 assistant tool-call，
 * 它那条 `tool/result` 的 seq 比消息本身大一条、却同样被 `toolCalls.delete` 掉——只看消息的 max
 * 会把这条被折的工具结果漏在区间外（`session_read(from,to)` 读不到它）。所以右界取
 * **保留窗口第一条消息的 seq − 1**（折叠段在日志里一直延伸到保留窗口之前）；`keepMessages = 0`
 * 时没有保留窗口，取**本次 `compaction/summary` 事件 seq − 1**。两个边界都包含折叠段里夹着的
 * `tool/result` / 元数据事件。
 *
 * **跨层**：上一条摘要消息自己带 `compaction/summary` 的 seq；下一层折到它时，`from` 取 min
 * 会把前一层保留窗口一并覆盖，右界与"被折消息 max"取大值保证不把被折的摘要事件漏掉
 * （已知超集：仍可见的那条可能落在区间内，见 spec/compaction.md 演进节边界）。
 *
 * 有任一**被折消息**缺 seq（SDK 手搓的投影消息，非事件重放）⇒ 返回 undefined：
 * 宁可不给坐标，也不给错坐标。
 *
 * @param messages 被折掉的消息（保留窗口前缀之外的那批）
 * @param kept 保留窗口（后缀；空 = 全折叠）
 * @param boundarySeq 本次 `compaction/summary` 事件的 seq
 */
function 折叠seq区间(
  messages: readonly SessionMessage[],
  kept: readonly SessionMessage[],
  boundarySeq: number,
): { from: number; to: number } | undefined {
  if (messages.length === 0) return undefined
  let from = Number.POSITIVE_INFINITY
  let 被折max = Number.NEGATIVE_INFINITY
  for (const message of messages) {
    if (message.seq === undefined) return undefined
    if (message.seq < from) from = message.seq
    if (message.seq > 被折max) 被折max = message.seq
  }
  const 首条保留seq = kept[0]?.seq
  const 右界 = kept.length === 0
    ? boundarySeq - 1
    : 首条保留seq !== undefined
      ? 首条保留seq - 1
      : 被折max // 保留窗口消息缺 seq：退到被折内容自身，不猜边界
  return { from, to: Math.max(被折max, 右界) }
}

/**
 * 把单个事件折叠进投影（原地变异 state）。未知 type / result 先于 call → throw。
 * 注意：调用方必须从 `emptySession()`（或上次 fold 结果）起步，勿对同一 state 折叠两次。
 */
export function foldEvent(state: FoldedSession, event: SessionEvent): FoldedSession {
  // team 事件带 teamId 路由（审计 S4）：**别的团队**的事件直接跳过（不投影、不算违规）。
  // TeamId = Root SessionId（spec 决策 1），故与当前会话 sessionId 不符者非本队事件——
  // 例如 fork 继承父日志时，父队的团队态不该污染本队。
  if (event.type.startsWith('team/')) {
    const teamId = (event as { teamId: string }).teamId
    // sessionId 未定（该会话尚无 session/created）时不拦——否则单条事件 fold 的场景会静默丢事件。
    if (state.sessionId !== undefined && teamId !== state.sessionId) return state
  }
  switch (event.type) {
    case 'session/imported':
      // 外部会话导入的源身份 + 游标（last-wins：多次 resync 取最新一条）
      state.importedFrom = {
        file: event.file, format: event.format,
        ...(event.sourceSessionId !== undefined ? { sessionId: event.sourceSessionId } : {}),
        entries: event.entries, digest: event.digest,
      }
      return state
    case 'session/created':
      state.sessionId = event.sessionId
      // 出生记录随出生事件一起来（spec/session-lifecycle.md 决策 2）——首事件即自描述，
      // 复制中途失败的日志也仍说得出自己是 fork（旧设计把出生记录放末尾，中断后来源静默消失）。
      if (event.forkedFrom !== undefined) state.forkedFrom = event.forkedFrom
      return state
    case 'feedback/recorded': {
      if (event.id.trim() === '') return rejectFeedback(state, 'feedback/recorded 的 id 为空')
      if (state.feedback.entries.some((entry) => entry.id === event.id)) {
        return rejectFeedback(state, `feedback/recorded 重复 id：${event.id}`)
      }
      if (event.kind === 'message' && (event.messageSeq === undefined || event.rating === undefined)) {
        return rejectFeedback(state, `feedback/recorded（message）缺 messageSeq 或 rating：${event.id}`)
      }
      if (event.kind === 'session' && (event.note ?? '').trim() === '' && (event.category ?? '').trim() === '') {
        return rejectFeedback(state, `feedback/recorded（session）note 与 category 都为空：${event.id}`)
      }
      state.feedback = {
        ...state.feedback,
        entries: [...state.feedback.entries, {
          id: event.id,
          kind: event.kind,
          ...(event.rating !== undefined ? { rating: event.rating } : {}),
          ...(event.messageSeq !== undefined ? { messageSeq: event.messageSeq } : {}),
          // 空白 note 按**未提供**处理（dsh 原文：blank text is recorded as absent）
          ...((event.note ?? '').trim() !== '' ? { note: event.note!.trim() } : {}),
          ...((event.category ?? '').trim() !== '' ? { category: event.category!.trim() } : {}),
        }],
      }
      return state
    }
    case 'feedback/retracted': {
      // 只标记「不再计入」——**不删历史**（dsh：earlier ratings and notes remain in the log）
      const idx = state.feedback.entries.findIndex((entry) => entry.id === event.id)
      if (idx === -1) return rejectFeedback(state, `feedback/retracted 指向不在反馈里的 id：${event.id}`)
      state.feedback = { ...state.feedback, entries: state.feedback.entries.filter((_, i) => i !== idx) }
      return state
    }
    case 'ask/requested': {
      if (event.id.trim() === '') return rejectAsk(state, 'ask/requested 的 id 为空')
      if (event.question.trim() === '') return rejectAsk(state, `ask/requested 的问题为空：${event.id}`)
      if (state.asks.pending.some((ask) => ask.id === event.id)) {
        return rejectAsk(state, `ask/requested 重复 id：${event.id}`)
      }
      state.asks = {
        ...state.asks,
        pending: [...state.asks.pending, {
          id: event.id,
          kind: event.kind,
          question: event.question,
          ...(event.options !== undefined ? { options: event.options } : {}),
          ...(event.permissionOptions !== undefined ? { permissionOptions: event.permissionOptions } : {}),
          ...(event.allowModify !== undefined ? { allowModify: event.allowModify } : {}),
          ...(event.input !== undefined ? { input: event.input } : {}),
          ...(event.multiSelect !== undefined ? { multiSelect: event.multiSelect } : {}),
          ...(event.toolName !== undefined ? { toolName: event.toolName } : {}),
          ...(event.riskLevel !== undefined ? { riskLevel: event.riskLevel } : {}),
          ...(event.origin !== undefined ? { origin: event.origin } : {}),
          ...(event.expiresAt !== undefined ? { expiresAt: event.expiresAt } : {}),
        }],
      }
      return state
    }
    case 'ask/answered': {
      // 应答只对**待应答**的项有效：未知/已应答的 id → 拒应用（防重复沿用同一条决定）
      const idx = state.asks.pending.findIndex((ask) => ask.id === event.id)
      if (idx === -1) return rejectAsk(state, `ask/answered 指向不在待应答里的 id：${event.id}`)
      state.asks = { ...state.asks, pending: state.asks.pending.filter((_, i) => i !== idx) }
      return state
    }
    case 'inbox/queued': {
      if (event.id.trim() === '') return rejectInbox(state, 'inbox/queued 的 id 为空')
      if (event.content.trim() === '') return rejectInbox(state, `inbox/queued 内容为空：${event.id}`)
      if (state.inbox.pending.some((item) => item.id === event.id)) {
        return rejectInbox(state, `inbox/queued 重复 id：${event.id}`)
      }
      state.inbox = {
        ...state.inbox,
        pending: [...state.inbox.pending, { id: event.id, content: event.content, placement: event.placement }],
      }
      return state
    }
    case 'inbox/edited': {
      if (event.content.trim() === '') return rejectInbox(state, `inbox/edited 内容为空：${event.id}`)
      return updatePending(state, event.id, 'inbox/edited', (item) => ({ ...item, content: event.content }))
    }
    case 'inbox/requeued':
      return updatePending(state, event.id, 'inbox/requeued', (item) => ({ ...item, placement: event.placement }))
    case 'inbox/removed':
      // 移出队列 = 从 pending 去掉（**不删历史**：事件还在日志里，审计仍看得到「排过又撤了」）。
      return updatePending(state, event.id, 'inbox/removed', () => undefined)
    case 'message/user': {
      // 投递回执（spec/input-queue.md 决策 1）：带 inboxId 的 user 消息**就是**「已投递」这件事，
      // 待发项据此从 pending 收敛（否则同一句话会被每轮 request 重复送上）。
      let delivered: string | undefined
      if (event.inboxId !== undefined) {
        const idx = state.inbox.pending.findIndex((item) => item.id === event.inboxId)
        if (idx === -1) {
          // 回执指向不在 pending 的 id：拒应用（不把这条当回执），但消息本身照进 messages——
          // 它是真实发生过的一句话，不该因为回执对不上就丢掉。
          rejectInbox(state, `message/user 的 inboxId 不在待发队列里：${event.inboxId}`)
        } else {
          delivered = event.inboxId
          state.inbox = { ...state.inbox, pending: state.inbox.pending.filter((_, i) => i !== idx) }
        }
      }
      state.messages.push({
        role: 'user',
        content: event.content,
        seq: event.seq,
        ...(delivered !== undefined ? { inboxId: delivered } : {}),
        // 用户附的图（刀72）：**可选**，没有就不建键（老日志形态不变，判据也好写）
        ...(event.images !== undefined && event.images.length > 0 ? { images: event.images } : {}),
      })
      return state
    }
    case 'context/injected':
      // 动态上下文块（spec/system-prompt.md 决策 7）：渲染成 **user 侧消息**（与从前注入的形态一致），
      // 但位置**固定在日志里**——从前的临时注入每轮重建、跨用户轮会跳位（前缀从那儿断）。
      state.messages.push({ role: 'user', content: event.content, source: 'context', seq: event.seq })
      return state
    case 'message/assistant':
      state.messages.push({ role: 'assistant', content: event.content, seq: event.seq })
      scanToolCalls(state, event.content)
      return state
    case 'tool/intent': {
      const target = state.toolCalls.get(event.toolCallId)
      if (target === undefined) {
        // **具名损坏 + 跳过**（issue #67）：fold 对已落盘事件永不 throw（否则日志再也打不开）。
        state.toolFailures.push(`tool/intent 找不到对应 tool-call '${event.toolCallId}'（seq=${event.seq}，已跳过）`)
        return state
      }
      target.intent = { inputDigest: event.inputDigest, inputChars: event.inputChars }
      return state
    }
    case 'compaction/prune':
      // 裁剪是**投影**（原文不动）：挂到 tool-call 上，渲染侧应用（单源见 fold-prune.ts）。
      return 应用裁剪(state, event.items)
    case 'tool/result': {
      const target = state.toolCalls.get(event.toolCallId)
      if (!target) {
        throw new Error(`fold: tool/result 找不到对应 tool-call '${event.toolCallId}'`)
      }
      /**
       * **同一次调用只补一次 output**（issue #18）：`target.output = event.output` 无条件覆盖时，
       * 日志里的第一条结果被**静默**吞掉（第一条常是失败原因），审计/回放也看不出哪条生效。
       * 写侧 `EventLog.append` 已拒收第二条；这里同样是给绕开 append 的调用方兜底，判据与写侧同一条：
       * 「这个 tool-call 已经有 output 了」。
       */
      if ('output' in target) {
        throw new Error(
          `fold: tool-call '${event.toolCallId}' 已经有结果了——同一次调用只允许一条 tool/result，` +
            `覆盖会让前一条结果永久消失（日志里有两条，说明写侧没拦住）`,
        )
      }
      target.output = event.output
      if (event.images !== undefined) target.images = [...event.images]
      return state
    }
    case 'assistant/delta':
      // 增量事件是渲染过程态，不改变投影事实（spec fold.md 决策 5）。
      return state
    case 'compaction/summary': {
      // 折叠旧历史（spec/compaction.md）：messages = [摘要] + 保留最近 keepMessages 条；清被遮蔽 tool result。
      // 摘要消息是 fold 投影产物（非事件）——真相是 compaction/summary 事件，重放时重新生成。
      // **折叠条数与 seq 区间都从投影算**（`P1-30` / `V-01`）：压缩前 messages 长度 − 事件里的保留条数；
      // 区间 = 被折掉那些消息的来源事件 seq 的 min..max。纯函数（不落新字段）⇒ 老日志重放同样得到。
      const 折叠条数 = Math.max(0, state.messages.length - event.keepMessages)
      // 被折掉的是**前缀**（保留窗口是后缀），区间只取这段——多次压缩时上一条摘要消息自己带
      // `compaction/summary` 的 seq，所以「这一层折掉了哪些事件」各层只算各层的，不串。
      const kept = event.keepMessages === 0 ? [] : state.messages.slice(-event.keepMessages)
      const 折叠区间 = 折叠条数 > 0
        ? 折叠seq区间(state.messages.slice(0, state.messages.length - kept.length), kept, event.seq)
        : undefined
      const summaryMessage: SessionMessage = {
        role: 'assistant',
        // 摘要消息也不是无源之水：它对应这次 `compaction/summary` 事件。下一层折到它时，
        // 这个 seq 让区间能接着上一层的边界算（零新字段）。
        seq: event.seq,
        // 重注的文件内容**挂在摘要消息里**（不新增 source、不改 messages 形态——见
        // `renderCompactionAttachments` 的注释：不与动态 context 块的「最后一条逐字去重」耦合）。
        content: [{
          type: 'text',
          text: `${SUMMARY_PREFIX} ${event.summary}`
            + (折叠条数 > 0 ? foldedNote(折叠条数, 折叠区间) : '')
            + renderCompactionAttachments(event),
        }],
      }
      state.messages = [summaryMessage, ...kept]
      // 保留的 tool-call **从 kept 重新推导**，不信事件自报的 `shadowedToolCallIds`（issue #19）。
      // 自报清单仍留在事件里：读侧要比对、诊断写入方 bug 时它是证据——但**投影不依赖它**。
      const 存活 = 存活toolCallIds(kept)
      for (const id of [...state.toolCalls.keys()]) if (!存活.has(id)) state.toolCalls.delete(id)
      return state
    }
    case 'prompt/system':
      // 这一轮真正发出去的 system（spec/web-ui.md 决策 49）：**元数据，不进 messages 投影**——
      // 它不是对话内容，页面从事件里取它显示（页面的那个开关）。
      return state
    case 'memory/extract':
      // 记忆闸的裁决留痕（spec/a4-memory.md 演进）：**纯诊断**，不进投影（模型看不见它）。
      return state
    case 'compaction/reclaim':
      // reclaim 闸的裁决留痕（spec/compaction.md 演进；工作流② 自审后续）：**纯诊断**，不进投影
      // （模型看不见它、不改任何会话语义；本事件带 `ignorable: true`）。读侧从**事件**取它。
      return state
    case 'hook/exec': return state // 外部 hook 执行回执（`P1-j`）：纯审计，不进投影；回执桥从事件流扫它。
    case 'context/report':
      // 上下文水位遥测（spec/session-event.md 演进，GitHub issue #2 后半）：**纯遥测，不进投影**——
      // 模型看不见、不参与任何会话语义；宿主从**事件流**读它（stream-json 一行一条），
      // `daluo usage` 之类的读侧也照此办。与 `prompt/cache-break` 同款处置。
      return state
    case 'prompt/cache-break':
      // 缓存断裂归因（spec/llm-transport.md 演进「断裂归因」，G1-04）：**纯遥测，不进投影**——
      // 模型看不见、不参与任何会话语义（本事件带 `ignorable: true`）；读侧（`daluo usage`）
      // 从**事件**取它，不从 fold 态取。
      return state
    case 'subagent/start':
    case 'subagent/report':
    case 'verify/verdict':
      // 子代理生命周期记录（spec/a3-subagent.md）+ 独立验证结论（spec/a2-plan-goal.md A2b-6）：
      // 不进主会话 messages 投影——子代理中间态非主消息，结果经 report 文本由主代理消费；
      // 验证结论由**完成门**直接读事件（不经 messages）。两者日志可审计可重放。
      return state
    case 'tools/activated': {
      // 工具组激活（`V-07`，spec/tool-groups.md）：**并集去重保序、只增不减**。
      // 事件里的 `groups` 是本次新增（load_tools 的空增量不写事件）；fold 仍做一次去重，
      // 防手写/旧版日志里出现重复。激活态是日志的纯函数 ⇒ 新进程续跑仍激活（AC-4）。
      const 已有 = new Set(state.activatedToolGroups)
      const 新增: string[] = []
      // 逐条更新 `已有`：事件内部重复（`['k','k']`）也只算一次（注释与实现对齐）。
      for (const g of event.groups) {
        if (已有.has(g)) continue
        已有.add(g)
        新增.push(g)
      }
      if (新增.length > 0) state.activatedToolGroups = [...state.activatedToolGroups, ...新增]
      return state
    }
    case 'todo/update':
      // 进度清单（spec/todo.md）：整表覆盖（全量替换语义，幂等）。
      // 关键：compaction 会 toolCalls.delete + messages 替换，但 todos 是 fold 自有字段、不被触碰——
      // 故「从 tool-call input 反推 todo」在压缩后会丢，只有这里的显式投影字段跨压缩存活。
      state.todos = event.todos
      return state
    case 'policy/profile':
      // 会话内权限档（spec/policy.md 决策 9）：跨回合状态，fold 自有字段、不被 compaction 触碰。
      // **last wins**：用户可双向切、agent 的 escalate 只能往高（那条约束在工具侧），
      // 但两者写的是同一个事件 ⇒ 这里只认最后一条，不在这里做"只能升"的判断（那会是第二套规则）。
      state.profile = event.profile
      return state
    case 'plan/mode':
      // 计划模式开关（spec/plan-mode.md）：跨回合状态，fold 自有字段、不被 compaction 触碰。
      state.planMode = event.active
      return state
    case 'goal/set':
      // 会话目标（spec/goal.md）：upsert 覆盖（唯一目标），fold 自有字段、不被 compaction 触碰。
      state.goal = { goalId: event.goalId, objective: event.objective, status: event.status, ...(event.criteria ? { criteria: event.criteria } : {}) }
      return state
    case 'goal/cleared':
      // 清空当前目标（spec/goal-ops.md 决策 3）：**墓碑留在日志里**，投影只是「不再有当前目标」。
      // 与当前 goalId 不一致时不动（清错目标不该静悄悄生效）；写入侧由助手 fail loud。
      if (state.goal?.goalId === event.goalId) state.goal = undefined
      return state
    case 'session/renamed':
      // 显示名（spec/session-lifecycle.md）：最新值覆盖。元数据事件——不进 messages、
      // fold 自有字段、不被 compaction 触碰（同 goal/todos 的既有处理）。
      // **一条例外**（`G3-41`）：用户起的名字**永不被自动标题覆盖** —— 这是「绝不覆盖用户改名」
      // 在投影层的落点（写入侧也会拦一次，两处都拦：投影层这道保证**重放**也成立）。
      if ((event.source ?? 'user') === 'auto' && state.titleSource === 'user') return state
      state.title = event.title
      state.titleSource = event.source ?? 'user'
      return state
    case 'session/model-changed':
      // 会话模型（spec/session-model.md 决策 1）：最新值覆盖。元数据事件——不进 messages、
      // 不被 compaction 触碰（同 session/renamed/goal/todos 的既有处理）。
      state.model = event.model
      if (event.provider !== undefined) state.provider = event.provider
      return state
    case 'working-directory/change':
      // 会话工作目录（`G3-43`，spec/session-working-directory.md）：最新值覆盖，缺省 = 起点根。
      // 同 model/title 的既有处理：元数据事件、不进 messages、compaction 不触碰。
      state.workingDirectory = event.cwd
      state.workingDirectorySeq = event.seq
      return state
    case 'session/archived':
      // 归档位（spec/session-lifecycle.md）：同一状态位的翻转（单类型带布尔，对齐 goal/set 的
      // upsert 先例）。归档不移动不改动文件——投影只反映位，缺省 false。
      state.archived = event.archived
      return state
    case 'session/branch-summary':
      // 分支摘要（spec/session-tree.md 决策 2）：折成**模型可见**的 user 侧消息——「回退不是删除」
      // 全靠这一步（新分支据此知道被放弃的那条路走过什么）。`[分支摘要]` 头与 `[前文摘要]` 对称；
      // `source: 'context'` 与真实用户消息区分（既有约定，同 context/injected）。
      state.messages.push({ role: 'user', content: `${BRANCH_SUMMARY_PREFIX} ${event.summary}`, source: 'context', seq: event.seq })
      return state
    case 'command/run':
    case 'command/done':
      // 宿主斜杠命令生命周期（spec/commands.md 决策 2）：**log-only no-op**——不进 messages、
      // 不动任何投影状态。命令是宿主动作不是对话内容（dsh 原文语义：*without sending it
      // to the model*），与 session/renamed 同类；事件的用途是审计与重放（用户何时敲了
      // 什么命令、结果如何），投影消费它没有任何场景——不做「投影成 state.commands」。
      return state
    case 'session/labels':
      // **标签（R25 决策；spec/session-events.md）：显式 no-op**——同样 log-only，但多一条理由：
      // 标签是"这条会话/这次 run 关联哪个业务实体"的**关联标识**。一旦进 fold 态，它会顺着
      // `state` 流进决策链（policy / 提示词 / 压缩都读 fold 态），领域事实就悄悄参与了基座判定
      // ——那正是 R19 划的边界。读标签走 `labelsOf()`（**独立投影**，不碰 fold）。
      //
      // **显式列在这里而不是落进 `default`**：`default` 是"契约演进越界"的 fail loud 分支，
      // 拿它当 no-op 会让"新事件没被处理"与"故意不处理"长得一模一样。
      return state
    case 'run/aborted':
      // 终止态（`D-24` 选 A：**只标终止**，不续跑、不改写结局）。应用退出时由服务端补记——
      // 「这一轮是被应用退出终止的」是跨进程仍成立的事实，进程内的 run 注册表死了就没了。
      state.abortedRun = { seq: event.seq, ts: event.ts, reason: event.reason }
      return state
    case 'workflow/start':
    case 'workflow/end':
      // workflow 编排（spec/workflow.md）：只记日志可审计、不投影主 messages（对齐 subagent）。
      // DAG 定义 + node 结果可回放重建执行轨迹；结果经 tool/result 返回 LLM，fold 不需投影。
      return state
    case 'team/member': {
      // 对等团队成员（spec/agent-team.md 决策 20）：**按身份 id 建索引**；
      // 名字只在**活跃期**唯一（released 后释放名字 → 同名可重建为新 id）。
      // 校验（审计 A4）：首现必须是 provisioning；另一活跃成员不得占用同名；
      // context/kind 是身份字段不可变；phase 按生命周期演进（released 是该 id 的终态）。
      const prior = state.team.members.find((m) => m.id === event.member.id)
      if (!prior) {
        if (event.member.phase !== 'provisioning') {
          return rejectTeam(state, `成员 "${event.member.name}"（${event.member.id}）首现 phase 必须是 provisioning（收到 ${event.member.phase}）`)
        }
        // 名字活跃期唯一：另有**未 released** 的 id 占着同名 → 拒（名字只在散伙后释放）
        const nameTaken = state.team.members.find((m) => m.name === event.member.name && m.phase !== 'released')
        if (nameTaken) {
          return rejectTeam(
            state,
            `成员名 "${event.member.name}" 已被活跃成员 ${nameTaken.id} 占用（名字仅在 released 后可重用）`,
          )
        }
      } else {
        // 身份字段不可变：context/kind + **description**（daluo 的快照每次 phase 事件都带全量字段，
        // 若某次漏带/改带 description，投影会静默丢职责说明——故一并锁住，与 context/kind 同规则）。
        if (
          prior.context !== event.member.context ||
          prior.kind !== event.member.kind ||
          prior.description !== event.member.description
        ) {
          return rejectTeam(
            state,
            `成员 "${event.member.name}"（${event.member.id}）的身份字段不可变（context/kind/description：` +
              `${prior.context}/${prior.kind}/${JSON.stringify(prior.description)} → ` +
              `${event.member.context}/${event.member.kind}/${JSON.stringify(event.member.description)}）`,
          )
        }
        // 合法跃迁：
        // - `provisioning → active | failed`（启动结果）
        // - `active → released`（**临时成员用完散伙**——这是释放的正常路径）
        // - `provisioning → released`（启动中就散伙，罕见但合法）
        // `released` 是该 id 的**终态**（不可复活）——同 id 不得再起；
        // 但**同名的新 id** 是合法新成员（上面 !prior 分支放行）。
        const allowed: Record<string, readonly string[]> = {
          provisioning: ['active', 'failed', 'released'],
          active: ['released'],
          failed: [],
          released: [],
        }
        if (!(allowed[prior.phase] ?? []).includes(event.member.phase)) {
          return rejectTeam(
            state,
            `成员 "${event.member.name}"（${event.member.id}）非法 phase 跃迁（${prior.phase} → ${event.member.phase}）；` +
              `released 是同一身份的终态不可复活`,
          )
        }
      }
      const members = state.team.members.filter((m) => m.id !== event.member.id)
      members.push(event.member)
      state.team = { ...state.team, members }
      return state
    }
    case 'team/message/queued': {
      // 消息入队（spec/agent-team.md 决策 27）：按序累积。投递语义在团队服务层。
      // 校验：id 唯一（撞号会让收件箱无法区分/去重——审计 B1）。
      if (state.team.messages.some((m) => m.id === event.message.id)) {
        return rejectTeam(state, `消息 id "${event.message.id}" 重复（id 必须唯一）`)
      }
      state.team = { ...state.team, messages: [...state.team.messages, event.message] }
      return state
    }
    case 'team/message/delivered': {
      // 投递确认：**必须先入队**且目标一致（对齐 dsh：delivered before queueing 是坏日志）。
      const queued = state.team.messages.find((m) => m.id === event.messageId)
      if (queued === undefined) {
        return rejectTeam(state, `消息 "${event.messageId}" 的投递确认先于入队（坏日志）`)
      }
      if (queued.targetId !== event.targetId) {
        return rejectTeam(
          state,
          `消息 "${event.messageId}" 的投递确认目标不符（入队 target=${queued.targetId}，确认 target=${event.targetId}）`,
        )
      }
      if (state.team.delivered.has(event.messageId)) return state // 幂等：重复确认不重复记
      const delivered = new Set(state.team.delivered)
      delivered.add(event.messageId)
      state.team = { ...state.team, delivered }
      return state
    }
    case 'team/task/result': {
      // 执行回执（spec/council.md 决策 13）：**必须先有该任务**（悬空回执是坏日志）。
      const known = state.team.tasks.some((t) => t.id === event.result.taskId)
      if (!known) {
        return rejectTeam(state, `任务回执引用了不存在的任务 "${event.result.taskId}"（坏日志）`)
      }
      state.team = { ...state.team, results: [...state.team.results, event.result] }
      return state
    }
    case 'team/task': {
      // 共享任务板（spec/agent-team.md）：**全量快照**覆盖同 id。
      // 校验（审计 A4）：revision 必须连续（首现 1，其后 +1）；blockedBy 不得成环。
      const priorTask = state.team.tasks.find((t) => t.id === event.task.id)
      // 首现必须是 1（对齐 dsh `projection.ts:265`）；其后连续 +1。
      const expected = priorTask ? priorTask.revision + 1 : 1
      if (event.task.revision !== expected) {
        return rejectTeam(state, `任务 "${event.task.id}" revision 非连续（期望 ${expected}，收到 ${event.task.revision}）`)
      }
      // 写作用域必须是**规范化相对路径**（决策 16）：未归一化/绝对路径/逃逸段一律拒。
      // service 不是唯一写入方（他方进程/手写日志/类型断言）——投影层独立再校验一次，
      // 否则「重叠告警」会拿未归一化的路径去比 prefix，静默漏报。
      const badScope = event.task.writeScopes.find((s) => !isNormalizedWriteScope(s))
      if (badScope !== undefined) {
        return rejectTeam(
          state,
          `任务 "${event.task.id}" 的写作用域非法（须为规范化相对路径：无反斜杠/无前导斜杠/无 . 或 .. 段）："${badScope}"`,
        )
      }
      const nextTasks = [...state.team.tasks.filter((t) => t.id !== event.task.id), event.task]
      if (hasTaskCycle(nextTasks)) {
        return rejectTeam(state, `任务 "${event.task.id}" 的 blockedBy 会形成环（spec 判据：blockedBy 环拒）`)
      }
      state.team = { ...state.team, tasks: nextTasks }
      return state
    }
    case 'tool/batch':
      // 批边界（`G8-30`）：**纯结构信息**，不进投影（模型看不见它、也不该看见）——与 `command/run` 同款。
      // 它服务的是**事后**：`daluo log` 与 UI 能答出「这批调用是一起跑的」。
      return state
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
