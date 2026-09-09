/**
 * Compaction 触发原语（spec/compaction.md 决策 3）：规则摘要 + append compaction/summary 事件。
 * 摘要用确定性规则生成（不依赖 LLM）——保留会话骨架；触发策略（谁调、何时）是调用方职责。
 */
import type { EventLog } from './event-log.ts'

export interface CompactOptions {
  /** 保留最近 N 条原消息（0 = 全折叠只剩摘要）。 */
  keepMessages: number
  /** 显式摘要（缺省用规则生成 / summarize 回调）。 */
  summary?: string
  /**
   * LLM 摘要回调（spec/compaction.md 演进）：调用方注入（request step 用 llm + compact-prompt 模板）。
   * 失败/异常 → 自动回落 ruleSummary（摘要绝不能成为会话新故障点）。summary 显式时优先于 summarize。
   */
  summarize?: () => Promise<string>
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
  let summary = options.summary
  if (summary === undefined) {
    if (options.summarize) {
      try {
        summary = await options.summarize()
      } catch {
        summary = undefined // 摘要失败回落规则摘要——摘要不成为新故障点
      }
    }
    if (summary === undefined || summary === '') summary = ruleSummary(log.state.messages)
  }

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
