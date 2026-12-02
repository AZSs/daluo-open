/**
 * 检索打分与摘录的**单点**（`spec/doc-retrieval.md` 决策 5）。
 *
 * 为什么单独一份：`session_search` 与 `docs_search` 必须用同一套口径——两套打分必然漂
 * （本仓已因「两份枚举 / 两份清单」吃过多次亏）。会话检索额外给 user 文本 +1，那是**调用方**传
 * `bonus` 的事，不写进这里。
 */

/** 整串命中 +3、每个 term 命中 +1、`bonus` 由调用方按来源加权。 */
export function scoreText(text: string, terms: readonly string[], query: string, bonus = 0): number {
  const lower = text.toLowerCase()
  let score = 0
  if (lower.includes(query.toLowerCase())) score += 3
  for (const t of terms) {
    if (lower.includes(t.toLowerCase())) score += 1
  }
  return score > 0 ? score + bonus : 0
}

/** 首个命中位置 ±80 字符的 snippet；没命中就从头截。 */
export function snippetOf(text: string, terms: readonly string[], query: string): string {
  const lower = text.toLowerCase()
  let idx = lower.indexOf(query.toLowerCase())
  if (idx < 0) {
    for (const t of terms) {
      const i = lower.indexOf(t.toLowerCase())
      if (i >= 0) {
        idx = i
        break
      }
    }
  }
  if (idx < 0) idx = 0
  const start = Math.max(0, idx - 40)
  const end = Math.min(text.length, idx + 80)
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '')
}
