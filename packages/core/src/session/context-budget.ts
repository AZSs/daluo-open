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

/**
 * 产品缺省的长会话压缩预算——**五个产品入口共用这一份**（spec/compaction.md 演进节）。
 *
 * 为什么要有这个常量：先前 `chat.ts` 与 `server.ts` **各写一份字面量**，而 `run.ts`/`tui.ts`/
 * `mcp-agent.ts` **三处一个都没有**（真跑复核：`grep compact` 三处皆空）。`daluo run` 恰是跑大项目
 * 最自然的入口——没有主动压缩就只能撞「溢出恢复」，而那条路的熔断是 fail-loud throw。
 *
 * 取值沿用既有产品口径（64k 窗口 / 保留 8 条），**不是本次新拍**。库入口不设默认（`RunInput.compact` 缺省不压缩）。
 */
export const SESSION_COMPACT_BUDGET: { contextWindowTokens: number; keepMessages: number } = {
  contextWindowTokens: 64_000,
  keepMessages: 8,
}

/** 触发压缩阈值（token）：effective − buffer。 */
export function contextThresholdTokens(budget: ContextBudget): number {
  const window = budget.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS
  const reserve = budget.reserveOutputTokens ?? 20_000
  const buffer = budget.bufferTokens ?? 13_000
  const effective = Math.max(window - reserve, 0)
  return Math.max(effective - buffer, 0)
}
