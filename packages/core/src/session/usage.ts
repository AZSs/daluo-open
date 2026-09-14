/**
 * usage 聚合（读侧原语，spec/session-event.md 演进节）。
 *
 * `message/assistant.usage` 是**记录事实**（provider 回什么记什么，未回则不写）；
 * 本函数从事件序列**重算**总量——与「真相在日志、派生可重算」一致，不另存任何快照。
 *
 * 用途：`daluo usage` 命令、批阅报告、将来的成本看板（定价表仍未引入，见 spec/budget.md）。
 * **缺 usage 的 assistant 不计入**（`requests` 与 `withUsage` 分开报：前者是轮数，后者是有账的轮数）。
 */
import type { SessionEvent } from './event/schema.ts'

export interface UsageTotals {
  /** assistant 轮数（含无 usage 的）。 */
  requests: number
  /** 其中**带回 usage** 的轮数——`requests !== withUsage` 说明有轮次没有账（流式缺末块 usage 等）。 */
  withUsage: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** 缓存命中 token 合计；**一轮都没报 → undefined**（不伪造 0：否则「缺数据」会被算成 0% 命中）。 */
  cachedTokens?: number
  /** 思维链 token 合计；同上，一轮都没报 → undefined。 */
  reasoningTokens?: number
}

export function sumUsage(events: readonly SessionEvent[]): UsageTotals {
  const totals: UsageTotals = { requests: 0, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  for (const e of events) {
    if (e.type !== 'message/assistant') continue
    totals.requests += 1
    if (!e.usage) continue
    totals.withUsage += 1
    totals.promptTokens += e.usage.promptTokens
    totals.completionTokens += e.usage.completionTokens
    if (e.usage.cachedTokens !== undefined) totals.cachedTokens = (totals.cachedTokens ?? 0) + e.usage.cachedTokens
    if (e.usage.reasoningTokens !== undefined) totals.reasoningTokens = (totals.reasoningTokens ?? 0) + e.usage.reasoningTokens
  }
  totals.totalTokens = totals.promptTokens + totals.completionTokens
  return totals
}
