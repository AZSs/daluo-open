/**
 * **冻结一条派生消息**：消息对象、它的 `content` 数组、以及其中的每个内容块。
 *
 * 为什么（对齐 dsh `2026-07-05-reconstructable-requests.zh.md` 的「消息」节）：那边把「通过投影
 * **变异**已记录的历史」做成**不可表达**（会抛），而不是靠纪律——因为「就地改历史」正是把前缀缓存
 * 悄悄弄坏的那一类改动，且它改完从外部看不出来（`spec/llm-transport.md` 演进3 实测：前缀中间改一个词
 * ⇒ 命中 0）。我们此前只保证「fold 是纯函数」，但**没人拦着调用方就地改它吐出来的东西**。
 *
 * 浅一层（对象 + content 数组 + 各 content 块）就够挡住那一类改动：真正会被告坏的是「往历史里塞/改
 * 内容」（改 role、push 一个块、改块里的 text），而不必把整棵引用树冻死（那些引用可能指向事件日志的
 * 自有对象，冻太深会误伤别处）。真需要改历史就**改事件日志**（append）——那才是真相所在。
 */
function freezeMessage(m: ChatMessage): ChatMessage {
  if (Array.isArray(m.content)) {
    for (const part of m.content) {
      if (part !== null && typeof part === 'object') Object.freeze(part)
    }
    Object.freeze(m.content)
  }
  // `tool_calls` 同样是**历史**（模型当时要求的调用）：不冻它，`tool_calls.push(...)` 就能悄悄改历史
  const calls = (m as { tool_calls?: unknown }).tool_calls
  if (Array.isArray(calls)) {
    for (const call of calls) {
      if (call !== null && typeof call === 'object') Object.freeze(call)
    }
    Object.freeze(calls)
  }
  return Object.freeze(m)
}

/**
 * fold 态 → LLM ChatMessage[] 纯函数映射（spec/tool-loop.md 决策 2）。
 * 事件序即消息序：user → user role；assistant（text/tool-call 块）→ assistant role
 * （tool-call 块 → tool_calls，arguments 序列化 JSON）；tool result（toolCalls map output）
 * → tool role（紧跟其 assistant tool-call 之后）。
 */
import type { ChatMessage } from '../llm/client.ts'
import type { FoldedSession } from '../session/fold.ts'
import { isReasoningPart, isTextPart, isToolCallPart, type ContentPart, type ToolResultImage } from '../session/event/schema.ts'
import { emptyToolResultText, normalizeToolResultOutput } from './tool-result-budget.ts'
import type { ToolImageAttachment } from './tool-images.ts'

/**
 * `JSON.stringify`，**返回类型如实带上 `undefined`**：`JSON.stringify(undefined)` 返回的是 `undefined`
 * 而不是字符串（函数/symbol 同理）。此前签名写死 `string` 是**契约说谎**——正是这次要堵的洞的温床：
 * `content: jsonStringify(undefined)` 在类型上通过，运行时却让 `content` 整个字段消失（见下方守卫）。
 */
function jsonStringify(value: unknown): string | undefined {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/**
 * tool 消息的 `content`：**必须是非空 JSON 文本**（`spec/tool-loop.md` 决策 2 演进；
 * 事故形态与判定口径见 `tool-result-budget.ts` 的 `emptyToolResultText`）。
 *
 * **投影侧为什么还要再兜一次**（写入侧已归一化）：**已落盘的旧日志里存在 `output` 缺字段的形态**，
 * 而 fold 的 `target.output = event.output` 会**建键**（值为 `undefined`）⇒ `'output' in callState`
 * 为真 ⇒ 不兜就会发出 `content: undefined` 的 tool 消息，`JSON.stringify` 再把 `content` 整个丢掉
 * ⇒ 协议层不合法。投影是日志的函数，**改不了历史**，但能保证从任何历史折出来的请求都合法。
 */
function toolResultContent(output: unknown, toolName: string, images?: readonly ToolResultImage[]): string {
  const serialized = jsonStringify(normalizeToolResultOutput(output, toolName, (images?.length ?? 0) > 0))
  // 归一化已覆盖 undefined/null/纯空白；serialized 仍可能是 undefined（函数/symbol 类产物）或空白，
  // 故这条是**真守卫**而非形式检查——不满足就退到带工具名的占位文案。
  if (serialized === undefined || serialized.trim() === '') return jsonStringify(emptyToolResultText(toolName)) ?? '""'
  return serialized
}

/**
 * @param toolImages 这次请求**要附的工具结果图**（`planToolImages` 的产物，key = toolCallId）。
 *   图附在**整轮工具消息之后**的一条 user 消息里——不能插在 tool 消息之间：OpenAI 要求每条 tool 结果
 *   紧跟它对应的 tool_calls，而 chat-completions 的 tool role 本身载不了图（spec/mcp-client.md 演进节）。
 */
export function foldToLlmMessages(
  state: FoldedSession,
  toolImages?: ReadonlyMap<string, ToolImageAttachment>,
): readonly ChatMessage[] {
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
        // `?? '{}'`：tool-call 块的 `input` 在契约里必填，故这是防御性兜底（`JSON.stringify(undefined)` 返回
        // undefined 会让 `arguments` 整个字段消失 ⇒ 协议 400）。不给「无参数」编造别的形状。
        function: { name: tc.toolName, arguments: jsonStringify(tc.input) ?? '{}' },
      })),
    }, message.content))
    for (const tc of toolCalls) {
      const callState = state.toolCalls?.get(tc.toolCallId)
      if (callState && 'output' in callState) {
        out.push({
          role: 'tool',
          tool_call_id: tc.toolCallId,
          content: toolResultContent(callState.output, tc.toolName, callState.images),
        })
        continue
      }
      /**
       * **断头调用**（`G2-64`）：这一条 `tool_call` **没有结果** —— 说明上一轮在它执行完之前就结束了
       * （用户中断 / 进程退出 / 崩）。两种做法里我们选后者：
       *
       * - ❌ 不补：OpenAI 兼容端对「assistant 带 tool_calls 却没有 tool 消息」**直接 400**
       *   （那一段对话就再也发不出去 —— 用户看到的是一句莫名其妙的协议错误）；
       * - ✅ 在**投影这一层**补一条**如实**的说明：日志保持「真正发生了什么」（没有结果就是没有结果），
       *   请求保持协议合法，模型也据此知道这次调用没跑（它会自己决定要不要重发）。
       *
       * **为什么不往日志里写一条合成的 `tool/result`**：那是**伪造发生过的事**（事件日志是真相，
       * 真相里这次调用没执行）；投影层的补法既不撒谎、又能出门。
       */
      out.push({
        role: 'tool',
        tool_call_id: tc.toolCallId,
        content: `（这次调用没有结果：上一轮在它执行完之前就结束了 —— 被中断或进程退出。要它的结果就重新发起这次调用。）`,
      })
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
  // 冻结（见 freezeMessage 的说明）：返回值是**派生历史**，就地改它等于悄悄改前缀缓存的前提
  return Object.freeze(out.map(freezeMessage))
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
