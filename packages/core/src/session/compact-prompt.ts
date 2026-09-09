/**
 * 会话压缩摘要提示模板（spec/compaction.md 演进）：LLM 摘要选项的 prompt 构造。
 * 对齐上游 compact/prompt.ts 语义：前置禁工具、9 段保留要素（任务/概念/文件代码/错误修正/
 * 全部用户消息 verbatim/待办/当前工作/下一步原话）、analysis 草稿剥除、摘要经单次纯文本完成回写。
 * ruleSummary（确定性）仍是缺省兜底；此处只在显式启用 LLM 摘要时消费。
 */
import type { ChatMessage } from '../llm/client.ts'

/** 从 fold 态消息视图抽取需摘要的文本（user/assistant 正文 + tool 结果摘要，尽量全量供模型读）。 */
export function historyToText(
  rows: readonly { role: string; content: unknown }[],
  maxChars = 24_000,
): string {
  const parts: string[] = []
  for (const r of rows) {
    if (r.role === 'user' && typeof r.content === 'string') parts.push(`user: ${r.content}`)
    else if (r.role === 'assistant' && Array.isArray(r.content)) {
      const text = (r.content as { type?: string; text?: string; toolCallId?: string; toolName?: string }[])
        .map((p) => {
          if (p.type === 'text' && p.text) return p.text
          if (p.type === 'tool-call') return `[tool-call ${p.toolName ?? ''} ${p.toolCallId ?? ''}]`
          return ''
        })
        .filter(Boolean)
        .join(' ')
      if (text) parts.push(`assistant: ${text}`)
    }
  }
  const joined = parts.join('\n')
  return joined.length > maxChars ? `${joined.slice(0, maxChars)}\n…[已截断]` : joined
}

/**
 * 构造摘要请求消息（system 指令 + 9 段保留要素 + 全量用户消息 verbatim 要求）。
 * 返回可直接喂 llm.complete 的消息（禁 tools）。
 */
export function buildSummaryMessages(historyText: string): ChatMessage[] {
  const system: ChatMessage = {
    role: 'system',
    content:
      '你是会话压缩器。只能输出纯文本摘要，禁止调用任何工具。输出必须覆盖下列要素，逐项保留：\n' +
      '1. 首要请求/目标（Primary Request）\n' +
      '2. 关键技术概念（Key Technical Concepts）\n' +
      '3. 涉及文件 + 关键代码段（Files and Code Sections，尽量 verbatim）\n' +
      '4. 错误与修正（Errors and Fixes，尤其用户纠正过的方法）\n' +
      '5. 问题解决过程要点（Problem Solving）\n' +
      '6. 全部用户消息（All User Messages，逐条列全，防意图漂移——不含工具结果）\n' +
      '7. 待办任务（Pending Tasks）\n' +
      '8. 当前进行中工作（Current Work）\n' +
      '9. 可选的下一步（Optional Next Step，尽量贴近最近原话）',
  }
  const user: ChatMessage = {
    role: 'user',
    content: `以下是待压缩的会话记录。请压缩成结构化摘要，保留上述 9 类要素；拿不准的细节宁可略去也不要编造。\n\n---\n${historyText}\n---`,
  }
  return [system, user]
}

/** 从 LLM 返回的 content 提取摘要正文（剥掉可能的 analysis/草稿围栏，仅取最终正文）。 */
export function extractSummary(raw: string): string {
  const trimmed = raw.trim()
  // 对齐上游：剥掉 <analysis>…</analysis> 草稿块，只留最终正文
  return trimmed.replace(/<analysis>[\s\S]*?<\/analysis>/gi, '').trim()
}
