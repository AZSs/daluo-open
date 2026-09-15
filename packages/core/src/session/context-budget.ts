/**
 * 会话上下文预算（spec/compaction.md 演进）：token 估算 + 触发阈值。
 * daluo 无 tokenizer——按字符近似（英文 ~4 字符/token；中文 ~1 字符/token 更密，用 4 字符/token 对中文**低估**）。
 * 低估 → 中文长会话触发压缩偏晚，靠 overflow 400 恢复兜底 + token-estimator 实测自校准（observe 修正比值）。
 * 触发语义对齐上游 autoCompact：effective = contextWindow − min(maxOutput,20k)（给摘要/输出预留），
 * threshold = effective − buffer(13k)。这里 reserveOutputTokens/buffer 可配。
 */
import type { ChatMessage } from '../llm/client.ts'

/** 字符→token 近似（4 字符/token）。 */
export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4)
}

/** 单条消息内容的字符量（text + tool_calls arguments + tool 结果，粗估）。 */
export function chatMessageChars(m: ChatMessage): number {
  if (m.role === 'user' || m.role === 'system') return m.content.length
  if (m.role === 'tool') return m.content.length
  // assistant：content + 各 tool_calls arguments（union 收窄后补访问）
  let n = m.content ? m.content.length : 0
  const calls = (m as { tool_calls?: { function: { arguments: string } }[] }).tool_calls ?? []
  for (const tc of calls) n += tc.function.arguments.length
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

/** 产品缺省压缩窗口的 env 覆盖（正整数 token 数）。 */
export const SESSION_CONTEXT_TOKENS_ENV = 'DALUO_SESSION_CONTEXT_TOKENS'
/** 产品缺省「压缩后保留条数」的 env 覆盖（≥3 的整数）。 */
export const SESSION_KEEP_MESSAGES_ENV = 'DALUO_SESSION_KEEP_MESSAGES'

/**
 * 产品缺省的长会话压缩预算——**五个产品入口共用这一份**（spec/compaction.md 演进节）。
 *
 * 为什么要有这个常量：先前 `chat.ts` 与 `server.ts` **各写一份字面量**，而 `run.ts`/`tui.ts`/
 * `mcp-agent.ts` **三处一个都没有**（真跑复核：`grep compact` 三处皆空）。`daluo run` 恰是跑大项目
 * 最自然的入口——没有主动压缩就只能撞「溢出恢复」，而那条路的熔断是 fail-loud throw。
 *
 * **取值改判（2026-09-15，真跑事故驱动）**：原为 `64k / 保留 8 条`（沿用旧产品口径）。daluo 自审跑
 * （读本仓源码写长文档）里该口径造成**活锁**：触发阈值只有 `64k − 20k 预留 − 13k buffer = 31k`，
 * 而任务工作集一开始就超过它 ⇒ **每轮都压缩**（215 次 compaction/summary / 200 轮）⇒ 上一轮读进来的
 * 东西下一轮就被压掉 ⇒ **91% 的 read_file 是重复读**（`check-docs-site.ts` 27 次、任务书 25 次）⇒
 * 200 轮跑满预算而**写文件调用 0 次**。`keepMessages: 8` 让模型连任务书都保不住（故反复重读）。
 *
 * 取值依据（区分「实测」与「确认」，不混淆）：
 * - **实测下界**：向该 hub 发 **480,030 prompt tokens** 的请求被**正常接受**（`usage.prompt_tokens` 如实回报
 *   480030，未报错、未截断）⇒ 旧默认 64k 比模型能力至少小 7.5 倍。
 * - **窗口 1M**：来自**用户确认**（模型 `deepseek-v4-flash-ga-260731`）。我另试了两条廉价探针想自己量出上限，
 *   都无果：该 hub **不校验 `max_tokens`**（传 `99999999` 也照常回答）、`/models/<id>` 不返回 context 信息；
 *   要触顶必须真发 ~1M tokens 的请求，代价不值。故此项标注为**用户确认**而非实测。
 * - 阈值自洽性：`1M − 20k 预留 − 13k buffer = 967k`，加 20k 输出仍 < 1M。
 * 保留条数 8 → **40**（8 条时模型连任务书都会被压掉——事故里 `prompt-v2-standards.md` 被重读 25 次）。
 * 换小窗口模型时用 `DALUO_SESSION_CONTEXT_TOKENS` / `DALUO_SESSION_KEEP_MESSAGES` 覆盖；
 * 若真超窗，仍有溢出恢复路径（400 → compact → 重发，熔断已改优雅停）。
 * 库入口仍不设默认（`RunInput.compact` 缺省不压缩）。
 */
export const SESSION_COMPACT_BUDGET: { contextWindowTokens: number; keepMessages: number } = {
  contextWindowTokens: 1_000_000,
  keepMessages: 40,
}

/** 正整数字段解析（fail loud——非法值不许静默取默认，见 spec/budget.md 的同款口径）。 */
function requirePositiveInt(raw: string, name: string): number {
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`${name} 非法：'${raw}' —— 须为正整数`)
  }
  return n
}

/**
 * 产品缺省压缩预算（env 可覆盖）：`DALUO_SESSION_CONTEXT_TOKENS` / `DALUO_SESSION_KEEP_MESSAGES`。
 * 未设则取 `SESSION_COMPACT_BUDGET`；非法值 **fail loud**（与 `sessionBudgetFromEnv` 同口径）。
 */
export function sessionCompactBudgetFromEnv(
  env: Record<string, string | undefined>,
): { contextWindowTokens: number; keepMessages: number } {
  const winRaw = env[SESSION_CONTEXT_TOKENS_ENV]
  const keepRaw = env[SESSION_KEEP_MESSAGES_ENV]
  const contextWindowTokens =
    winRaw === undefined || winRaw === ''
      ? SESSION_COMPACT_BUDGET.contextWindowTokens
      : requirePositiveInt(winRaw, SESSION_CONTEXT_TOKENS_ENV)
  let keepMessages =
    keepRaw === undefined || keepRaw === ''
      ? SESSION_COMPACT_BUDGET.keepMessages
      : requirePositiveInt(keepRaw, SESSION_KEEP_MESSAGES_ENV)
  if (keepMessages < 3) {
    // 保留 <3 条等于把会话历史清空（连当前任务书都留不住）——判为非法而不是放行
    throw new Error(`${SESSION_KEEP_MESSAGES_ENV} 非法：'${keepRaw}' —— 须为 ≥3 的整数`)
  }
  return { contextWindowTokens, keepMessages }
}

/** 触发压缩阈值（token）：effective − buffer。 */
export function contextThresholdTokens(budget: ContextBudget): number {
  const window = budget.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS
  const reserve = budget.reserveOutputTokens ?? 20_000
  const buffer = budget.bufferTokens ?? 13_000
  const effective = Math.max(window - reserve, 0)
  return Math.max(effective - buffer, 0)
}
