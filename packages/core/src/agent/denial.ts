/**
 * 权限拒绝的识别与计数（spec/policy.md「拒绝熔断」，对齐 claudecode `denialTracking.ts`）。
 *
 * **为什么要这一步**：今天是「模型可以换着参数一路撞拒绝」——`repeat-reminder` 只判
 * 「同工具 + 规范化同参数」的**重复**（`repeat-reminder.ts` 阈值 [3,5,8]），`completion-guard`
 * 管的是「没声明完成 / 没验证」，两者都不管「被策略拒了多少次」。参照里 `maxConsecutive: 3`
 * / `maxTotal: 20` 就是堵这个。
 *
 * **前缀是单一来源**：dispatch 把 deny 渲染成 `权限拒绝：<reason>`（tool-dispatch），
 * 这里用同一个常量去识别——两处各写一份字面量，改一处就会静默失联（本仓禁止这类漂移）。
 */
import type { SessionEvent } from '../session/event/schema.ts'

/** deny 结果的渲染前缀（dispatch 写、这里读；唯一来源）。 */
export const POLICY_DENY_PREFIX = '权限拒绝：'

/** 连续被拒上限（参照 `maxConsecutive=3`）：越过即视为「在撞墙」，先强提醒。 */
export const DEFAULT_MAX_CONSECUTIVE_DENIALS = 3
/** 累计被拒上限（参照 `maxTotal=20`）：越过即视为拒绝回环，如实止损。 */
export const DEFAULT_MAX_TOTAL_DENIALS = 20

export interface DenialCounts {
  /** **尾部**连续被拒次数（中间有成功/非拒绝结果即归零）——「现在还卡着吗」。 */
  consecutive: number
  /** 窗口内累计被拒次数。 */
  total: number
  /** 最后一次拒绝的原因（去掉前缀），供提醒文案点名卡点。 */
  lastReason?: string
}

/** 某条工具结果是否是「被策略拒绝」（结构判据，不靠文案猜测）。 */
export function isDeniedToolResult(output: unknown): boolean {
  if (typeof output === 'string') return output.startsWith(POLICY_DENY_PREFIX)
  if (typeof output === 'object' && output !== null && 'error' in output) {
    const error = (output as { error?: unknown }).error
    return typeof error === 'string' && error.startsWith(POLICY_DENY_PREFIX)
  }
  return false
}

function reasonOf(output: unknown): string | undefined {
  const raw = typeof output === 'string'
    ? output
    : typeof output === 'object' && output !== null && 'error' in output
      ? (output as { error?: unknown }).error
      : undefined
  if (typeof raw !== 'string' || !raw.startsWith(POLICY_DENY_PREFIX)) return undefined
  return raw.slice(POLICY_DENY_PREFIX.length)
}

/**
 * 统计窗口内的拒绝次数。**只看工具结果**（`tool/result`）：
 * 连续计数用**尾部**语义——中途成功过一次就不算「还在撞墙」。
 */
export function countDenials(events: readonly SessionEvent[]): DenialCounts {
  let consecutive = 0
  let total = 0
  let lastReason: string | undefined
  for (const event of events) {
    if (event.type !== 'tool/result') continue
    if (isDeniedToolResult(event.output)) {
      consecutive += 1
      total += 1
      lastReason = reasonOf(event.output) ?? lastReason
    } else {
      consecutive = 0 // 有别的结果落地 → 不再「连续被拒」
    }
  }
  return { consecutive, total, ...(lastReason === undefined ? {} : { lastReason }) }
}

/** 是否已构成「拒绝回环」（连续或累计越限）。 */
export function denialLoopActive(
  counts: DenialCounts,
  limits: { maxConsecutive?: number; maxTotal?: number } = {},
): boolean {
  return counts.consecutive >= (limits.maxConsecutive ?? DEFAULT_MAX_CONSECUTIVE_DENIALS)
    || counts.total >= (limits.maxTotal ?? DEFAULT_MAX_TOTAL_DENIALS)
}
