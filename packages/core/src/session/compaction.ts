/**
 * Compaction 触发原语（spec/compaction.md 决策 3）：规则摘要 + append compaction/summary 事件。
 * 摘要用确定性规则生成（不依赖 LLM）——保留会话骨架；触发策略（谁调、何时）是调用方职责。
 */
import type { EventLog } from './event-log.ts'

export interface CompactOptions {
  /** 保留最近 N 条原消息（0 = 全折叠只剩摘要）。 */
  keepMessages: number
  /** 显式摘要（缺省用规则生成）。 */
  summary?: string
}

/** 规则摘要：取 messages 里非摘要的 user/assistant 文本，首尾截断拼接（确定性）。 */
export function ruleSummary(messages: readonly { role: string; content: unknown }[]): string {
  const parts: string[] = []
  for (const m of messages) {
    if (m.role === 'assistant' && typeof m.content === 'object' && m.content !== null) {
      const text = (m.content as { type: string; text?: string }[])
        .filter((p) => p.type === 'text' && p.text)
        .map((p) => p.text)
        .join(' ')
      if (text) parts.push(`assistant: ${text}`)
    } else if (m.role === 'user' && typeof m.content === 'string') {
      parts.push(`user: ${m.content}`)
    }
  }
  const joined = parts.join(' | ')
  return joined.length > 200 ? `${joined.slice(0, 200)}…` : joined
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

/** 触发一次 compaction：append compaction/summary 事件（折叠旧历史 + 保留窗口）。 */
export async function compactSession(log: EventLog, options: CompactOptions): Promise<void> {
  const sessionId = log.state.sessionId
  if (!sessionId) throw new Error('compact: 日志无 sessionId')
  const summary = options.summary ?? ruleSummary(log.state.messages)

  await log.append({
    sessionId,
    seq: log.snapshot().length + 1,
    ts: new Date().toISOString(),
    type: 'compaction/summary',
    summary,
    keepMessages: options.keepMessages,
    shadowedToolCallIds: shadowedToolIds(log, options.keepMessages),
  })
}
