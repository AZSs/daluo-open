/**
 * 事件流 → **回合模型**（纯派生，不碰 DOM、不读 store）。
 *
 * 边界与 `state/store.ts` 的分工（读一遍确认过，不重复实现）：
 *   · store 已经做：`/events` 的**按 seq 去重 + 有序**（`pushEvent` 里的 `this.events` Map + sort）；
 *   · 这里做：assistant `content` 的**分段**（text/tool-call/reasoning）、`tool/result` 按
 *     `toolCallId` 回挂、`command/run` ↔ `command/done` 按 `commandId` 配对、回合切分与聚合。
 *   ⇒ 本模块**不再排序/去重**：入参就是 store 的 `events`，重复排序是第二套实现。
 *
 * 回合切分口径逐条对旧页 `render(ev)`（`packages/server/src/ui/page.js:3096-3195`）：
 *   · **每条 `message/user` 都切回合**（先结上一回合）。系统注入的 `[system ` 消息**也切**——
 *     它落地时上一回合已经产出完（旧页先 `sealTurn()` 再判 sysline）；
 *   · 回合用时 = 本回合首个事件 → **下一条 user 事件的 ts**（旧页 `turnEnd` 在 seal 前被新事件
 *     覆盖，`page.js:3103-3106`）。它包含回合间的空闲时间，这是旧页的既有口径，不改成"纯执行耗时"；
 *   · 回合统计只算工具调用卡（>=1）/ 失败数 / assistant 消息数 / usage 累计。
 */
import { shouldFold, turnSummary } from '../core/fold.ts'
import { isSystemInjected } from '../core/sysline.ts'
import { isErrOutput, outputText, short } from '../core/tool.ts'
import type { AssistantPart, Ev } from '../lib/types.ts'
import { renderRule } from './event-render.ts'
import { arr, num, obj, str } from './field.ts'

export interface UsageTotals {
  prompt: number
  completion: number
  total: number
}

export interface ToolResultData {
  seq: number
  ts: string
  output: unknown
  present?: { title: string; kind?: string }
  exitSemantics?: { code: number; label: string }
  /** `core/tool.ts` 的 `isErrOutput`（**唯一口径**：只有 `{error:string}` 才是硬失败）。 */
  failed: boolean
  /** `core/tool.ts` 的 `outputText`（字符串原样 / 对象 JSON / null 空串）。 */
  text: string
}

export interface ToolCallBlock {
  kind: 'tool'
  toolCallId: string
  toolName: string
  input: unknown
  /** 配到的结果（可能先于/后于卡片到；都按同一张表回挂）。 */
  result: ToolResultData | null
}

export interface TextBlock {
  kind: 'text'
  text: string
}

export interface ReasoningBlock {
  kind: 'reasoning'
  text: string
}

export type AssistantBlock = TextBlock | ReasoningBlock | ToolCallBlock

export interface AssistantData {
  event: Ev
  blocks: AssistantBlock[]
  /** 这条消息自己的 usage（可能没有：provider 未回 ≠ 用了 0）。 */
  usage: UsageTotals | null
  durationMs: number | null
}

export type TurnItem =
  | { kind: 'user'; event: Ev; systemInjected: boolean }
  | { kind: 'assistant'; data: AssistantData }
  | { kind: 'atom'; event: Ev; text: string }
  | { kind: 'command'; event: Ev; name: string; args: string; outcome: { kind: string; message: string } | null }
  | { kind: 'unknown'; event: Ev }

export interface TurnData {
  /** 稳定键：本回合第一条事件的 seq。 */
  key: number
  /** 本回合的 user 消息（中段重放的 preamble 回合没有）。 */
  user: { event: Ev; systemInjected: boolean } | null
  items: TurnItem[]
  assistants: AssistantData[]
  /** 工具调用卡数（旧页 `turnCards.length`，折的口径用它）。 */
  toolCount: number
  /** 失败工具数（`isErrOutput`；含失败就不折——错误就该吵）。 */
  failedCount: number
  /** assistant 消息数（折起来摘要要报「N 条消息」）。 */
  messageCount: number
  usage: UsageTotals
  /** 回合首事件 ts（毫秒）；解析不了就是 null。 */
  startedMs: number | null
  /** 回合末事件 ts——由**下一条 user 事件**封口（旧页 seal 口径）；最后一回合为 null。 */
  endedMs: number | null
  /** 末事件 ts（含未封口回合；动作行的时间戳用它）。 */
  lastTsMs: number | null
  /** 本回合所有已呈现事件的 seq（判断「最近一次跳转命中哪回合」用）。 */
  seqs: number[]
}

export interface SessionStatsData {
  turns: number
  steps: number
  promptTokens: number
  completionTokens: number
  cachedTokens: number | null
}

export interface StreamModel {
  turns: TurnData[]
  /** 已回挂到卡片的结果事件 seq（不再单独画一行）。 */
  pairedResults: ReadonlySet<number>
  /** 已接在 command/run 行尾的 command/done seq。 */
  pairedCommands: ReadonlySet<number>
  stats: SessionStatsData
}

export interface TodoItem {
  id: string
  content: string
  status: string
}

function msOf(ts: string): number | null {
  const ms = Date.parse(ts)
  return Number.isNaN(ms) ? null : ms
}

function usageOf(event: Ev): UsageTotals | null {
  const raw = event.usage
  if (raw === null || raw === undefined || typeof raw !== 'object') return null
  const usage = obj(raw)
  const prompt = num(usage.promptTokens)
  const completion = num(usage.completionTokens)
  return { prompt, completion, total: prompt + completion }
}

function addUsage(target: UsageTotals, usage: UsageTotals | null): void {
  if (usage === null) return
  target.prompt += usage.prompt
  target.completion += usage.completion
  target.total += usage.total
}

/** 一条 `tool/result` 事件 → 卡片用的结果数据。 */
function resultOf(event: Ev): ToolResultData {
  const present = obj(event.present)
  const title = str(present.title)
  const kind = str(present.kind)
  const exit = obj(event.exitSemantics)
  const code = num(exit.code)
  const label = str(exit.label)
  const result: ToolResultData = {
    seq: event.seq,
    ts: event.ts,
    output: event.output,
    failed: isErrOutput(event.output) === true,
    text: outputText(event.output) as string,
  }
  if (title !== '') result.present = kind === '' ? { title } : { title, kind }
  if (label !== '') result.exitSemantics = { code, label }
  return result
}

/** assistant `content` → 呈现分片（reasoning / text / tool-call；tool-result 不是分片成员）。 */
function blocksOf(event: Ev): AssistantBlock[] {
  const blocks: AssistantBlock[] = []
  for (const raw of arr(event.content)) {
    const part = raw as Partial<AssistantPart>
    if (part.type === 'text' && typeof part.text === 'string') blocks.push({ kind: 'text', text: part.text })
    else if (part.type === 'reasoning' && typeof part.text === 'string') blocks.push({ kind: 'reasoning', text: part.text })
    else if (part.type === 'tool-call' && typeof part.toolCallId === 'string' && typeof part.toolName === 'string') {
      blocks.push({ kind: 'tool', toolCallId: part.toolCallId, toolName: part.toolName, input: part.input, result: null })
    }
  }
  return blocks
}

function emptyUsage(): UsageTotals {
  return { prompt: 0, completion: 0, total: 0 }
}

function newTurn(key: number, startedMs: number | null): TurnData {
  return {
    key,
    user: null,
    items: [],
    assistants: [],
    toolCount: 0,
    failedCount: 0,
    messageCount: 0,
    usage: emptyUsage(),
    startedMs,
    endedMs: null,
    lastTsMs: startedMs,
    seqs: [],
  }
}

/**
 * 事件 → 回合模型。**不排序、不去重**（见文件头：那是 store 的活）。
 */
export function buildStreamModel(events: readonly Ev[]): StreamModel {
  // ① 全量收集 assistant 的 toolCallId：结果可能先于调用到（中段重放），配对照样成立。
  const callIds = new Set<string>()
  for (const event of events) {
    if (event.type !== 'message/assistant') continue
    for (const block of blocksOf(event)) if (block.kind === 'tool') callIds.add(block.toolCallId)
  }

  // ② 结果表 + 命令配对表（都在正向遍历前建好，避免两遍扫描顺序耦合）。
  const results = new Map<string, ToolResultData>()
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const toolCallId = str(event.toolCallId)
    if (toolCallId === '' || !callIds.has(toolCallId)) continue
    results.set(toolCallId, resultOf(event))
  }
  const pairedResults = new Set<number>()
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const toolCallId = str(event.toolCallId)
    if (toolCallId !== '' && callIds.has(toolCallId)) pairedResults.add(event.seq)
  }

  const runNames = new Set<string>()
  const outcomes = new Map<string, { kind: string; message: string }>()
  for (const event of events) {
    if (event.type === 'command/run') {
      const commandId = str(event.commandId)
      if (commandId !== '') runNames.add(commandId)
    } else if (event.type === 'command/done') {
      const commandId = str(event.commandId)
      if (commandId === '') continue
      const outcome = obj(event.outcome)
      outcomes.set(commandId, { kind: str(outcome.kind), message: str(outcome.message) })
    }
  }
  const pairedCommands = new Set<number>()
  for (const event of events) {
    if (event.type !== 'command/done') continue
    if (runNames.has(str(event.commandId))) pairedCommands.add(event.seq)
  }

  // ③ 正向切片：每条 message/user 切一个回合（preamble 也留一个，中段重放不丢内容）。
  const turns: TurnData[] = []
  let current: TurnData | null = null
  const stats: SessionStatsData = {
    turns: 0,
    steps: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: null,
  }

  for (const event of events) {
    const tsMs = msOf(event.ts)
    if (event.type === 'message/user') {
      // 旧页口径：新 user 事件先更新 turnEnd、再 seal 上一回合 ⇒ 上一回合末 = 这条 user 的 ts。
      if (current !== null) current.endedMs = tsMs
      current = newTurn(event.seq, tsMs)
      turns.push(current)
      const systemInjected = isSystemInjected(str(event.content)) === true
      current.user = { event, systemInjected }
      current.items.push({ kind: 'user', event, systemInjected })
      current.seqs.push(event.seq)
      if (!systemInjected) stats.turns += 1
      if (tsMs !== null) current.lastTsMs = tsMs
      continue
    }

    if (current === null) {
      // 中段重放：第一条不是 user（从某个 assistant/tool 开始）——单开一个 preamble 回合。
      current = newTurn(event.seq, tsMs)
      turns.push(current)
    }
    if (tsMs !== null) current.lastTsMs = tsMs

    if (event.type === 'message/assistant') {
      const blocks = blocksOf(event)
      for (const block of blocks) {
        if (block.kind !== 'tool') continue
        block.result = results.get(block.toolCallId) ?? null
      }
      const usage = usageOf(event)
      const data: AssistantData = { event, blocks, usage, durationMs: null }
      if (typeof event.durationMs === 'number' && Number.isFinite(event.durationMs)) data.durationMs = event.durationMs
      current.items.push({ kind: 'assistant', data })
      current.assistants.push(data)
      current.messageCount += 1
      for (const block of blocks) {
        if (block.kind !== 'tool') continue
        current.toolCount += 1
        if (block.result !== null && block.result.failed) current.failedCount += 1
      }
      addUsage(current.usage, usage)
      if (usage !== null) {
        stats.promptTokens += usage.prompt
        stats.completionTokens += usage.completion
        const raw = obj(event.usage)
        if (typeof raw.cachedTokens === 'number' && Number.isFinite(raw.cachedTokens)) {
          stats.cachedTokens = (stats.cachedTokens ?? 0) + raw.cachedTokens
        }
      }
      current.seqs.push(event.seq)
      continue
    }

    if (event.type === 'tool/result') {
      stats.steps += 1
      if (pairedResults.has(event.seq)) continue // 已回挂到卡片：不另画一行
      const text = outputText(event.output) as string
      current.items.push({ kind: 'atom', event, text: `工具结果（未配到调用）：${short(text, 240)}` })
      current.seqs.push(event.seq)
      continue
    }

    if (event.type === 'command/run') {
      const commandId = str(event.commandId)
      const outcome = outcomes.get(commandId) ?? null
      const args = str(event.args)
      current.items.push({ kind: 'command', event, name: str(event.name), args, outcome })
      current.seqs.push(event.seq)
      continue
    }

    if (event.type === 'command/done') {
      if (pairedCommands.has(event.seq)) continue
      const outcome = obj(event.outcome)
      const line = str(outcome.message) || (str(outcome.kind) === 'error' ? '执行失败' : '完成')
      current.items.push({ kind: 'atom', event, text: `命令结果（未配到命令行）：${line}` })
      current.seqs.push(event.seq)
      continue
    }

    const rule = renderRule(event.type)
    if (rule === undefined) {
      current.items.push({ kind: 'unknown', event })
      current.seqs.push(event.seq)
      continue
    }
    if (rule.mode === 'skip') continue
    if (rule.meta === undefined) {
      // draw 但没有特殊呈现、也没有 meta 文案：映射表自检会红（见 event-render.test.ts），
      // 运行期不静默丢——按「不认识」处理，同样不露原始 type。
      current.items.push({ kind: 'unknown', event })
      current.seqs.push(event.seq)
      continue
    }
    current.items.push({ kind: 'atom', event, text: rule.meta(event) })
    current.seqs.push(event.seq)
  }

  return { turns, pairedResults, pairedCommands, stats }
}

export interface FoldOptions {
  /** 偏好 `processDisplay`：`expand` = 全摊开（连失败都不折）。 */
  processDisplay: 'fold' | 'expand'
  /** 最近一次跳转命中的 seq（旧页 `lastJumpSeq` 的意图：刚跳过去的回合不折）。 */
  focusSeq?: number | null
}

export interface FoldDecision {
  folded: boolean
  summary: string
}

/**
 * 一个回合折不折 + 折起来的摘要。
 *
 * 三条口径（`core/fold.ts` 的 `shouldFold` / `turnSummary` 是唯一实现，这里只喂数）：
 * ① 至少 2 个工具调用；② 失败不折；③ 跳中的回合不折；④ 设置 `expand` 全摊开。
 * 另外**当前回合永不折**：旧页只在「下一条 user 消息到来」时 `sealTurn()`（`page.js:3106`），
 * 最后一个回合因此保持摊开——正在跑的那条不可能被折（本条落实"运行中不折叠"）。
 */
export function foldOfTurn(turn: TurnData, isLast: boolean, options: FoldOptions): FoldDecision {
  if (isLast) return { folded: false, summary: '' }
  const focus = options.focusSeq ?? null
  const jumped = focus !== null && turn.seqs.includes(focus)
  const elapsed = turn.startedMs !== null && turn.endedMs !== null ? turn.endedMs - turn.startedMs : 0
  const folded = shouldFold(turn.toolCount, turn.failedCount, jumped, options.processDisplay) === true
  const summary = folded
    ? (turnSummary(turn.toolCount, turn.failedCount, turn.messageCount, elapsed) as string)
    : ''
  return { folded, summary }
}

/** 回合动作行上的 token / 用时读数（旧页 `actionsRow` 的两枚 pill）。 */
export interface TurnBadge {
  tokens: number
  durationMs: number
}

/** 动作行挂在本回合**最后一条** assistant 消息上（旧页 turnTail 语义）；没有 assistant 就不画动作行。 */
export function turnBadge(turn: TurnData): TurnBadge {
  const last = turn.assistants[turn.assistants.length - 1]
  if (last === undefined) return { tokens: 0, durationMs: 0 }
  const lastMs = msOf(last.event.ts)
  const durationMs = turn.startedMs !== null && lastMs !== null ? lastMs - turn.startedMs : 0
  return { tokens: turn.usage.total, durationMs }
}

/** 回合导航条的一格（只有**真实**用户回合有刻度；系统注入不占格）。 */
export interface TurnAnchor {
  seq: number
  label: string
}

/**
 * 刻度文案（旧页 `previewOf`：用户那轮说了什么 + 第一段回答）。
 * 与旧页的差别：旧页从 DOM `textContent` 取（会把时间戳/按钮文案一起卷进来），这里从事件取，
 * 只取正文——刻度是"跳到哪一轮"的提示，不该带噪声。
 */
export function turnAnchors(model: StreamModel): TurnAnchor[] {
  const anchors: TurnAnchor[] = []
  for (const turn of model.turns) {
    if (turn.user === null || turn.user.systemInjected) continue
    const head = short(str(turn.user.event.content).trim(), 60)
    let reply = ''
    const firstAssistant = turn.assistants[0]
    if (firstAssistant !== undefined) {
      const textBlock = firstAssistant.blocks.find((block) => block.kind === 'text' && block.text.trim() !== '')
      if (textBlock !== undefined && textBlock.kind === 'text') reply = short(textBlock.text.trim(), 40)
    }
    anchors.push({ seq: turn.user.event.seq, label: reply === '' ? head : `${head} — ${reply}` })
  }
  return anchors
}

/** 最新一份任务清单（`todo/update` 是全量替换语义，fold 取最后一条）。 */
export function latestTodos(events: readonly Ev[]): TodoItem[] {
  let latest: TodoItem[] = []
  for (const event of events) {
    if (event.type !== 'todo/update') continue
    const items: TodoItem[] = []
    for (const raw of arr(event.todos)) {
      const todo = obj(raw)
      items.push({ id: str(todo.id), content: str(todo.content), status: str(todo.status) })
    }
    latest = items
  }
  return latest
}

/** 会话统计行（`core/stats.ts` 的 `statPills` 的入参口径，逐条对旧页 `stats` 的累加）。 */
export function sessionStats(events: readonly Ev[]): SessionStatsData {
  return buildStreamModel(events).stats
}
