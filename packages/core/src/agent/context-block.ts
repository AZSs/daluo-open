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
/**
 * 自动相关记忆：**单条正文**的显示上限（字符）。
 *
 * 为什么除了整块 4000 还要一条一条限：整块截断是**从尾部砍**，一条写坏的超长记忆会把同块里
 * 后面那几条（往往才是真正需要的）整段切掉。写入侧另有 2000 字硬上限（`MAX_MEMORY_CONTENT_CHARS`），
 * 但**存量日志里的超长条目**改不了，所以注入侧按条兜一层。`400` 与记忆检索工具的显示上限一致。
 */
export const MAX_AUTO_RECALL_FACT_CHARS = 400

/** 自动召回块里单条正文的截断（按条，见 `MAX_AUTO_RECALL_FACT_CHARS`）。 */
export function truncateAutoRecallFact(content: string): string {
  return content.length > MAX_AUTO_RECALL_FACT_CHARS
    ? `${content.slice(0, MAX_AUTO_RECALL_FACT_CHARS)}…（已截断，全文用记忆检索看）`
    : content
}

/**
 * 召回结果的结构契约（注入侧视角）：时间字段可选——没有就不显示年龄，**不编造**。
 * 定义在 `session/memory-facts.ts`（与年龄/语义时间同源，`G4-53`），这里转出给 agent 层用。
 */
export type { RecalledFact } from '../session/memory-facts.ts'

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

/** 注：曾经的 `injectUserContext`（把块插在「最后一个 user 消息之前」）已随 `spec/system-prompt.md`
 *  决策 7 删除——块改为**落日志**（`context/injected` + fold 渲染），不再往 messages 里临时插。 */

/**
 * 上下文块**要不要注入**（纯函数，2026-09-22 自审轻项修正）。
 *
 * 原先只跟**最后一条** `context` 块逐字比：于是「本轮有提醒（块 = A+提醒）→ 下轮提醒消费掉（块 = A）」
 * 会**来回各追加一次** —— 多两条 `context/injected`，而且**前缀从该点起重算**（缓存白炸一次）。
 * 改成跟**最近 `window` 条**比：同一份块出现过就不再重复注入（去重窗口有界，防「很久以前注入过」
 * 把后来的新块吃掉）。
 */
export const CONTEXT_DEDUPE_WINDOW = 5

export function shouldInjectContext(
  history: readonly string[],
  block: string,
  window = CONTEXT_DEDUPE_WINDOW,
): boolean {
  const 近期 = history.slice(Math.max(0, history.length - window))
  // 判「已经有过」：逐字相等，**或**它是一份更长版本的前缀——后者正是提醒进出那一幕
  // （历史上是 `A+提醒`，这一轮提醒被消费掉只剩 `A` ⇒ 没有新信息，不该再注入一次）。
  return !近期.some((已注入) => 已注入 === block || 已注入.startsWith(block))
}
