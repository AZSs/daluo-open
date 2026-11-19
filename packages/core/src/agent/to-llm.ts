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
import { SESSION_READ, SESSION_SEARCH } from './tools/names.ts'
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
/**
 * 给序列化后的工具结果应用**投影裁剪**（`compaction/prune`，`P0-4`）：头 + 尾 + 裁剪标记。
 *
 * 只影响「喂给模型的那份」；`tool/result` 事件原文不动（真相不丢，读侧/事后审计仍拿得到全文）。
 * 标记如实说「原文还在日志里」并给出**可执行**的回查手段（`session_search` 命中 file#seq →
 * `session_read` 按 seq 原样读回；`P0-5` 起检索面已含 tool/result）。
 */
export function clipToolResultText(
  serialized: string,
  clipped: { headChars: number; tailChars: number },
): string {
  const 头 = serialized.slice(0, clipped.headChars)
  const 尾 = clipped.tailChars > 0 ? serialized.slice(-clipped.tailChars) : ''
  const 裁掉 = serialized.length - 头.length - 尾.length
  return `${头}\n…[已裁剪 ${裁掉} 字符：原文仍完整保留在会话日志里——${SESSION_SEARCH} 可检索、${SESSION_READ} 按 seq 读回]\n${尾}`
}

function toolResultContent(
  output: unknown,
  toolName: string,
  images?: readonly ToolResultImage[],
  clipped?: { headChars: number; tailChars: number },
): string {
  const serialized = jsonStringify(normalizeToolResultOutput(output, toolName, (images?.length ?? 0) > 0))
  // 归一化已覆盖 undefined/null/纯空白；serialized 仍可能是 undefined（函数/symbol 类产物）或空白，
  // 故这条是**真守卫**而非形式检查——不满足就退到带工具名的占位文案。
  if (serialized === undefined || serialized.trim() === '') return jsonStringify(emptyToolResultText(toolName)) ?? '""'
  if (clipped !== undefined && serialized.length > clipped.headChars + clipped.tailChars) {
    return clipToolResultText(serialized, clipped)
  }
  return serialized
}

/**
 * 一条用户消息的投影（刀72）：没有图就**保持纯字符串**（老形态一字不改——前缀缓存与既有判据都按它写），
 * 有图才做成 `[text, ...image_url]` 多分片。
 *
 * 三种情形都要说得清：
 * ① 附上了：文本 + 图；
 * ② 一张都没附上（模型没声明视觉 / 全被上限拦住）：**纯文本 + 一句说明**——不说明的话，模型会以为
 *    用户只是说了句话，而用户以为它看过了图，两边都错；
 * ③ `dataUrls` 非空但 `skippedNote` 也在（部分附上）：图附上、说明一起带，别把「有 3 张没发」吞掉。
 */
function 用户消息投影(text: string, 图?: ToolImageAttachment): ChatMessage {
  if (图 === undefined) return { role: 'user', content: text }
  const 说明 = 图.skippedNote === undefined ? '' : `\n\n[用户附的图片未随请求发送] ${图.skippedNote}`
  if (图.dataUrls.length === 0) return { role: 'user', content: `${text}${说明}` }
  return {
    role: 'user',
    content: [
      { type: 'text' as const, text: `${text}${说明}` },
      ...图.dataUrls.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
    ],
  }
}

/**
 * @param toolImages 这次请求**要附的工具结果图**（`planToolImages` 的产物，key = toolCallId）。
 *   图附在**整轮工具消息之后**的一条 user 消息里——不能插在 tool 消息之间：OpenAI 要求每条 tool 结果
 *   紧跟它对应的 tool_calls，而 chat-completions 的 tool role 本身载不了图（spec/mcp-client.md 演进节）。
 * @param userImages 这次请求**要附的用户消息图**（`planUserImages` 的产物，key = 消息下标，刀72）。
 *   与工具图不同，它**就地**把那条 user 消息变成多分片（`text` + 若干 `image_url`）——用户说的那句话
 *   和图本来就是一件事，拆成两条消息会让模型把「这张图」与「这句话」对错位。
 */
export function foldToLlmMessages(
  state: FoldedSession,
  toolImages?: ReadonlyMap<string, ToolImageAttachment>,
  userImages?: ReadonlyMap<number, ToolImageAttachment>,
): readonly ChatMessage[] {
  const out: ChatMessage[] = []
  for (const [i, message] of state.messages.entries()) {
    if (message.role === 'user') {
      out.push(用户消息投影(message.content, userImages?.get(i)))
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
          content: toolResultContent(callState.output, tc.toolName, callState.images, callState.clipped),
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
 * 把**这一条 assistant 事件自己的**思维链分片挂上去（spec/llm-transport.md 演进3）。
 *
 * 只有**带工具调用的助手轮**才挂：provider 要回传的是「思考模式下那轮工具调用」的推理；
 * 纯文本轮挂上去没有依据（上游未要求），还会让请求体变大。
 *
 * **口径是「每一轮各自挂自己的」，不是「只挂最后一轮」**（2026-10-15 收口）：思维链自 2026-09-16
 * 改判后**落日志**（每条助手轮自带 `reasoning` 分片），跨进程续跑时更早的轮次同样拿得到自己的推理；
 * 只挂最后一轮会让「带工具回用的历史轮次」缺字段——上游在思考模式下判它 400。
 * 此处曾经有过一个 `attachReasoningToLastToolTurn`（只挂最后一轮）+ 它自己的单测，两者断言的语义
 * 与本函数**相反**且已无生产调用点 ⇒ 已删除，别照它改回来（判据见
 * `test/agent/thinking-roundtrip.test.ts` 的「更早那轮**也**回传它自己的」）。
 */
function withReasoningPart<T extends ChatMessage>(message: T, parts: readonly ContentPart[]): T {
  if (message.role !== 'assistant' || message.tool_calls === undefined || message.tool_calls.length === 0) return message
  const reasoning = parts.filter(isReasoningPart).map((p) => p.text).join('')
  return reasoning === '' ? message : ({ ...message, reasoning_content: reasoning } as T)
}
