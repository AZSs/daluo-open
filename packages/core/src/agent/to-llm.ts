/**
 * fold 态 → LLM ChatMessage[] 纯函数映射（spec/tool-loop.md 决策 2）。
 * 事件序即消息序：user → user role；assistant（text/tool-call 块）→ assistant role
 * （tool-call 块 → tool_calls，arguments 序列化 JSON）；tool result（toolCalls map output）
 * → tool role（紧跟其 assistant tool-call 之后）。
 */
import type { ChatMessage } from '../llm/client.ts'
import type { FoldedSession } from '../session/fold.ts'
import { isTextPart, isToolCallPart } from '../session/event/schema.ts'

function jsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function foldToLlmMessages(state: FoldedSession): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const message of state.messages) {
    if (message.role === 'user') {
      out.push({ role: 'user', content: message.content })
      continue
    }
    // assistant
    const toolCalls = message.content.filter(isToolCallPart)
    const text = message.content
      .filter(isTextPart)
      .map((p) => p.text)
      .join('')

    if (toolCalls.length === 0) {
      out.push({ role: 'assistant', content: text })
      continue
    }

    // assistant 消息要求调工具：content 为文本或 null，附 tool_calls；随后逐 call 补 tool role result
    out.push({
      role: 'assistant',
      content: text || null,
      tool_calls: toolCalls.map((tc) => ({
        id: tc.toolCallId,
        type: 'function' as const,
        function: { name: tc.toolName, arguments: jsonStringify(tc.input) },
      })),
    })
    for (const tc of toolCalls) {
      const callState = state.toolCalls?.get(tc.toolCallId)
      // 有 result 才补 tool role；无 result（LLM 刚要求、未执行）只留 assistant tool_calls
      if (callState && 'output' in callState) {
        out.push({
          role: 'tool',
          tool_call_id: tc.toolCallId,
          content: jsonStringify(callState.output),
        })
      }
    }
  }
  return out
}
