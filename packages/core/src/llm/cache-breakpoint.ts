/**
 * **显式缓存断点**（`G1-03`，`spec/llm-transport.md` 演进「显式断点」）。
 *
 * **缺陷对象**：本仓请求体里从来没有 `cache_control` —— 实测代价记在 `spec/llm-transport.md:189`：
 * Anthropic 系端点 `claude-opus-4-6` **10952 prompt tokens 命中 0**（「11k 也不给 ⇒ 要显式断点」）。
 * 而 DeepSeek / OpenAI 系是**自动前缀缓存**（唯一杠杆是前缀稳定）—— 对它们打断点**不带来收益**。
 *
 * **因此这不是通用解**（spec 原话「别把断点式当通用解」）：本模块只在**声明需要断点的路线**上装饰。
 * 在 `G7-01`/`G7-02`（路由能力声明矩阵）落地前，声明只有一种形态：用户显式打开
 * `DALUO_LLM_CACHE_BREAKPOINTS`（缺省关）。
 *
 * **为什么只放一个标记、且放在最后一条「有正文的消息」上**：断点的语义是「**到此为止**整段前缀可缓存」。
 * 放在增长点的尾部 ⇒ 下一轮请求的长前缀能命中上一轮写下的那一段；标记随对话尾部移动，**前面一个字节都不动**
 *（这正是本仓「历史只追加」纪律与缓存兼容的原因）。
 *
 * **它只是线上形状**：装饰只发生在**发出去的那一份**上，**不进指纹、不进日志、不进 fold**
 *（否则每轮指纹都会变，缓存断裂归因会天天报假阳）。
 */
import type { ChatMessage } from './client.ts'

/** Anthropic 系的最小可缓存前缀（Opus/Sonnet 1024）。低于它打断点只是白挂一个字段。 */
export const CACHE_BREAKPOINT_MIN_TOKENS = 1024

/** 前缀够不够大到值得挂断点。 */
export function worthCacheBreakpoint(estimatedPrefixTokens: number): boolean {
  return estimatedPrefixTokens >= CACHE_BREAKPOINT_MIN_TOKENS
}

/**
 * 给**最后一条有正文的消息**挂一个 `cache_control` 断点（纯函数；返回新数组，不改输入）。
 *
 * 找不到可挂的消息（全是空内容 / 末尾只有 tool 调用）⇒ **原样返回**（不硬塞一个空文本块 —— 那会改变
 * 请求语义，比没有断点更糟）。
 */
export function withCacheBreakpoint(messages: readonly ChatMessage[]): readonly ChatMessage[] {
  let 目标 = -1
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]!
    // **只考虑 user / assistant**：`tool` role 的 content 在 OpenAI 形状里是**纯字符串**，
    // 把它改成内容块数组是**不合法的请求**（比没有断点更糟）。所以尾巴是工具结果时往回找。
    if (m.role !== 'user' && m.role !== 'assistant') continue
    if (typeof m.content === 'string' && m.content !== '') {
      目标 = i
      break
    }
    if (Array.isArray(m.content) && m.content.length > 0) {
      目标 = i
      break
    }
  }
  if (目标 < 0) return messages
  const m = messages[目标]!
  const 正文 = m.content
  if (正文 === null) return messages
  const 装饰 = Array.isArray(正文)
    // 数组形态（多模态）：挂在最后一个块上
    ? { ...m, content: 正文.map((p, i) => (i === 正文.length - 1 ? { ...p, cache_control: EPHEMERAL } : p)) }
    : { ...m, content: [{ type: 'text' as const, text: 正文, cache_control: EPHEMERAL }] }
  return [...messages.slice(0, 目标), 装饰 as ChatMessage, ...messages.slice(目标 + 1)]
}

/** 唯一一种断点：短 TTL（Anthropic `ephemeral`）。要 1h TTL 得另开一档，等真有消费方再说。 */
const EPHEMERAL = { type: 'ephemeral' as const }
