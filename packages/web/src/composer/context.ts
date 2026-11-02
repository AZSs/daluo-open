/**
 * 上下文 / 用量芯片（旧 `page.js:2913-2953` 的 `renderCtx` + `loadContextWindow`）的纯逻辑。
 *
 * 分子两条来源，口径不同**必须分得清**：
 * ① 实测 = 最近一次 `message/assistant` 的 `usage.promptTokens`（SSE 里真回来的数）；
 * ② 估算 = `GET /tokens` 的 `totalTokens` 兜底（前端只有增量事件，算不了估算 —
 *    `spec/token-meter.md` §Solution 2：估算一律来自服务端）。
 * 估算态数字前加 `~`：那个数是估的，不该被读成实测。
 *
 * 分母 = `store.contextWindow`（`GET /provider` 的窗口；取不到就是 null ⇒ **不画芯片**，不编分母）。
 */
import { ctxPercent } from '../core/ctx.ts'
import { compactTokens } from '../core/usage.ts'

import type { Ev } from '../lib/types.ts'

/** 最近一次请求的上下文（prompt tokens）：从后往前找带 usage 的 assistant 事件（多个时取最后一个）。 */
export function latestPromptTokens(events: readonly Ev[]): number | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event === undefined || event.type !== 'message/assistant') continue
    const usage = event.usage
    if (typeof usage !== 'object' || usage === null) continue
    const promptTokens = (usage as { promptTokens?: unknown }).promptTokens
    if (typeof promptTokens === 'number' && isFinite(promptTokens) && promptTokens >= 0) return promptTokens
  }
  return null
}

/** `GET /tokens` 回包 → 估算总量（`measureSessionTokens` 的 totalTokens）；形状不对返回 null。 */
export function snapshotTokens(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) return null
  const total = (payload as { totalTokens?: unknown }).totalTokens
  return typeof total === 'number' && isFinite(total) && total >= 0 ? total : null
}

export interface ContextChip {
  text: string
  title: string
  percent: number
  /** true = 用估算兜底（文案加 `~`）。 */
  estimated: boolean
}

/** 芯片内容；分母缺失（窗口取不到）返回 null ⇒ 不画。 */
export function contextChip(input: {
  events: readonly Ev[]
  window: number | null
  estimate: number | null
}): ContextChip | null {
  const measured = latestPromptTokens(input.events)
  const used = measured ?? input.estimate
  const percent = ctxPercent(used, input.window) as number | null
  if (percent === null || used === null) return null
  const window = input.window ?? 0
  const estimated = measured === null
  return {
    text: `上下文 ${estimated ? '~' : ''}${percent}%`,
    title: estimated
      ? `估算的上下文压力 ${compactTokens(used)} / 窗口 ${compactTokens(window)}`
      : `最近一次请求的上下文 ${compactTokens(used)} / 窗口 ${compactTokens(window)}`,
    percent,
    estimated,
  }
}
