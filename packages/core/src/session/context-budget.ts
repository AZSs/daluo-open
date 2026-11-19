/**
 * 会话上下文预算（spec/compaction.md 演进）：token 估算 + 触发阈值。
 * daluo 无 tokenizer——按字符近似（英文 ~4 字符/token；中文 ~1 字符/token 更密，用 4 字符/token 对中文**低估**）。
 * 低估 → 中文长会话触发压缩偏晚，靠 overflow 400 恢复兜底 + token-estimator 实测自校准（observe 修正比值）。
 * 触发语义对齐上游 autoCompact：effective = contextWindow − min(maxOutput,20k)（给摘要/输出预留），
 * threshold = effective − buffer(13k)。这里 reserveOutputTokens/buffer 可配。
 */
import type { ChatContentPart, ChatMessage } from '../llm/client.ts'
import {
  COMPACTION_KEEP_MESSAGES_MIN,
  COMPACTION_TOKENS_MIN,
  SETTING_COMPACTION_BUFFER_TOKENS,
  SETTING_COMPACTION_KEEP_MESSAGES,
  SETTING_COMPACTION_KEEP_TOKENS,
  SETTING_COMPACTION_LLM_SUMMARY,
  SETTING_COMPACTION_RESERVE_OUTPUT_TOKENS,
} from '../settings/settings.ts'
import type { SessionEvent } from './event/schema.ts'

/**
 * 一个**图像分片**在字符预算里的标称成本（≈1000 token）。
 *
 * 为什么不按 base64 长度算：那张 4MB 图会变成 540 万「字符」⇒ 估算出的 token 把压缩阈值直接炸掉，
 * 每轮都触发压缩。视觉 token 是按**像素**计的，与 base64 长度无关——所以这里只给一个保守标称值。
 * 真 token 账靠 provider 回的 usage 校准（本文件的既有做法）。
 */
export const IMAGE_PART_CHAR_COST = 4_000

/** 字符→token 近似（4 字符/token）。 */
export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4)
}

/** 单条消息内容的字符量（text + tool_calls arguments + tool 结果，粗估）。 */
export function chatMessageChars(m: ChatMessage): number {
  if (m.role === 'user') return contentChars(m.content)
  if (m.role === 'system') return m.content.length
  if (m.role === 'tool') return m.content.length
  // assistant：content + 各 tool_calls arguments（union 收窄后补访问）
  let n = m.content ? m.content.length : 0
  const calls = (m as { tool_calls?: { function: { arguments: string } }[] }).tool_calls ?? []
  for (const tc of calls) n += tc.function.arguments.length
  return n
}

/** 内容块 → 字符量（文本按真长度；图像片按标称成本，见 IMAGE_PART_CHAR_COST）。 */
function contentChars(content: string | ChatContentPart[]): number {
  if (typeof content === 'string') return content.length
  let n = 0
  for (const part of content) n += part.type === 'text' ? part.text.length : IMAGE_PART_CHAR_COST
  return n
}

export function estimateMessagesTokens(messages: readonly ChatMessage[]): number {
  return estimateTokens(messages.reduce((sum, m) => sum + chatMessageChars(m), 0))
}

export interface ContextBudget {
  /** 模型 contextWindow（token）；缺省 128k。 */
  contextWindowTokens?: number
  /** 为模型输出/摘要预留 token（对齐上游 min(maxOutput,20k)）；缺省 20_000。 */
  reserveOutputTokens?: number
  /** 压缩 buffer（对齐上游 AUTOCOMPACT_BUFFER_TOKENS 13k）；缺省 13_000。 */
  bufferTokens?: number
}

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000

/** 压缩后「保留条数」的 env 覆盖（≥3 的整数）——这是**压缩策略**，不是模型属性，故留产品缺省 + env。 */
export const SESSION_KEEP_MESSAGES_ENV = 'DALUO_SESSION_KEEP_MESSAGES'

/**
 * 压缩后「保留窗口」的 **token 上限** env 覆盖（正整数）——`G1-53`。
 *
 * 为什么光有「条数」不够：`keepMessages = 40` 是**条数**口径，而 40 条里可能塞着一条**巨大的**
 * tool result（`read_file` 全文 / 一次 build 日志）⇒ 「压完仍在阈值之上」：压缩付了摘要那次调用、
 * 重写了历史头（炸掉暖前缀），却**没解决问题**。token 预算压在条数之上，两者取**小**。
 */
export const SESSION_KEEP_TOKENS_ENV = 'DALUO_SESSION_KEEP_TOKENS'

/**
 * 阈值公式里那两笔扣减的 env 覆盖（`P1-29` 的「阈值可配」那半，2026-10-21）。
 *
 * **缺陷对象**：`contextThresholdTokens` 一直是 `window − reserve(20k) − buffer(13k)`，两笔扣减
 * **都可配**（`ContextBudget` 接口有两个字段），但 `sessionCompactBudget` 的返回类型里**没有它们**
 * ——五个产品入口（run / chat / tui / serve / mcp-agent）全走那个函数 ⇒ 产品侧一律写死。
 * 本文件第 6 行那句「这里 reserveOutputTokens/buffer 可配」当时只对库调用方成立。
 *
 * **为什么这不是理论缺口**：两笔扣减是**常数**，窗口却可以是任意值（客户声明，实测声明过 1M）。
 * 于是 `window ≤ 33k` 的模型（本地小模型、声明 16k/32k 的提供方）算出
 * `max(max(w−20k,0)−13k, 0)` = **0** ⇒ `account.tokens > 0` 恒真 ⇒ **每轮都尝试压缩**。
 * 这与 2026-09-15 那次事故（64k 窗口 ⇒ 阈值 31k ⇒ 每轮压）是同一个失败形态，只是更极端：
 * 那次靠抬窗口默认值绕开，而**小窗口模型没有默认值可抬**——除非这两笔能调。
 */
export const SESSION_RESERVE_OUTPUT_ENV = 'DALUO_SESSION_RESERVE_OUTPUT_TOKENS'
export const SESSION_COMPACT_BUFFER_ENV = 'DALUO_SESSION_COMPACT_BUFFER_TOKENS'

/**
 * 自动压缩的**摘要来源**旋钮（`G1-15` 的产品入口；2026-11-19 `P0-3` **改缺省为 LLM 摘要**）。
 *
 * 缺省 `true` ⇒ **LLM 语义摘要**（规则摘要退为**降级路径**：摘要调不动/返回空/超预算时回落，并出声）。
 * 为什么改默认为 LLM（若存对比吸收 `P0-3`）：
 * ① 规则摘要只是 800 字截断——压缩后模型「读不懂自己被压掉了什么」，长任务里会反复重读同一批文件；
 * ② 那次摘要调用**已经进账**（`compaction/summary.usage` → `daluo usage` 的旁路口径），
 *    不再是「用户看不见的调用」；
 * ③ 兜底仍在：失败/空/放不下 ⇒ `rule-degraded` + `[压缩] 摘要降级` 出声，压缩不会成为新故障点。
 *
 * 显式 `=0`（或设置 `compaction.llmSummary: off`）退回规则摘要——**逐轮压缩的部署想省这次调用**时用。
 * 只认 `'1'`/`'0'`/不设；**其它值 fail loud**（旋钮写错不该静默按另一个意思跑）。
 */
export const SESSION_LLM_SUMMARY_ENV = 'DALUO_SESSION_LLM_SUMMARY'

/** `DALUO_SESSION_LLM_SUMMARY` → 布尔（只认 1/0/不设，**不设 = 开**；见常量注释）。 */
function llmSummaryFromEnv(env: Record<string, string | undefined>): boolean {
  const raw = env[SESSION_LLM_SUMMARY_ENV]
  if (raw === undefined || raw === '') return true
  if (raw === '1') return true
  if (raw === '0') return false
  throw new Error(`${SESSION_LLM_SUMMARY_ENV} 非法：'${raw}' —— 只认 '1'（LLM 摘要）/'0'（规则摘要）或不设`)
}

/**
 * 产品缺省的长会话压缩预算——**五个产品入口共用这一份**（spec/compaction.md 演进节）。
 *
 * 为什么要有这个常量：先前 `chat.ts` 与 `server.ts` **各写一份字面量**，而 `run.ts`/`tui.ts`/
 * `mcp-agent.ts` **三处一个都没有**（真跑复核：`grep compact` 三处皆空）。
 *
 * **窗口从哪来（2026-09-15 改判，用户裁定）**：窗口是**模型/提供商属性**，由客户在配置 provider 时声明
 * （`DALUO_LLM_CONTEXT_WINDOW_TOKENS`，见 `llm/env.ts`）；本常量里的 `contextWindowTokens` 只是
 * **未声明时的保守兜底**，取仓库既有的 `DEFAULT_CONTEXT_WINDOW_TOKENS`（128k）——**不是新拍的数**。
 *
 * 为什么不给窗口定产品默认值、替客户猜：猜小就是这次的事故——旧默认 64k 使触发阈值只有
 * `64k − 20k 预留 − 13k buffer = 31k`，而任务工作集一开始就超过它 ⇒ **每轮都压缩**（实测 215 次/200 轮）
 * ⇒ 上一轮读进来的东西下一轮被压掉 ⇒ **91% 的 read_file 是重复读** ⇒ 200 轮跑满预算而**写文件 0 次**；
 * 猜大则可能撞窗口 400。两种错都由客户声明窗口来消除。
 *
 * `keepMessages` 8 → **40**（本次事故一并改）：8 条时模型连任务书都保不住（任务书被重读 21–25 次）。
 * 库入口不设默认（`RunInput.compact` 缺省不压缩）。
 */
export const SESSION_COMPACT_BUDGET: {
  contextWindowTokens: number
  reserveOutputTokens: number
  bufferTokens: number
  keepMessages: number
  keepTokens: number
} = {
  contextWindowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS,
  /** 为输出/摘要预留（对齐上游 `min(maxOutput,20k)`）。可配：见 `SESSION_RESERVE_OUTPUT_ENV`。 */
  reserveOutputTokens: 20_000,
  /** 压缩 buffer（对齐上游 `AUTOCOMPACT_BUFFER_TOKENS`）。可配：见 `SESSION_COMPACT_BUFFER_ENV`。 */
  bufferTokens: 13_000,
  keepMessages: 40,
  /**
   * 保留窗口的 token 上限。**与压缩预算里那笔「预留 20k」同量级**（`spec/compaction.md` 的公式），
   * 也是上游 codex 重放历史时用的数：留得比它多，压缩就等于没压；留得比它少，模型容易丢当前任务书。
   */
  keepTokens: 20_000,
}

/** 正整数字段解析（fail loud——非法值不许静默取默认，见 spec/budget.md 同款口径）。 */
function requirePositiveInt(raw: string, name: string): number {
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${name} 非法：'${raw}' —— 须为正整数`)
  }
  return n
}

/**
 * 组装产品压缩预算：**窗口取客户声明的 provider 值**（`LlmConfig.contextWindowTokens`），
 * 未声明则回落到保守兜底（`SESSION_COMPACT_BUDGET.contextWindowTokens` = 128k）；
 * 保留条数由 `DALUO_SESSION_KEEP_MESSAGES` 覆盖（策略旋钮，非法值 fail loud），
 * 摘要来源由 `DALUO_SESSION_LLM_SUMMARY` 覆盖（同上；**缺省 LLM 摘要**，`=0`/设置 `off` 退回规则摘要）。
 *
 * **阈值公式的两笔扣减也在这里给出口**（`P1-29`，见 `SESSION_RESERVE_OUTPUT_ENV`）：
 * 返回 `reserveOutputTokens` / `bufferTokens`，于是 `contextThresholdTokens(该返回值)` 就是
 * **产品真正用的阈值** —— 此前它只算得出缺省那两笔，客户声明小窗口时阈值算成 0 也无处可调。
 *
 * **设置面（`P1-29` 第二批）**：五个旋钮都有同名设置键（`compaction.*`），`设置值` 传
 * `settings.values` 即可。优先级 **设置 > env > 产品缺省**（理由见 `settings.ts` 那组常量）；
 * 非法值一律 fail loud，且错误消息点**是哪一边写的**。
 *
 * **一个组合检查**（不猜、不静默：`reserve + buffer ≥ window` 时 fail loud）：那种组合的阈值必然是 0，
 * 会话能开起来但**每轮都尝试压缩** —— 静默跑一个坏会话比开不起来更糟。错误消息直接给出该设什么。
 */
export function sessionCompactBudget(
  providerContextWindowTokens: number | undefined,
  env: Record<string, string | undefined> = {},
  设置值?: Record<string, unknown>,
): {
  contextWindowTokens: number
  reserveOutputTokens: number
  bufferTokens: number
  keepMessages: number
  keepTokens: number
  enableLlmSummary: boolean
} {
  const keepMessages = 设置整数(设置值, SETTING_COMPACTION_KEEP_MESSAGES, COMPACTION_KEEP_MESSAGES_MIN, '条')
    ?? keepMessagesFromEnv(env)
  const contextWindowTokens = providerContextWindowTokens ?? SESSION_COMPACT_BUDGET.contextWindowTokens
  const reserveOutputTokens = 设置整数(设置值, SETTING_COMPACTION_RESERVE_OUTPUT_TOKENS, COMPACTION_TOKENS_MIN, ' token')
    ?? reserveOutputFromEnv(env)
  const bufferTokens = 设置整数(设置值, SETTING_COMPACTION_BUFFER_TOKENS, 0, ' token') ?? bufferFromEnv(env)
  if (reserveOutputTokens + bufferTokens >= contextWindowTokens) {
    throw new Error(
      `压缩预算装不下：窗口 ${contextWindowTokens} ≤ 输出预留 ${reserveOutputTokens} + buffer ${bufferTokens}`
      + `（阈值会算成 0 ⇒ 每轮都压缩）。调小 ${SETTING_COMPACTION_RESERVE_OUTPUT_TOKENS} / `
      + `${SETTING_COMPACTION_BUFFER_TOKENS}（或它们的环境变量 ${SESSION_RESERVE_OUTPUT_ENV} / `
      + `${SESSION_COMPACT_BUFFER_ENV}），或声明更大的窗口（DALUO_LLM_CONTEXT_WINDOW_TOKENS）。`,
    )
  }
  return {
    contextWindowTokens,
    reserveOutputTokens,
    bufferTokens,
    keepMessages,
    keepTokens: 设置整数(设置值, SETTING_COMPACTION_KEEP_TOKENS, COMPACTION_TOKENS_MIN, ' token')
      ?? keepTokensFromEnv(env),
    enableLlmSummary: 设置开关(设置值, SETTING_COMPACTION_LLM_SUMMARY) ?? llmSummaryFromEnv(env),
  }
}

/**
 * 压缩预算的**返回形状**（`P1-29` 第二批）：壳侧一律用这个类型，**不许再手抄字段表**。
 *
 * 为什么单独起个名字：手抄已经发生过**两次**漂移——`keepTokens` 一直返回却没声明（刀17e 才发现）、
 * `reserveOutputTokens` / `bufferTokens` 上一批加进返回值而 `cli-shared` / `tui/session.ts` 的
 * 手抄声明没跟上（`P1-29` 第二批写判据时类型检查当场报出来）。`ReturnType` 是**唯一不会漂**的写法。
 */
export type SessionCompactBudget = ReturnType<typeof sessionCompactBudget>

/**
 * 设置里的整数旋钮：**没设 ⇒ `undefined`**（交给下一级），设了但非法 ⇒ **fail loud**。
 *
 * 为什么不静默回缺省：同一个旋钮在 env 那边是抛的，设置这边若静默，「我在设置里设了却没用」
 * 会变成最难查的那类现场；而压缩设错的两个后果（每轮都压 / 压了等于没压）都只能靠人看出来。
 */
function 设置整数(
  值们: Record<string, unknown> | undefined,
  键: string,
  最小: number,
  单位: string,
): number | undefined {
  const raw = 值们?.[键]
  if (raw === undefined) return undefined
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 最小) {
    throw new Error(`${键} 非法：${JSON.stringify(raw)} —— 须为 ≥${最小} 的整数${单位}（改设置文件或删掉该键）`)
  }
  return raw
}

/** 设置里的开关：只认 `on`/`off`（缺省那个键不写就是 `off`，见 `normalizeLlmSummary`）。 */
function 设置开关(值们: Record<string, unknown> | undefined, 键: string): boolean | undefined {
  const raw = 值们?.[键]
  if (raw === undefined) return undefined
  if (raw !== 'on' && raw !== 'off') {
    throw new Error(`${键} 非法：${JSON.stringify(raw)} —— 只认 'on'（LLM 摘要）/'off'（规则摘要）`)
  }
  return raw === 'on'
}

/**
 * 保留条数的 env 解析（`P1-29` 第二批从 `sessionCompactBudget` 里抽出来的：设置那边要先试一次，
 * 两边共用同一套校验，否则「env 下限 3、设置下限 2」这种漂迟早发生）。
 *
 * 保留 <3 条等于把会话历史清空（连当前任务书都留不住）——判为非法而不是放行。
 */
function keepMessagesFromEnv(env: Record<string, string | undefined>): number {
  const keepRaw = env[SESSION_KEEP_MESSAGES_ENV]
  if (keepRaw === undefined || keepRaw === '') return SESSION_COMPACT_BUDGET.keepMessages
  const keepMessages = requirePositiveInt(keepRaw, SESSION_KEEP_MESSAGES_ENV)
  if (keepMessages < COMPACTION_KEEP_MESSAGES_MIN) {
    throw new Error(`${SESSION_KEEP_MESSAGES_ENV} 非法：'${keepRaw}' —— 须为 ≥${COMPACTION_KEEP_MESSAGES_MIN} 的整数`)
  }
  return keepMessages
}

/**
 * 保留窗口的 token 上限（`G1-53`）。
 *
 * 非法值 **fail loud**（与 `KEEP_MESSAGES` 同口径：压缩策略写错了不该静默取默认）；下限取 **1 000** ——
 * 比这更小的窗口连「当前这一步」都装不下，那不是压缩而是丢任务。
 */
function keepTokensFromEnv(env: Record<string, string | undefined>): number {
  const raw = env[SESSION_KEEP_TOKENS_ENV]
  if (raw === undefined || raw === '') return SESSION_COMPACT_BUDGET.keepTokens
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1_000) {
    throw new Error(`${SESSION_KEEP_TOKENS_ENV} 非法：'${raw}' —— 须为 ≥1000 的整数（token）`)
  }
  return n
}

/**
 * 输出预留的解析（`P1-29`）。
 *
 * 下限 **1_000** 而不是 0：0 等于「不给模型输出留空间」，那一轮请求必然撞提供方的 max_tokens 限制；
 * 与 `KEEP_TOKENS` 同口径 **fail loud** —— 旋钮写错了不该静默按另一个意思跑。
 */
function reserveOutputFromEnv(env: Record<string, string | undefined>): number {
  const raw = env[SESSION_RESERVE_OUTPUT_ENV]
  const 缺省 = SESSION_COMPACT_BUDGET.reserveOutputTokens ?? 20_000
  if (raw === undefined || raw === '') return 缺省
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1_000) {
    throw new Error(`${SESSION_RESERVE_OUTPUT_ENV} 非法：'${raw}' —— 须为 ≥1000 的整数（token）`)
  }
  return n
}

/**
 * 压缩 buffer 的解析（`P1-29`）。
 *
 * 下限 **0**（与输出预留不同）：buffer 是「提前多少开始压」的余量，置 0 是**合法取舍**
 * ——压缩贴着窗口边触发，省下 token 但给提供方留的抖动空间变小。用户知道自己在干什么就该允许。
 */
function bufferFromEnv(env: Record<string, string | undefined>): number {
  const raw = env[SESSION_COMPACT_BUFFER_ENV]
  const 缺省 = SESSION_COMPACT_BUDGET.bufferTokens ?? 13_000
  if (raw === undefined || raw === '') return 缺省
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`${SESSION_COMPACT_BUFFER_ENV} 非法：'${raw}' —— 须为 ≥0 的整数（token）`)
  }
  return n
}

/** 触发压缩阈值（token）：effective − buffer。 */
/**
 * 预算里**实际生效的窗口**（缺省回落 `DEFAULT_CONTEXT_WINDOW_TOKENS`）。
 *
 * 为什么要单独一个函数：`contextThresholdTokens` 与「报给宿主的窗口」必须是同一个数——
 * 两个地方各写一次 `?? 128_000` 就是「同一件事两处各说一套」的种子（日后改缺省值必漏一处，
 * 于是宿主算出的百分比与运行时的压缩时机对不上）。
 */
export function contextWindowOf(budget: ContextBudget): number {
  return budget.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS
}

export function contextThresholdTokens(budget: ContextBudget): number {
  const window = contextWindowOf(budget)
  const reserve = budget.reserveOutputTokens ?? 20_000
  const buffer = budget.bufferTokens ?? 13_000
  const effective = Math.max(window - reserve, 0)
  return Math.max(effective - buffer, 0)
}

/**
 * 上下文账的**来源分级**结果（G1-26 / G§3#19-20，对齐 opencode `session/overflow.ts:9-33`）。
 *
 * **两把尺子**（`P1-d`）：
 * - `tokens` = **历史**口径（不含静态 system 与工具定义）——`context/report.historyTokens` 用它（issue #43）；
 * - `promptTokens` = **整请求**估算（历史 + 静态开销）= **压缩阈值比的那个数**。窗口是模型的窗口，
 *   静态 system 与工具定义同样吃窗口；此前阈值只比历史 ⇒ 工具面 30k + 历史 70k 时「历史没超阈值」
 *   但整请求已接近窗口，压缩只能等到 provider 400 才被 overflow 恢复兜底（`P1-d` 修的就是这一条）。
 *
 * `source` 说明这个数是哪来的——「为什么这轮压了 / 没压」要能回答，而不是只给一个黑箱数字。
 */
export interface ContextAccount {
  /** 历史口径（不含静态开销）。 */
  tokens: number
  /** 静态 system + 工具定义的估算 token（由 `overheadChars` 换算，与 `tokens` 同一估算器）。 */
  overheadTokens: number
  /** 阈值口径：`tokens + overheadTokens`（整请求估算）。 */
  promptTokens: number
  /** `provider-anchored` = 上半截是 provider 实测、只有锚点之后的增量是估算；`estimate` = 全靠估算。 */
  source: 'provider-anchored' | 'estimate'
  /** 锚点明细（`source === 'provider-anchored'` 时给出；口径自审用）。 */
  anchor?: { promptTokens: number; overheadTokens: number; deltaTokens: number }
}

/** 历史里**最后一条 assistant** 的下标（= 最近一次请求产出的那条；投影里 assistant 与事件 1:1）。 */
function lastAssistantIndex(messages: readonly ChatMessage[]): number | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'assistant') return i
  }
  return undefined
}

/**
 * 当前会话**可用的实测锚点**（G1-26）：日志里最后一条带 usage 的 assistant 的 `promptTokens`，
 * **且它必须晚于最后一次 `compaction/summary`**。
 *
 * **为什么以压缩为界**：锚点量的是「那一轮真发出去的那份提示」的前缀，而压缩会**改写历史头**
 * （摘要替掉旧消息）⇒ 压缩前的锚点不再对应当前投影，用它会把账算大、把压缩判成「还没超」。
 *
 * **为什么抽成纯函数**（2026-09-21 自审修正）：原先这段逻辑内联在 `request-step` 的压缩循环里、
 * 靠一句 `锚点 = undefined` 手工作废——而「压缩后只压一次」这个现象也可以由 **reclaim 闸的 break**
 * 产生，于是那条 E2E 判据对「有没有作废锚点」**不再敏感**（变异 M-K 复核实测：删掉那行也不变红）。
 * 判据下沉到这里：删掉边界检查 ⇒ 本函数的单测直接红，与闸无关。
 */
export function contextAnchorTokens(events: readonly SessionEvent[]): number | undefined {
  let 锚点: number | undefined
  for (const e of events) {
    if (e.type === 'compaction/summary' || e.type === 'compaction/prune') {
      // 压缩/裁剪一发生，此前记下的锚点即作废（只认它**之后**那些 usage）——两者都会改投影体积
      锚点 = undefined
      continue
    }
    if (e.type === 'message/assistant' && e.usage !== undefined) 锚点 = e.usage.promptTokens
  }
  return 锚点
}

/**
 * 算「会话历史现在有多少 token」——**来源分级**：provider 实测 usage 优先，字符估算兜底。
 *
 * **为什么**：字符估算（`chars/4`，或 tokenEstimator 的全局比值）对中文偏低、对宽字符偏高，
 * 而长会话里**上半截其实早就有实测值了**（上一请求 provider 回的 `promptTokens` 精确覆盖了
 * 当时发出去的那一整份提示），却每轮都被按估算重算一遍。用实测当**锚点**、只估锚点之后新增的那一小段，
 * 误差就与「新增量」成正比，而不是与整个历史成正比。
 *
 * **锚点为什么成立**：提示是**只追加**构造的（`request-invariant.ts` 逐条比对重建结果），
 * 故「上一请求的 promptTokens」精确量的是当前投影的一个前缀。**破坏这个前提的事只有一件：压缩**——
 * 压缩会改写历史头，锚点随之作废（调用方负责只在「锚点晚于最后一次压缩」时传它，见 `request-step.ts`）。
 *
 * **为什么要扣 `overheadChars`**：provider 的 `promptTokens` 含**静态 system 与工具定义**，而这里量的是
 * **历史**口径（见 `request-step.ts` 的 `slice(1)`）——扣减量用同一套字符估算，且这两个都是会话内
 * 基本不动的常数，扣得准。扣出来的**开销估算**会加回 `promptTokens` 字段（`P1-d` 起压缩阈值比的正是它）。
 *
 * **坏锚点宁可不用**：算出来是负数（锚点比开销还小，不可能是真的）或找不到归属的 assistant，
 * 一律回落纯估算——**宁可晚压一次，也不能因为一个坏账永不压**（那会直接撞窗口 400）。
 */
export function measureContextTokens(input: {
  messages: readonly ChatMessage[]
  /** provider 实测的**上一请求** prompt token 数（仅在它仍是当前投影前缀时传，见上）。 */
  lastPromptTokens?: number
  /** 应从 `promptTokens` 里扣除的开销字符数（静态 system + 工具定义 JSON）。 */
  overheadChars: number
  /** 字符→token 的估算函数（`TokenEstimator.estimateChars` 或 `estimateTokens`）。 */
  estimateChars: (chars: number) => number
}): ContextAccount {
  const historyChars = input.messages.slice(1).reduce((sum, m) => sum + chatMessageChars(m), 0)
  const overheadTokens = input.estimateChars(input.overheadChars)
  /** 两条来源的产物同形：`promptTokens` 恒等于「历史 + 静态开销」（阈值比的就是它）。 */
  const 估 = (tokens: number, source: ContextAccount['source'], anchor?: ContextAccount['anchor']): ContextAccount => ({
    tokens,
    overheadTokens,
    promptTokens: tokens + overheadTokens,
    source,
    ...(anchor !== undefined ? { anchor } : {}),
  })
  const estimate = 估(input.estimateChars(historyChars), 'estimate')
  if (input.lastPromptTokens === undefined) return estimate
  const anchorIndex = lastAssistantIndex(input.messages)
  if (anchorIndex === undefined) return estimate
  // 锚点那条 assistant **自己也算增量**：它没被那次请求的 promptTokens 覆盖（那是它的输入）。
  const deltaChars = input.messages.slice(anchorIndex).reduce((sum, m) => sum + chatMessageChars(m), 0)
  const deltaTokens = input.estimateChars(deltaChars)
  const tokens = input.lastPromptTokens - overheadTokens + deltaTokens
  if (tokens < 0) return estimate
  return 估(tokens, 'provider-anchored', { promptTokens: input.lastPromptTokens, overheadTokens, deltaTokens })
}

/**
 * 按**会话当前用的那个模型**算这一轮的压缩预算（spec/web-ui.md 决策 64）。
 *
 * 链：**模型级窗口 > 提供方级窗口 > 装配时那份**（`fallback`）。声明缺失/非法一律回落到下一级——
 * 不在这里抛（配置坏一条不该让会话开不起来），也不在这里猜（猜一个窗口正是 2026-09-15 那条裁定否掉的）。
 *
 * **只覆盖窗口与保留条数，其余旋钮随 `fallback` 一起带过去**（`{ ...fallback, … }`，与本文件的
 * `childCompactBudget` 同一条「只做合并」的语义）：这里原先是**新造一个两字段的对象**，于是装配时
 * 那份里带的 `keepTokens` / `enableLlmSummary` 在「客户声明了窗口」这条**正常路径**上被静默丢掉
 * ——旋钮在 web 入口（serve）等于没接。判据：`provider-models.test.ts` 真输入跑。
 *
 * **为什么抽成独立纯函数**：`server.ts` 的 run 装配处要它，而「按模型取窗口」这件事
 * 必须能被判据拿真输入跑（真配置 → 真模型名 → 真预算），不能只靠「源码里写了那一行」。
 */
/**
 * **子运行该用哪份压缩预算**（`G5-57`）。
 *
 * 缺陷对象：子运行（子代理 / workflow node / 团队成员 / 议事会席位）可以**换模型**（角色声明的 `model`），
 * 而「上下文窗口」是**模型属性** —— 沿用父的窗口就有两种错配：子模型窗口更小 ⇒ 压缩触发过晚、撞提供方 400；
 * 更大 ⇒ 每轮白压（`G1-31` 的窗口分档就是为这个存在）。
 *
 * 本函数只做**合并**：没换模型、或装配方没给解析器 ⇒ 原样返回父的那份（**逐字等价于改动前**）；
 * 换了 ⇒ 用解析器的结果覆盖窗口与保留条数，并**保留父那份的其余旋钮**（如 `enableLlmSummary`）。
 * 「模型→窗口」那张表在装配方手里（CLI / server 的 `compactBudgetForModel`），核心不该知道用户配置。
 */
export function childCompactBudget(
  parent: (ContextBudget & { keepMessages?: number; enableLlmSummary?: boolean }) | undefined,
  roleModel: string | undefined,
  resolve: ((model: string) => ContextBudget & { keepMessages: number }) | undefined,
): (ContextBudget & { keepMessages?: number; enableLlmSummary?: boolean }) | undefined {
  if (roleModel === undefined || resolve === undefined) return parent
  return { ...parent, ...resolve(roleModel) }
}

export function compactBudgetForModel(
  provider: { contextWindowTokens?: string; models?: readonly { name: string; contextWindowTokens?: string; enabled?: boolean }[] } | undefined,
  model: string | undefined,
  fallback: ContextBudget & { keepMessages: number; keepTokens?: number; enableLlmSummary?: boolean },
  env: Record<string, string | undefined> = {},
): ContextBudget & { keepMessages: number; keepTokens?: number; enableLlmSummary?: boolean } {
  const name = (model ?? '').trim()
  let 声明: string | undefined
  if (provider !== undefined) {
    if (name !== '') {
      const hit = (provider.models ?? []).find((m) => m.name === name && m.enabled !== false)
      if (hit?.contextWindowTokens !== undefined) 声明 = hit.contextWindowTokens
    }
    if (声明 === undefined) 声明 = provider.contextWindowTokens
  }
  const n = 声明 === undefined ? Number.NaN : Number(声明)
  if (!Number.isFinite(n) || n <= 0) return fallback
  const keepRaw = env[SESSION_KEEP_MESSAGES_ENV]
  const keepMessages = keepRaw === undefined || keepRaw === ''
    ? fallback.keepMessages
    : sessionCompactBudget(n, env).keepMessages
  return { ...fallback, contextWindowTokens: n, keepMessages }
}
