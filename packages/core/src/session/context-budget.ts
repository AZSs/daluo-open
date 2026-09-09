/**
 * 会话上下文预算（spec/compaction.md 演进）：token 估算 + 触发阈值。
 * daluo 无 tokenizer——按字符近似（英文 ~4 字符/token、中文更密，取 4 为保守下限），可注入精确估算。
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

/** 触发压缩阈值（token）：effective − buffer。 */
export function contextThresholdTokens(budget: ContextBudget): number {
  const window = budget.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS
  const reserve = budget.reserveOutputTokens ?? 20_000
  const buffer = budget.bufferTokens ?? 13_000
  const effective = Math.max(window - reserve, 0)
  return Math.max(effective - buffer, 0)
}
