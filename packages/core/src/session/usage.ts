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

/**
 * **旁路 LLM 调用**的 token 账（`P1-39` 步一，2026-10-21）。
 *
 * 为什么必须与 `UsageTotals` **分成两个口径**：`UsageTotals.requests` 的语义是「对话轮」
 * （分母用于命中率与「平均每轮成本」）。把记忆提取这类旁路调用并进去，会让那个分母失真
 * —— 「本题一次/累加/估算必须分字段」是同一条纪律。
 *
 * 为什么它此前根本不存在：`sumUsage` 只消费 `message/assistant.usage`，而提取是 turn 边界的
 * **自己的一次请求**（`[{role:'user', content: 拍平的整个会话}]`），它的账落在 `memory/extract.usage` 上
 * —— 于是唯一的账单出口系统性少算这笔。同族的 `verify/verdict` 早就带 usage。
 *
 * 当前来源只有一处（`memory/extract`）；新增旁路调用时**在 `旁路事件` 里登记**，别另起聚合。
 */
export interface SideCallTotals {
  /** 旁路调用次数（含没拿到 usage 的那些）。 */
  calls: number
  /** 其中**带回 usage** 的次数——`calls !== withUsage` 说明有调用没账。 */
  withUsage: number
  /**
   * 其中**抛错**的次数（事件带 `error`）。
   *
   * **为什么与「没账」分开数**（2026-10-23）：`memory/extract` 的字段是**可选**的，于是「这次没账」
   * 有三种完全不同的原因——①日志写这行字的时候**这个字段还不存在**（早于 `P1-39` 步一）；②provider
   * 回了内容但没回 usage；③调用自己抛错（`error`）。只有③在日志里可判、也只有③可行动。
   * 85 份真日志里 68 次没账：65 次是①、3 次是③——一律报成「没拿到 usage」，读的人会去查 provider。
   */
  errored: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** 一次都没报 → undefined（不伪造 0）。 */
  cachedTokens?: number
}

/** 落在事件上的**旁路调用账**来源（一处登记；扩展时只加这里）。 */
const 旁路事件 = ['memory/extract'] as const

export function sumSideCalls(events: readonly SessionEvent[]): SideCallTotals {
  const totals: SideCallTotals = { calls: 0, withUsage: 0, errored: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  for (const e of events) {
    if (!(旁路事件 as readonly string[]).includes(e.type)) continue
    const usage = 'usage' in e ? e.usage : undefined
    totals.calls += 1
    if ('error' in e && e.error !== undefined) totals.errored += 1
    if (usage === undefined) continue
    totals.withUsage += 1
    totals.promptTokens += usage.promptTokens
    totals.completionTokens += usage.completionTokens
    if (usage.cachedTokens !== undefined) totals.cachedTokens = (totals.cachedTokens ?? 0) + usage.cachedTokens
  }
  totals.totalTokens = totals.promptTokens + totals.completionTokens
  return totals
}
