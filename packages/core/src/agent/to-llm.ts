/**
 * fold 态 → LLM ChatMessage[] 纯函数映射（spec/tool-loop.md 决策 2）。
 * 事件序即消息序：user → user role；assistant（text/tool-call 块）→ assistant role
 * （tool-call 块 → tool_calls，arguments 序列化 JSON）；tool result（toolCalls map output）
 * → tool role（紧跟其 assistant tool-call 之后）。
 */
import type { ChatMessage } from '../llm/client.ts'
import type { FoldedSession } from '../session/fold.ts'
import { isReasoningPart, isTextPart, isToolCallPart, type ContentPart } from '../session/event/schema.ts'
import type { ToolImageAttachment } from './tool-images.ts'

function jsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * @param toolImages 这次请求**要附的工具结果图**（`planToolImages` 的产物，key = toolCallId）。
 *   图附在**整轮工具消息之后**的一条 user 消息里——不能插在 tool 消息之间：OpenAI 要求每条 tool 结果
 *   紧跟它对应的 tool_calls，而 chat-completions 的 tool role 本身载不了图（spec/mcp-client.md 演进节）。
 */
export function foldToLlmMessages(
  state: FoldedSession,
  toolImages?: ReadonlyMap<string, ToolImageAttachment>,
): ChatMessage[] {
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
    out.push(withReasoningPart({
      role: 'assistant' as const,
      content: text || null,
      tool_calls: toolCalls.map((tc) => ({
        id: tc.toolCallId,
        type: 'function' as const,
        function: { name: tc.toolName, arguments: jsonStringify(tc.input) },
      })),
    }, message.content))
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

    // 这一轮的图：整轮**收尾时附一次**（理由见函数头注释）
    if (toolImages !== undefined) {
      const 图: string[] = []
      const 说明: string[] = []
      for (const tc of toolCalls) {
        const 计划 = toolImages.get(tc.toolCallId)
        if (计划 === undefined) continue
        图.push(...计划.dataUrls)
        if (计划.skippedNote !== undefined) 说明.push(计划.skippedNote)
      }
      if (图.length > 0) {
        const text = [`[工具结果的图片 ${图.length} 张，随本消息附上]`, ...说明].join(' ')
        out.push({
          role: 'user',
          content: [{ type: 'text', text }, ...图.map((url) => ({ type: 'image_url' as const, image_url: { url } }))],
        })
      } else if (说明.length > 0) {
        // 一张都没附上（模型没声明视觉 / 全被上限拦下）：如实留一句，别让模型以为自己看过图
        out.push({ role: 'user', content: `[工具结果的图片未随请求发送] ${说明.join('；')}` })
      }
    }
  }
  return out
}

/**
 * 把上一轮的思维链挂回**最后一条带工具调用的 assistant 消息**（spec/llm-transport.md 演进3）。
 *
 * 为什么是「最后一条带 tool_calls 的」：provider 要的是**它自己刚产出的那一轮**（思考模式下
 * 「带工具调用的助手轮」必须把 `reasoning_content` 回传），而历史里更早的轮次没有思维链可回传
 * （我们**不落日志**，决策 Q1）——它们也对不上「provider 只认它见过的推理」这件事。
 * 纯函数、不改入参（判据直接喂真消息数组）。
 */
export function attachReasoningToLastToolTurn(
  messages: readonly ChatMessage[],
  reasoning: string | undefined,
): readonly ChatMessage[] {
  if (reasoning === undefined || reasoning === '') return messages
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (m !== undefined && m.role === 'assistant' && m.tool_calls !== undefined && m.tool_calls.length > 0) {
      const out = messages.slice()
      out[i] = { ...m, reasoning_content: reasoning }
      return out
    }
  }
  return messages
}

/**
 * 把**这一条 assistant 事件自己的**思维链分片挂上去（spec/llm-transport.md 演进3）。
 *
 * 只有**带工具调用的助手轮**才挂：provider 要回传的是「思考模式下那轮工具调用」的推理；
 * 纯文本轮挂上去没有依据（上游未要求），还会让请求体变大。
 */
function withReasoningPart<T extends ChatMessage>(message: T, parts: readonly ContentPart[]): T {
  if (message.role !== 'assistant' || message.tool_calls === undefined || message.tool_calls.length === 0) return message
  const reasoning = parts.filter(isReasoningPart).map((p) => p.text).join('')
  return reasoning === '' ? message : ({ ...message, reasoning_content: reasoning } as T)
}
