/**
 * Compaction 触发原语（spec/compaction.md 决策 3）：规则摘要 + append compaction/summary 事件。
 * 摘要用确定性规则生成（不依赖 LLM）——保留会话骨架；触发策略（谁调、何时）是调用方职责。
 */
import type { EventLog } from './event-log.ts'
import { appendEventLocked } from './event-log.ts'
import { readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { isDeniedToolResult } from '../agent/denial.ts'
import { EDIT, MULTIEDIT, READ_FILE, WRITE_FILE, 规范工具名 } from '../agent/tools/names.ts'
import { isWithinDir } from '../agent/bash-escape.ts'
import { foldEvent, type FoldedSession } from './fold.ts'
import { foldToLlmMessages } from '../agent/to-llm.ts'
import { estimateMessagesTokens, estimateTokens } from './context-budget.ts'
import { estimateReclaim, prefixCacheCold, reclaimCooldown, shouldCommitReclaim, SERVER_CACHE_WINDOW_MS, type ReclaimCommitReason, type ReclaimEstimate, type ReclaimSkipReason } from './reclaim-gate.ts'
import { pruneLongToolResults } from './prune-tools.ts'
import { sinceLastAssistantMs } from '../agent/cache-break.ts'
import { FOLDED_NOTE_MARK, SUMMARY_PREFIX } from './summary-mark.ts'
import type { SessionEvent } from './event/schema.ts'
import type { WarnSink } from './storage/side-channel.ts'

// ---------------------------------------------------------------------------
// 压缩后重注（`spec/compaction.md` 演进：P0-2「谁重新注入 / 谁不重新注入」的显式清单）
//
// 压缩会 `toolCalls.delete(shadowed)` + `messages` 替换 ⇒ 模型**丢掉它刚读过的文件正文**。
// 上游（claudecode `compact.ts` 全量路径）的对策是重建附件：最近读文件 ≤5 个 / 总 50k token /
// 每文件 5k token，再加 skill 附件与工具 delta 重新宣告；而**故意不重注** skill_listing
// （`postCompactCleanup.ts:70-74` 原话：重新注入整份 skill 列表 ~4K token 纯属 cache_creation，
// 且模型手里仍有 SkillTool schema）。
//
// **本仓的取舍**（三条，都已落进本节与 spec）：
// ①**只重注「文件正文」这一类**——它是唯一「丢了就得重新花 token 读回来」的东西；goal/plan/todos/profile
//   由 fold 自有字段跨压缩存活，动态 context 块有逐字去重自愈（`request-step.ts` 的去重注释 + 判据），
//   两者**本就不需要重注**（重注它们等于造第二份真相）。
// ②**数值不照抄**：上游是 token 口径且面向「把正文基本塞回去」；本仓无 tokenizer，且重注的目的是
//   **让模型认出这些文件、不必立刻重读**（要看全文它自己有 read）⇒ 按本仓字符口径收紧。
// ③**失败/超限如实记账**（`attachmentsSkipped`），绝不静默丢——模型看不到就得知道为什么。
// ---------------------------------------------------------------------------

/** 最多重注几个文件（对齐上游 ≤5）。 */
export const REINJECT_MAX_FILES = 5
/**
 * 单文件重注上限（字符）。取 8k（≈2k token，按本仓 `chars ≈ 4 × tokens` 的既有估算口径）——
 * 比上游的 5k token 保守：重注是「认出文件」，不是「还原全文」。
 */
export const REINJECT_MAX_PER_FILE_CHARS = 8_000
/** 重注总量上限（字符）。40k ≈ 10k token，仍低于本仓单条工具结果的 50k 字符预算（不喧宾夺主）。 */
export const REINJECT_MAX_TOTAL_CHARS = 40_000

/** 会「读过/改过文件」的工具（重注候选来源）。名字走 `names.ts` 单一来源。 */
const FILE_TOOL_NAMES = new Set([READ_FILE, WRITE_FILE, EDIT, MULTIEDIT])

export interface CompactionAttachment {
  path: string
  content: string
  truncated: boolean
}

/** 从工具 input 取文件路径（read/write/edit 用 `path`；multiedit 用 `paths` 数组）。 */
function pathsOfInput(input: unknown): string[] {
  if (input === null || typeof input !== 'object') return []
  const rec = input as Record<string, unknown>
  const out: string[] = []
  if (typeof rec.path === 'string' && rec.path !== '') out.push(rec.path)
  if (Array.isArray(rec.paths)) {
    for (const p of rec.paths) if (typeof p === 'string' && p !== '') out.push(p)
  }
  return out
}

/** 工具结果算「成功」吗：被 policy 拒绝、或带 `{error}` 的结果都不算（issue #51）。 */
function 结果成功(output: unknown): boolean {
  if (isDeniedToolResult(output)) return false
  if (output !== null && typeof output === 'object') {
    const { error } = output as { error?: unknown }
    if (typeof error === 'string') return false
  }
  return true
}

/** 从事件里建「成功结果的 toolCallId 集合」。 */
function 成功调用集合(events: readonly SessionEvent[]): Set<string> {
  const 成功 = new Set<string>()
  for (const e of events) {
    if (e.type === 'tool/result' && 结果成功(e.output)) 成功.add(e.toolCallId)
  }
  return 成功
}

/**
 * 最近被读过/改过的文件路径（新 → 旧，去重，最多 `limit` 个）。
 *
 * 来源是**日志里的 assistant tool-call**，不是进程内 readSet——压缩后那些 tool result 被遮蔽了，
 * 但「模型当时碰过哪些文件」是日志事实，故重放可复算（原则①：投影是日志的函数）。
 */
export function recentTouchedPaths(log: EventLog, limit = REINJECT_MAX_FILES): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const events = log.snapshot()
  /** **成功结果的 toolCallId 集合**（issue #51）：被 policy 拒绝/执行报错的调用不算「碰过」。 */
  const 成功 = 成功调用集合(events)
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (e === undefined || e.type !== 'message/assistant') continue
    const parts = Array.isArray(e.content) ? (e.content as unknown[]) : []
    for (let j = parts.length - 1; j >= 0; j--) {
      const p = parts[j] as { type?: unknown; toolName?: unknown; input?: unknown } | null
      if (p === null || typeof p !== 'object' || p.type !== 'tool-call') continue
      // 旧名归一：旧会话里的 `read_file`/`write_file` 要照旧算进「最近写过的文件」。
      if (typeof p.toolName !== 'string' || !FILE_TOOL_NAMES.has(规范工具名(p.toolName))) continue
      const 调用id = (p as { toolCallId?: unknown }).toolCallId
      if (typeof 调用id !== 'string' || !成功.has(调用id)) continue
      for (const path of pathsOfInput(p.input)) {
        if (seen.has(path)) continue
        seen.add(path)
        out.push(path)
        if (out.length >= limit) return out
      }
    }
  }
  return out
}

/**
 * 读文件做重注（按预算裁剪）。**任何失败都不让压缩失败**（摘要/压缩不能成为新故障点），
 * 但都进 `skipped` 如实记账。返回顺序与入参一致（新 → 旧）。
 */
export async function buildCompactionAttachments(
  paths: readonly string[],
  /**
   * **可及根**（`spec/compaction.md` 演进 / issue #51）：只重注根内文件；`undefined` = 调用方没给判定依据
   * ⇒ **全部跳过并记账**（fail-closed——压缩路径不能成为绕过读权限的第二条路）。
   */
  cwd?: string,
): Promise<{ attachments: CompactionAttachment[]; skipped: { path: string; reason: string }[] }> {
  const attachments: CompactionAttachment[] = []
  const skipped: { path: string; reason: string }[] = []
  let total = 0
  for (const path of paths) {
    if (cwd === undefined) {
      skipped.push({ path, reason: '未提供可及根（压缩不重注）' })
      continue
    }
    const 绝对 = isAbsolute(path) ? path : resolve(cwd, path)
    if (!isWithinDir(cwd, 绝对)) {
      skipped.push({ path, reason: '路径不在可及根内（策略层拒过的读不该在压缩时重注）' })
      continue
    }
    let text: string
    try {
      text = await readFile(绝对, 'utf8')
    } catch (error) {
      const code = (error as { code?: unknown }).code
      skipped.push({ path, reason: typeof code === 'string' ? code : '读取失败' })
      continue
    }
    if (text.trim() === '') {
      skipped.push({ path, reason: '空文件' })
      continue
    }
    const truncated = text.length > REINJECT_MAX_PER_FILE_CHARS
    const content = truncated ? text.slice(0, REINJECT_MAX_PER_FILE_CHARS) : text
    if (total + content.length > REINJECT_MAX_TOTAL_CHARS) {
      skipped.push({ path, reason: `超出重注总额度（${REINJECT_MAX_TOTAL_CHARS} 字符）` })
      continue
    }
    total += content.length
    attachments.push({ path, content, truncated })
  }
  return { attachments, skipped }
}

/**
 * 把重注渲染成**摘要消息的追加段**（单一来源：fold 与测试都用它，防两处漂移）。
 * 渲染在两处**有意**为：不新增 `source`、不改 `messages` 形态（`[摘要]+保留窗口`）——
 * 那样就不与动态 context 块的「最后一条逐字去重」耦合。
 */
export function renderCompactionAttachments(event: {
  attachments?: readonly CompactionAttachment[]
  attachmentsSkipped?: readonly { path: string; reason: string }[]
}): string {
  const atts = event.attachments ?? []
  const skipped = event.attachmentsSkipped ?? []
  if (atts.length === 0 && skipped.length === 0) return ''
  const body = atts
    .map((a) => `--- ${a.path}${a.truncated ? `（只重注前 ${REINJECT_MAX_PER_FILE_CHARS} 字符）` : ''} ---\n${a.content}`)
    .join('\n')
  const miss = skipped.length > 0 ? `\n（未重注：${skipped.map((s) => `${s.path}（${s.reason}）`).join('；')}）` : ''
  return (
    '\n\n[压缩时重注的文件内容：压缩把它们的正文折掉了，故按预算重新附上——**要看全文自己读**，别凭这段推断]' +
    (body === '' ? '' : `\n${body}`) +
    miss
  )
}

export interface CompactOptions {
  /** 保留最近 N 条原消息（0 = 全折叠只剩摘要）。 */
  keepMessages: number
  /**
   * 保留窗口的 **token 上限**（`G1-53`，叠加在 `keepMessages` 之上，两者取**小**）。
   *
   * 缺省 `undefined` = 不限（纯条数口径，今天的行为）。给了它之后：从最新往旧累加，超预算就停
   * ——**至少保留最新一条**（投影里不能没有「当前这一步」），`keepMessages: 0` 时仍返回 0。
   */
  keepTokens?: number
  /** 显式摘要（缺省用规则生成 / summarize 回调）。 */
  summary?: string
  /**
   * LLM 摘要回调（spec/compaction.md 演进）：调用方注入（request step 用 llm + compact-prompt 模板）。
   * 失败/异常 → 自动回落 ruleSummary（摘要绝不能成为会话新故障点）。summary 显式时优先于 summarize。
   *
   * 返回**字符串**（旧形态）或 `{ summary, usage?, model? }`（2026-10-31）：后者把那次旁路调用的账
   * 带进 `compaction/summary` 事件（`spec/session-event.md` 演进节）。字符串形态**不编造账**。
   */
  summarize?: () => Promise<string | SummarizeResult>
  /**
   * **紧急通道**（spec/compaction.md 演进「回收必须大于重建成本」，G1-32）：撞窗口 400 恢复 / 溢出重试时，
   * 回收地板**放行**——替代方案是 API 直接失败，那时谈「值不值」没意义。用户显式要求的压缩也算。
   * 仍然拦「没变小」的候选（那种提交只会动标记、零收益）。
   */
  force?: boolean
  /**
   * 冷却门槛（token）：拒绝之后，历史至少又长了这么多才值得**再付一次摘要调用**。
   * 缺省 `RECLAIM_COOLDOWN_GROWTH_TOKENS`（= 绝对地板）；判据用小值注入。
   */
  cooldownGrowthTokens?: number
  /**
   * **可及根**（issue #51）：压缩重注只读这个根内的文件（工作区边界，与 policy 的 `cwd` 同源）。
   * 不传 ⇒ 不重注（fail-closed）；调用方（request-step / overflow step）从 `ctx.workspace.cwd` 给。
   */
  cwd?: string
  /**
   * 降级**出声**的出口（`G1-43`）：LLM 摘要不可用（抛错 / 返回空）而回落规则摘要时调一次。
   * 缺省 `console.warn`；判据注入以做确定性断言。**正常路径（没给 `summarize`）不出声**——否则噪音淹没真信号。
   */
  warn?: WarnSink
}

/** LLM 摘要回调的**带账**形态（2026-10-31）：`usage`/`model` 原样落进 `compaction/summary`。 */
export interface SummarizeResult {
  summary: string
  /** provider 回的账；未回则不写（「没拿到」≠「用了 0」）。 */
  usage?: import('../llm/client.ts').LlmUsage
  /** 实际用的模型（`servedModel`，fallback 可能换掉它）——成本归因要用。 */
  model?: string
}

/** 摘要降级出声的标记（唯一；判据按它认）。 */
export const COMPACTION_WARN_MARK = '[压缩]'

/** 摘要降级的**唯一**出声出口：`[压缩] 摘要降级：<原因>`。 */
export function warnSummaryDegraded(reason: string, warn: WarnSink = console.warn): void {
  warn(`${COMPACTION_WARN_MARK} 摘要降级：${reason}`)
}

/** 一次压缩的结果（**给调用方决策用**：没提交就别再重建/别再压）。 */
export interface CompactVerdict {
  /** 候选是否替换了历史（false = 原样保留，等下个边界）。 */
  committed: boolean
  reason: ReclaimSkipReason | ReclaimCommitReason
  estimate: ReclaimEstimate
}

/** 规则摘要的字符上限。被折叠的可能是几万 token，800 字（≈400 token）已经是「极小」那档。 */
export const RULE_SUMMARY_MAX_CHARS = 800

/**
 * 规则摘要里**单条消息**的字符上限（`G-2`）。
 *
 * 此前「首尾各半」只作用在**拼完之后**，于是一条 700 字的长消息会被整体腰斩：头 399 只覆盖它
 * 的前半，而那条消息里「后来才说清的关键信息」落在后半 ⇒ **单条内部**就丢了（2026-11-03 的
 * 演示：暗号埋在第一轮 720 字提问的末尾，压完摘要里没有）。现在先把每条压到 240 字（首尾各半），
 * 再拼、再按需整体截断 —— 中后段信息因此能在第一层活下来。
 *
 * 为什么不提高总预算：多留一个字就是拿保留窗口的 token 换召回率，那是另一笔账（`spec/compaction.md`）。
 */
export const RULE_SUMMARY_PER_MESSAGE_CHARS = 240

/**
 * 条数超过此值时，摘要改**均匀采样**而不是「头尾各半」（`G-2`）。
 *
 * 「头尾各半」的盲区在两头：它保住的开头和结尾，中间那几十条**整条消失**（不是被截短，是完全
 * 不可见）。消息条数一多，摘要就退化成「最早的几句 + 最近的几句」，中间聊过什么无声无息。
 * 采样让每条都有名额，代价是每条更短 —— 这正是「主题级线索」要的：宁可每条只留一句，也要知道
 * 中间聊过哪些事。阈值 8 取自「800 字 ÷ 每条 ~100 字」，再少就退化成原来的头尾截断。
 */
export const RULE_SUMMARY_SAMPLE_WHEN_MORE_THAN = 8

/** 单条压条：超上限取首尾各半（关键信息常在开头点题、末尾收口）。 */
function 压单条(文本: string, 上限: number): string {
  if (文本.length <= 上限) return 文本
  const 半 = Math.floor((上限 - 1) / 2)
  return `${文本.slice(0, 半)}…${文本.slice(-半)}`
}

/** 在 `parts` 上均匀取 `目标条数` 个下标（含首尾），保持原顺序。 */
function 均匀取样(parts: readonly string[], 目标条数: number): string[] {
  const M = parts.length
  if (M <= 目标条数) return [...parts]
  const 取 = new Set<number>()
  for (let i = 0; i < 目标条数; i += 1) {
    取.add(Math.round((i * (M - 1)) / (目标条数 - 1)))
  }
  return [...取].sort((a, b) => a - b).map((i) => parts[i] as string)
}

/**
 * 规则摘要：把**真人对话**压成一段确定性的短文本（不依赖 LLM）。
 *
 * **2026-10-21 修掉三个叠加缺陷** —— 真实会话里 6/6 次压缩全部产出噪音（`summarySource: 'rule'`），
 * 实测摘要长这样：`assistant: [前文摘要] assistant: [前文摘要] user: 你好 | user: [context:date] 当前日期…`
 * —— 一次真对话都没进去：
 *  ① **排除动态上下文块**（`source: 'context'`）：`[context:date]` / `[context:skill]` 这类块每轮重复、
 *     体积大，它们**不是用户说的话**。此前不看 `source`，于是首条 context 块把整个预算吃掉。
 *  ② **首尾各取一半**，不是只取头部：最早那条往往最不相关，而最近说过的话通常最相关
 *     （原先 `slice(0, 200)` 正好只保留最不相关的部分）。
 *  ③ **上一条摘要不再嵌套**：`[前文摘要] X` 会被识别、剥掉前缀后并入，否则每压一次多一层
 *     `assistant: [前文摘要] assistant: [前文摘要] …`（实测到三层）。
 *
 * 仍不做（`spec/compaction.md` 边界）：不做「保真核验」（压缩前后等价性检查在此处无从定义），
 * 不做语义摘要（那是 LLM 那条路，见 `options.summarize`）。
 */
/**
 * 剥掉摘要消息尾部的**压缩边界指路**（`P1-30`，标记定义见 `summary-mark.ts`）。
 *
 * 那一行是 fold 拼给模型看的路标（「折叠了 N 条、原文在哪」），**不是摘要正文**。
 * 不剥的话每压一次摘要就多一句「本次折叠了 N 条」，噪音逐层累积（与 ③ 修掉的
 * `[前文摘要]` 嵌套是同一类失败形态）。
 */
function 剥掉折叠边界(正文: string): string {
  const at = 正文.indexOf(FOLDED_NOTE_MARK)
  return (at < 0 ? 正文 : 正文.slice(0, at)).trim()
}

export function ruleSummary(
  messages: readonly { role: string; content: unknown; source?: string }[],
): string {
  const 旧摘要: string[] = []
  const parts: string[] = []
  for (const m of messages) {
    if (m.source === 'context') continue // ①
    if (m.role === 'assistant' && typeof m.content === 'object' && m.content !== null) {
      const text = (m.content as { type: string; text?: string }[])
        .filter((p) => p.type === 'text' && p.text)
        .map((p) => p.text)
        .join(' ')
      if (!text) continue
      // ③ 上一条摘要（`fold` 拼的 `[前文摘要] …`）：剥前缀并入，不重复嵌套
      if (text.startsWith(SUMMARY_PREFIX)) {
        const 正文 = 剥掉折叠边界(text.slice(SUMMARY_PREFIX.length).trim())
        if (正文 !== '') 旧摘要.push(正文)
        continue
      }
      parts.push(`assistant: ${text}`)
    } else if (m.role === 'user' && typeof m.content === 'string') {
      parts.push(`user: ${m.content}`)
    }
  }
  const 新 = parts.join(' | ')
  const 全 = [...旧摘要, ...(新 === '' ? [] : [新])].join(' | ')
  if (全.length <= RULE_SUMMARY_MAX_CHARS) return 全
  // ② 单条先压：拼完再整体截会把一条长消息腰斩，关键信息落在它后半就丢了（`G-2`）
  const 压过 = parts.map((p) => 压单条(p, RULE_SUMMARY_PER_MESSAGE_CHARS))
  const 压后 = [...旧摘要, ...压过].join(' | ')
  if (压后.length <= RULE_SUMMARY_MAX_CHARS) return 压后
  // `G-2` 条数过多时「头尾各半」只保得住两端，中间那些**整条**消失 ⇒ 改均匀采样，每条都留名额
  if (压过.length > RULE_SUMMARY_SAMPLE_WHEN_MORE_THAN) {
    const 每条 =
      Math.floor(RULE_SUMMARY_MAX_CHARS / RULE_SUMMARY_SAMPLE_WHEN_MORE_THAN) - ' | '.length
    return 均匀取样(压过, RULE_SUMMARY_SAMPLE_WHEN_MORE_THAN)
      .map((p) => 压单条(p, 每条))
      .join(' | ')
  }
  const 半 = Math.floor((RULE_SUMMARY_MAX_CHARS - 1) / 2)
  return `${压后.slice(0, 半)}…${压后.slice(-半)}…` // ②
}

/**
 * **保留窗口的长度**（`G1-53`）：条数上限与 token 预算**两者取小**。
 *
 * 为什么要有 token 这一维：`keepMessages = 40` 是**条数**口径，而 40 条里可能塞着一条巨大的
 * tool result（`read` 全文 / 一次 build 日志）⇒ **压完仍在阈值之上**：摘要那次调用付了钱、
 * 历史头被重写（暖前缀炸了），问题却没解决。从最新往旧累加到预算为止，正好把这种「一条顶一屏」的
 * 尾巴挡在保留窗口之外（它仍在**摘要**里，不是无声丢失）。
 *
 * 两条边界：① **至少保留最新一条**（除非 `keepMessages === 0` 这个显式「全折叠」口径）——
 * 投影里不能没有「当前这一步」；② 单条就超预算时，保留的就是它（宁可超，也不让当前步消失）。
 */
export function 保留条数(
  /** 逐条的代价（token）——**由调用方算**：一条 assistant 消息的代价还包括它那些 tool result 的正文
   *  （工具结果在 fold 态里挂在 `toolCalls` 上，不在 `messages` 里 —— 只量 `messages` 会漏掉「一条大
   *   tool result 把窗口顶满」这个**正是本条要修**的情形）。 */
  每条代价: readonly number[],
  keepMessages: number,
  keepTokens?: number,
): number {
  if (keepMessages === 0) return 0
  const 上限 = Math.min(keepMessages, 每条代价.length)
  if (keepTokens === undefined || keepTokens <= 0) return 上限
  let 条数 = 0
  let 累计 = 0
  for (let i = 每条代价.length - 1; i >= 0 && 条数 < 上限; i -= 1) {
    const t = 每条代价[i] ?? 0
    if (条数 > 0 && 累计 + t > keepTokens) break
    累计 += t
    条数 += 1
  }
  return 条数
}

/** 逐条的代价：消息本体 + 它那些 tool result 的正文（工具结果挂在 `toolCalls` 上，不是独立消息）。 */
function 每条代价(log: EventLog): number[] {
  const state = log.state
  return state.messages.map((m) => {
    let 合计 = estimateMessagesTokens([m as Parameters<typeof estimateMessagesTokens>[0][number]])
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      for (const p of m.content as { type: string; toolCallId?: string }[]) {
        if (p.type !== 'tool-call' || p.toolCallId === undefined) continue
        const call = state.toolCalls.get(p.toolCallId)
        if (call?.output !== undefined) 合计 += estimateTokens(JSON.stringify(call.output).length)
      }
    }
    return 合计
  })
}

/** 被遮蔽的 tool result id：messages 里 tool-call 块对应、将不被保留的 id。 */
function shadowedToolIds(log: EventLog, keepMessages: number): string[] {
  const messages = log.state.messages
  const keptFrom = keepMessages === 0 ? messages.length : messages.length - keepMessages
  const ids: string[] = []
  for (let i = 0; i < keptFrom; i++) {
    const m = messages[i]
    if (m && m.role === 'assistant' && typeof m.content === 'object' && m.content !== null) {
      for (const p of m.content as { type: string; toolCallId?: string }[]) {
        if (p.type === 'tool-call' && p.toolCallId) ids.push(p.toolCallId)
      }
    }
  }
  return ids
}

/**
 * 触发一次 compaction：**先过 reclaim 闸，再** append compaction/summary 事件（折叠旧历史 + 保留窗口）。
 *
 * **为什么"先算候选再决定"**（G1-32）：压缩的收益是"少带点历史"，成本是"历史头一改、热前缀缓存全失效"。
 * 收益小于成本时提交 = 花钱买负收益（Tianshu 实测：回收 617 token 却炸掉 20 万 token 暖前缀）。
 * 候选的投影**复用真 fold**（`foldEvent` 干跑在浅拷贝上）——不另写一份"压缩后会变成什么样"的推演，
 * 那种推演必然与 fold 漂移，而 fold 才是真相。
 */
export async function compactSession(log: EventLog, options: CompactOptions): Promise<CompactVerdict> {
  const sessionId = log.state.sessionId
  if (!sessionId) throw new Error('compact: 日志无 sessionId')
  /**
   * **跨轮冷却**（`spec/compaction.md` 演进；工作流② 自审后续「拒绝无跨轮冷却」）：
   * 摘要那次调用是**在闸之前**付的（候选要先产出才能估回收量）⇒ 拒了之后每轮再试就是每轮白烧。
   * 所以这道检查必须在**调 `summarize` 之前**——判据就钉这一点（冷却期间摘要函数**零调用**）。
   * 数据来自上一条 `compaction/reclaim`（裁决留痕那一笔正好在这里兑现），不引新状态。
   */
  /**
   * **分级回收**（`P0-4`）：先试零 LLM 成本的裁剪——旧巨型 tool result 裁成「头 + 尾 + 标记」。
   * 提交了就**本轮不摘要**（调用方会重建投影；若还不够，下一轮进来时候选已空，自然走摘要）。
   * 放在冷却检查**之前**：冷却管的是「摘要那次调用白烧」，裁剪没有这个成本。
   */
  const 裁剪 = await pruneLongToolResults(log, { ...(options.force === true ? { force: true } : {}) })
  if (裁剪.committed) return { committed: true, reason: 裁剪.reason, estimate: 裁剪.estimate }
  /**
   * **保留窗口里的超长结果也裁**（`P1-e`，spec/compaction.md 演进）。第一轮保护了最近一条 assistant
   * 的调用（当前这一步要完整），可压缩后的保留窗口往往正是这一步——一条 40k 的 `read` 留在窗口里，
   * 摘要压完投影仍然巨大（`保留条数` 的「单条就超预算时保留的就是它」会把它原样留下）。
   * 第二轮允许裁最近一步的长结果（头 + 尾 + 可回查标记，tool-call / result 配对不变 ⇒ 协议自证仍过）；
   * 够用就不发摘要（与第一轮同一条纪律）。零 LLM 成本，没裁成也一个事件都不写。
   */
  const 窗口裁剪 = await pruneLongToolResults(log, {
    ...(options.force === true ? { force: true } : {}),
    protectLatest: false,
  })
  if (窗口裁剪.committed) return { committed: true, reason: 窗口裁剪.reason, estimate: 窗口裁剪.estimate }

  const beforeMessages = foldToLlmMessages(log.state)
  const beforeTokens = estimateMessagesTokens(beforeMessages)
  const 上次裁决 = [...log.snapshot()].reverse().find((e) => e.type === 'compaction/reclaim')
  const 冷却 = reclaimCooldown({
    last: 上次裁决 === undefined ? undefined : { committed: 上次裁决.committed, beforeTokens: 上次裁决.beforeTokens, seq: 上次裁决.seq },
    currentTokens: beforeTokens,
    ...(options.cooldownGrowthTokens !== undefined ? { growthTokens: options.cooldownGrowthTokens } : {}),
    ...(options.force === true ? { force: true } : {}),
  })
  if (冷却.cooling) {
    await appendEventLocked(log, {
      sessionId,
      ts: new Date().toISOString(),
      type: 'compaction/reclaim',
      ignorable: true,
      committed: false,
      reason: 'cooling-down',
      // 这一档**没有候选**：数字字段记的是**当时的历史规模**（before === after），不是候选估算。
      beforeTokens,
      afterTokens: beforeTokens,
      reclaimedTokens: 0,
      reclaimRatio: 0,
      changed: false,
      coolingUntilTokens: 冷却.untilTokens,
    } as SessionEvent)
    return { committed: false, reason: 'cooling-down', estimate: estimateReclaim(beforeTokens, beforeTokens, false) }
  }

  let summary = options.summary
  /**
   * 摘要来源（`G1-43` 降级路径主动披露）：`explicit`（调用方给的）> `llm`（LLM 产出的）> `rule`（规则兜底）。
   * 口径与下面的控制流**逐字对齐**：显式**非空**才算 explicit；显式空串仍按原来的路走规则兜底（落 `rule`）。
   */
  let summarySource: 'explicit' | 'llm' | 'rule' | 'rule-degraded' = summary !== undefined && summary !== '' ? 'explicit' : 'rule'
  /** 摘要那次旁路调用的账（2026-10-31）：只有 LLM 摘要成功且调用方带回来时才有——不编造。 */
  let 摘要账: SummarizeResult['usage']
  let 摘要模型: string | undefined
  if (summary === undefined) {
    if (options.summarize) {
      try {
        const 原始 = await options.summarize()
        const 产出 = typeof 原始 === 'string' ? 原始 : 原始?.summary
        摘要账 = typeof 原始 === 'string' ? undefined : 原始?.usage
        摘要模型 = typeof 原始 === 'string' ? undefined : 原始?.model
        if (产出 === undefined || 产出 === '') {
          // 「返回空」不是可用摘要：一样回落规则兜底，且**一样要出声**（否则与「成功但摘要很短」分不开）
          summarySource = 'rule-degraded'
          warnSummaryDegraded('LLM 摘要返回空，已用规则摘要兜底', options.warn)
        } else {
          summary = 产出
          summarySource = 'llm'
        }
      } catch (error) {
        // 摘要失败回落规则摘要——摘要不成为新故障点（**但也绝不静默**：降级必须留痕）
        summarySource = 'rule-degraded'
        warnSummaryDegraded(error instanceof Error ? error.message : String(error), options.warn)
      }
    }
    if (summary === undefined || summary === '') summary = ruleSummary(log.state.messages)
  }

  // 重注：最近被读过/改过的文件正文（清单与预算见本节头注释）。读失败只记账、不影响压缩本身。
  const { attachments, skipped } = await buildCompactionAttachments(recentTouchedPaths(log), options.cwd)

  const 保留数 = 保留条数(每条代价(log), options.keepMessages, options.keepTokens)

  const event = {
    sessionId,
    ts: new Date().toISOString(),
    type: 'compaction/summary' as const,
    summary,
    summarySource,
    // 保留窗口长度**在这里定稿**（`G1-53`）：条数上限与 token 预算取小，落进事件——
    // 于是「压缩后投影长什么样」仍是**事件的纯函数**（fold 不自己重算预算，重放确定性不受估计器变更影响）。
    keepMessages: 保留数,
    shadowedToolCallIds: shadowedToolIds(log, 保留数),
    // 摘要那次 LLM 调用的账（2026-10-31）：规则兜底 / 显式摘要没有这笔，绝不补零
    ...(摘要账 !== undefined ? { usage: 摘要账 } : {}),
    ...(摘要模型 !== undefined ? { model: 摘要模型 } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(skipped.length > 0 ? { attachmentsSkipped: skipped } : {}),
  }

  // 闸：候选（干跑 fold 后的投影）vs 现状（当前投影）——同一套估算器（context-budget）
  // （`beforeMessages`/`beforeTokens` 在冷却检查那一步已经算好，直接复用）
  const 干跑态 = { ...log.state, messages: [...log.state.messages], toolCalls: new Map(log.state.toolCalls) }
  // 干跑只需要事件内容；seq 由提交时的 appendEventLocked 在锁内分配（0 仅占位）。
  const afterMessages = foldToLlmMessages(foldEvent(干跑态, { ...event, seq: 0 } as SessionEvent))
  const estimate = estimateReclaim(
    beforeTokens,
    estimateMessagesTokens(afterMessages),
    // 「变了」= 条数或逐条字节不同（只比引用会把"重建出相同内容"的候选误判成变了）
    beforeMessages.length !== afterMessages.length ||
      beforeMessages.some((m, i) => JSON.stringify(m) !== JSON.stringify(afterMessages[i])),
  )
  // 缓存冷热（G1-57）：**冷**的时候前缀反正要重建 ⇒ 「炸暖前缀」这个代价不存在，只守绝对地板；
  // **热**的时候维持两个地板都要过。间隔从日志末条 assistant 的 `ts` 推（不加新状态）。
  const verdict = shouldCommitReclaim(estimate, {
    force: options.force === true,
    cacheCold: prefixCacheCold(sinceLastAssistantMs(log.snapshot(), Date.now()), SERVER_CACHE_WINDOW_MS),
  })
  /**
   * **裁决留痕**（`spec/compaction.md` 演进；工作流② 自审后续「拒绝不可见」）：
   * 此前 `committed/reason/estimate` **只在返回值里**，而生产路径只读 `committed`
   * （`request-step.ts` 的 `if (!verdict.committed) break`）⇒ 产物里看不出「为什么没压、差点多少」。
   * 拒的那一支尤其要紧：它**什么都没发生**，但摘要那次 LLM 调用已经付过钱了。
   *
   * **落点次序是硬要求**：`event`（摘要）的 seq 早先已经分配好，所以在**提交**那一支必须
   * 先落它、再落这条诊断（否则诊断先抢走 seq，摘要事件就会撞号——本笔实测踩过）。
   * `ignorable: true`（纯诊断，不进 fold）——判据钉住「记它不改行为」。
   */
  const 记裁决 = async (): Promise<void> => {
    await appendEventLocked(log, {
      sessionId: log.state.sessionId ?? '',
      ts: new Date().toISOString(),
      type: 'compaction/reclaim',
      ignorable: true,
      committed: verdict.commit,
      reason: verdict.reason,
      beforeTokens: estimate.beforeTokens,
      afterTokens: estimate.afterTokens,
      reclaimedTokens: estimate.reclaimedTokens,
      reclaimRatio: estimate.reclaimRatio,
      changed: estimate.changed,
    })
  }
  if (!verdict.commit) {
    await 记裁决()
    return { committed: false, reason: verdict.reason, estimate }
  }

  await appendEventLocked(log, event)
  await 记裁决()
  return { committed: true, reason: verdict.reason, estimate }
}
