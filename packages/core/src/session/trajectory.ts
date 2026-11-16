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
  /** 这一轮真发出去的系统提示词（`prompt/system`，对齐 dsh 的 SYSTEM 行）。 */
  | 'system'
  /** 注入的上下文块（`context/injected`，对齐 dsh 的 CONTEXT 行）。 */
  | 'context'
  /** 未分类事件的兜底（保证不漏格；见文件头第 3 条纪律）。 */
  | 'event'

export interface TrajectoryCell {
  kind: TrajectoryCellKind
  fromSeq: number
  toSeq: number
  /** 关联标识（toolCallId / 审批 id / 待发项 id / 反馈 id）——**指针**，用于把格与事件对上，不是正文。 */
  ref?: string
  /**
   * 这一行的**单行短摘要**（呈现用，`shortLabel` 归一：换行压空格 + 截断）。
   * 为什么加它：对齐 dsh 的轨迹表——它的每行都带内容（`TrajectoryTable.module.css` 的 `td` 是
   * `white-space:nowrap` + `text-overflow:ellipsis`），我们此前只有 kind/seq，行是空的，
   * 「一眼看出这轮干了什么」这个用途落不了地。**它不是第二真相**：只是事件的摘录，
   * 随投影一起丢弃/重算（决策 2），也不参与任何判定。
   */
  label?: string
  /**
   * 这一格**起点事件的时间戳**（ISO，逐字来自事件，不另取时钟）。
   * 为什么加它：导轨的**时长/时间/实际**三种投影都要时间（spec/web-ui.md 决策 53），
   * 而此前投影里一个时间字段都没有 ⇒ 只能画序投影（dsh 有四种：sequence/duration/time/actual）。
   * 缺 ts（老事件/解析不了）的行**不进**时间轴（dsh 的 `cellRange` 返回 null 时同样跳过），
   * 但序投影照旧包含它们（不漏格那条纪律不变）。
   */
  ts?: string
  /**
   * 这一格的**实测时长**（ms）。**只在测得到时给**：
   * · 工具格 = `tool/call` → `tool/result` 的时间差；
   * · 助手格 = 上一条事件 → 这条 assistant 的墙钟跨度（那就是这次请求的耗时）。
   * 测不到就不给（前端把它们画成最小宽度的标记，而不是编一个时长）。
   */
  durationMs?: number
}

/** 摘要长度上限（单行呈现；与 dsh 的 td 截断同口径——够看清是什么，不塞满一行）。 */
export const TRAJECTORY_LABEL_MAX = 160

/** 任意文本 → 单行摘要：空白（含换行/制表）压成单空格，超长截断补省略号。 */
export function shortLabel(text: string, max: number = TRAJECTORY_LABEL_MAX): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, Math.max(0, max - 1))}…` : one
}

/** 一次请求的 token 账，**原样取自** `message/assistant.usage`（不重算、不换算）。 */
export interface TrajectoryUsage {
  /** provider 回的 prompt tokens（**含**缓存命中部分；本仓不在这里减，减了就是第二份算法）。 */
  promptTokens: number
  completionTokens: number
  /** 缓存命中 token：provider 没回就不出现（不是 0）。 */
  cachedTokens?: number
  /** 思维链占用的输出 token（含在 completionTokens 内）：provider 没回就不出现。 */
  reasoningTokens?: number
}

/**
 * 一步：一次 assistant 产物 + 它触发的工具往返（工具调用格会延展到它的结果）。
 *
 * 用量/模型/请求时长挂在**步**上（= 一次请求的落点，对齐 dsh 的「请求行」）：
 * 摊到每个文本格会让一次请求的账在页面上重复出现好几遍。
 */
export interface TrajectoryStep {
  fromSeq: number
  toSeq: number
  cells: TrajectoryCell[]
  /** 这次请求的 token 账：日志有就原样给，没有就不出现（老日志/旁路调用都没这键）。 */
  usage?: TrajectoryUsage
  /** 这次请求实际用的模型（`message/assistant.model`，观测值，不是会话设置）。 */
  model?: string
  /**
   * 这次请求的墙钟耗时：**优先**取日志里的 `durationMs`（真实请求耗时，不含工具执行）；
   * 老日志没有该字段时退回「上一条带 ts 的事件 → 这条 assistant」的差（_口径同格的 durationMs_）；
   * 两者都测不到就不出现。
   */
  durationMs?: number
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
  'prompt/system': 'system', // 这一轮真发出去的 system（决策 49）：**不 skip**——它是那次跑的真实一部分
  'context/injected': 'context', // 注入的上下文块：与 dsh 的 CONTEXT 行同位置（不是兜底的「事件」）
  'subagent/start': 'subagent',
  'subagent/report': 'subagent',
  'workflow/start': 'workflow',
  'workflow/end': 'workflow',
  // 缓存断裂归因（G1-04）：**表态**（不然会落到兜底、把内部类型名印成裸格——自审 L1）。
  // 归为 `event`（诊断事实，同 `prompt/system` 的处理）：它确实是那次跑真实发生的一部分，
  // 但不进对话流；label 走 `labelOfEvent`，取不到字段时退回类型名——这里给它一句人话。
  'prompt/cache-break': 'event',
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

  const cellOf = (event: SessionEvent, kind: TrajectoryCellKind, ref?: string, label?: string): TrajectoryCell => ({
    kind,
    fromSeq: event.seq,
    toSeq: event.seq,
    ...(ref !== undefined ? { ref } : {}),
    ...(label !== undefined && label !== '' ? { label } : {}),
    ...(typeof event.ts === 'string' && event.ts !== '' ? { ts: event.ts } : {}),
  })
  /** 上一条**带 ts** 的事件（算助手格墙钟跨度用；解析不了的跳过）。 */
  let prevTs: string | undefined
  const msBetween = (from: string | undefined, to: string | undefined): number | undefined => {
    if (from === undefined || to === undefined) return undefined
    const a = Date.parse(from), b = Date.parse(to)
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return undefined
    return b - a
  }

  /**
   * 事件 → 行摘要（**各 kind 取各自最能说明问题的那一小段**，逐条对着 dsh 的轨迹行形态）：
   * 用户/助手取正文；工具调用取「工具名 + 入参 JSON」（dsh 的 TOOL 行就是 `bash {"command":…}`）；
   * 元数据事件取它最显眼的一个字符串字段（objective/status/query…），取不到就退回事件类型本身。
   */
  const labelOfEvent = (event: SessionEvent): string | undefined => {
    const e = event as unknown as Record<string, unknown>
    if (event.type === 'message/user') return shortLabel(String(e.content ?? ''))
    if (event.type === 'message/assistant') {
      const parts = Array.isArray(e.content) ? (e.content as { type?: string; text?: string }[]) : []
      const text = parts.filter((p) => p.type === 'text').map((p) => String(p.text ?? '')).join(' ')
      return text.trim() === '' ? undefined : shortLabel(text)
    }
    // 缓存断裂归因（G1-04）：字段是 `findings`（数组）⇒ 走不到下面那张字符串表，得自己给一句人话，
    // 否则轨迹格里就是一行内部类型名（自审 L1）
    if (event.type === 'prompt/cache-break') {
      const findings = Array.isArray(e.findings) ? (e.findings as { field?: string; detail?: string }[]) : []
      const 名: Record<string, string> = { system: 'system', tools: '工具清单', 'tool-schema': '工具 schema', model: '模型', 'history-rewritten': '历史重写' }
      const 要点 = findings.map((f) => `${名[f.field ?? ''] ?? f.field ?? '?'}${f.detail === undefined ? '' : `(${f.detail})`}`).join('、')
      return 要点 === '' ? '缓存断裂' : `缓存断裂：${要点}`
    }
    // 权限档切换：一行说清切到哪档（内部类型名对读者没信息量）
    if (event.type === 'policy/profile') {
      const by = e.by === 'agent' ? 'agent' : '用户'
      return shortLabel(`${by}切到权限档 ${String(e.profile ?? '?')}`)
    }
    // 一批并发调用：说清几个（批次 id 本身在指纹里，不进账本）
    if (event.type === 'tool/batch') {
      const ids = Array.isArray(e.toolCallIds) ? e.toolCallIds.length : 0
      return shortLabel(`并发批次 ${String(ids)} 个调用`)
    }
    // 上下文水位上报：一行说出「这一请求实测多少 tok、窗口多大」（测不到的字段不写）。
    // **两个 token 数是两把尺子**（issue #43）：`tokens` 是整请求（含静态 system + 工具定义），
    // `historyTokens` 才是与阈值比的那一个。只写前者会让读者拿它去比阈值 ⇒ 并排写、各自带标签。
    if (event.type === 'context/report') {
      const tokens = typeof e.tokens === 'number' ? e.tokens.toLocaleString('en-US') : '?'
      const 历史 = typeof e.historyTokens === 'number' ? ` / 历史 ${e.historyTokens.toLocaleString('en-US')}` : ''
      const window = typeof e.window === 'number' ? `（窗口 ${e.window.toLocaleString('en-US')}）` : ''
      return shortLabel(`上下文水位 ${tokens}${历史} tok${window}`)
    }
    // 记忆抽取：入账/拒绝各几条（拒绝理由在原始 JSON 里，账本只给计数）
    if (event.type === 'memory/extract') {
      const admitted = Array.isArray(e.admitted) ? e.admitted.length : 0
      const rejected = Array.isArray(e.rejected) ? e.rejected.length : 0
      return shortLabel(`记忆抽取：入账 ${String(admitted)} 条 / 拒绝 ${String(rejected)} 条`)
    }
    for (const key of ['objective', 'content', 'query', 'text', 'reason', 'name', 'title', 'status', 'path', 'command']) {
      const value = e[key]
      if (typeof value === 'string' && value.trim() !== '') return shortLabel(value)
    }
    return event.type
  }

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
    // **prevTs 只在这一个地方前进**（2026-09-18：第一版散在几个分支里，而元数据事件走的是
    // `META_KINDS` 那条 `continue` ⇒ 它们的 ts 没进链，助手格的墙钟跨度就算不出来）。
    // 放在 skip 判定**之前**：被 skip 的事件也是日志里真实的一条（会话创建、流式分片都有 ts）。
    const 上一条ts = prevTs
    if (typeof event.ts === 'string' && event.ts !== '') prevTs = event.ts
    if (SKIP_TYPES.has(event.type)) continue
    // team 事件带 teamId 路由，但轨迹只关心「这一轮发生了什么」——归到 team 格即可（不按队伍过滤：
    // 过滤是 fold 的职责，轨迹是呈现，漏掉别的队伍的事件反而会让人看不见发生过什么）。
    if (event.type.startsWith('team/')) {
      addToTurn(cellOf(event, 'team', refOf(event), labelOfEvent(event)))
      continue
    }
    const meta = META_KINDS[event.type]
    if (meta !== undefined) {
      addToTurn(cellOf(event, meta, refOf(event), labelOfEvent(event)))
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
      addToTurn(cellOf(event, 'user', undefined, labelOfEvent(event)))
      continue
    }
    if (event.type === 'message/assistant') {
      // 一次 assistant 产物 = 一步；文本块与工具调用块各自成格（工具调用格等它的结果来延展）
      if (turn === undefined) turn = { fromSeq: event.seq, toSeq: event.seq, cells: [], steps: [] }
      if (turn !== undefined && turns[turns.length - 1] !== turn) turns.push(turn)
      step = { fromSeq: event.seq, toSeq: event.seq, cells: [] }
      // 请求行的事实（2026-11-04）：用量原样搬、模型原样记、时长优先用日志实测
      if (event.usage !== undefined) {
        step.usage = {
          promptTokens: event.usage.promptTokens,
          completionTokens: event.usage.completionTokens,
          ...(event.usage.cachedTokens === undefined ? {} : { cachedTokens: event.usage.cachedTokens }),
          ...(event.usage.reasoningTokens === undefined ? {} : { reasoningTokens: event.usage.reasoningTokens }),
        }
      }
      if (event.model !== undefined) step.model = event.model
      const 请求耗时 = event.durationMs ?? msBetween(上一条ts, event.ts)
      if (请求耗时 !== undefined) step.durationMs = 请求耗时
      turn.steps.push(step)
      turn.toSeq = event.seq
      for (const part of event.content) {
        if (part.type === 'text') {
          const cell = cellOf(event, 'assistant-text', undefined, shortLabel(part.text))
          // 助手格时长：**优先**用日志里的请求实测 `durationMs`（真实请求墙钟，不含工具执行）；
          // 老日志没有该字段时退回「上一条带 ts 的事件 → 这条 assistant」的差（测不到就不给）。
          const ms = event.durationMs ?? msBetween(上一条ts, event.ts)
          if (ms !== undefined) cell.durationMs = ms
          step.cells.push(cell)
        } else if (part.type === 'tool-call') {
          const cell = cellOf(event, 'tool-call', part.toolCallId, shortLabel(`${part.toolName} ${JSON.stringify(part.input ?? {})}`))
          step.cells.push(cell)
          callCells.set(part.toolCallId, cell)
        }
        // 思维链分片**不占格**（spec/llm-transport.md 演进3）：它是那一轮的推理，不是独立步骤
      }
      continue
    }
    if (event.type === 'tool/result') {
      const cell = callCells.get(event.toolCallId)
      if (cell !== undefined) {
        cell.toSeq = event.seq // 延展到结果：「含成败」而**不复制**结果正文
        // 工具格的**实测时长** = 调用 → 结果（导轨的时长投影要它；测不到就不给）
        const ms = msBetween(cell.ts, event.ts)
        if (ms !== undefined) cell.durationMs = ms
      }
      else addToStep(cellOf(event, 'tool-call', event.toolCallId, event.toolCallId)) // 无对应调用（不该发生）：仍然留格，不漏
      if (step !== undefined) step.toSeq = event.seq
      else if (turn !== undefined) turn.toSeq = event.seq
      continue
    }
    addToTurn(cellOf(event, 'event', refOf(event), labelOfEvent(event)))
  }
  return { preamble, turns }
}
