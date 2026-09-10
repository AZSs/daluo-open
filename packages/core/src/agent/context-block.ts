/**
 * 动态附加上下文块（对齐 claudecode：动态内容走 user 侧独立 context 消息，不进静态 system 前缀）。
 * 用途：会话级指令、显式附注、相关记忆/文档注入点（扩展 ContextPart 种类即可）。
 * 每个块 = 一条 role:user 消息（纯文本、带预算、不落事件日志——进程内每轮组装）。注入位置 = 当前 user turn 之前。
 */
import type { ChatMessage } from '../llm/client.ts'

/** 单块最大字符（超限截断 + 提示）。 */
export const MAX_CONTEXT_BLOCK_CHARS = 4000
/** 自动相关记忆：每轮最多注入条数（缺省 5，对齐 claudecode relevant_memories ≤5）。 */
export const MAX_AUTO_MEMORY_TURN_FACTS = 5
/** 自动相关记忆：每会话累计注入上限（超出停止，防长会话反复注入同批约定噪音）。 */
export const MAX_AUTO_MEMORY_SESSION_FACTS = 20

/** 一个动态上下文条目（扩展点：后续加记忆/文档 = push 新 kind）。 */
export interface ContextPart {
  kind: string
  text: string
}

/** 把 parts 拼成一段 context 块文本（每块独立标记 + 预算截断；空 → undefined）。 */
export function buildContextBlock(parts: readonly ContextPart[]): string | undefined {
  const blocks: string[] = []
  for (const p of parts) {
    const t = p.text.trim()
    if (!t) continue
    const body = t.length > MAX_CONTEXT_BLOCK_CHARS
      ? `${t.slice(0, MAX_CONTEXT_BLOCK_CHARS)}\n…[附加上下文已截断]`
      : t
    blocks.push(`[context:${p.kind}]\n${body}`)
  }
  return blocks.length > 0 ? blocks.join('\n\n') : undefined
}

/** 单条会话指令块（上一版进 system 的 task，现移出为动态块——B 静态稳定化）。 */
export function contextNotePart(note: string): ContextPart {
  return { kind: 'session-instruction', text: note }
}

/** 把 context 块作为独立 user 消息注入到 messages：前插到「最近的 user 消息」之前（claudecode 同序）。
 *  tool 循环里末条是 tool role（tool result 之后），不能 push 到末尾（会被误读为新 user 指令）——
 *  必须回溯到最近的 user turn 前插。无 user 消息（异常）才追加末尾兜底。 */
export function injectUserContext(messages: readonly ChatMessage[], block: string | undefined): ChatMessage[] {
  if (!block) return [...messages]
  const ctxMsg: ChatMessage = { role: 'user', content: block }
  const arr = [...messages]
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i]?.role === 'user') {
      arr.splice(i, 0, ctxMsg)
      return arr
    }
  }
  arr.push(ctxMsg)
  return arr
}
