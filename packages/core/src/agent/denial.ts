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
import { DECLARE_UNVERIFIABLE } from './tools/names.ts'

/** deny 结果的渲染前缀（dispatch 写、**只给人读**；识别请用下面的 `POLICY_DENY_CODE`）。 */
export const POLICY_DENY_PREFIX = '权限拒绝：'

/**
 * 「这条工具结果是被**策略拒绝**的」的**结构化标记**（`G10-25` 元教训：*边界必须用可表达的类型写出来*）。
 *
 * 上游那条事故的根因正是「结果类型只能表达**一袋子子串**」：判「某类失败」靠文案前缀 / 整行文本，
 * 于是文案一改、或别的东西**恰好长得像**，判定就错（它修法是把规则升成结构 `RunnerFailureRule`）。
 * 本仓此前就踩在同一条线上：`isDeniedToolResult` 靠 `权限拒绝：` 前缀判 —— 一个**正常**结果只要恰好
 * 以这串开头，就会被算成「又被拒了一次」（换来一串假的熔断提醒）。
 *
 * 现在：**有结构就以结构为准**（`code`），前缀只负责人读 + **老日志兜底**（本字段引入前的会话）。
 */
export const POLICY_DENY_CODE = 'policy-denied'

/**
 * 把一段**已经是人读文案**的拒绝渲染升成结构：`error` **逐字不变**（既有文案判据不破），
 * 另外带上 `code`（识别用）与 `reason`（结构化原因，不用再从文案里切）。
 */
export function asPolicyDenied(error: string, reason?: string): { error: string; code: string; reason: string } {
  const 原因 = reason ?? (error.startsWith(POLICY_DENY_PREFIX) ? error.slice(POLICY_DENY_PREFIX.length) : error)
  return { error, code: POLICY_DENY_CODE, reason: 原因 }
}

/** 从工具结果里取结构化 `code`（没有就是老日志 / 非对象结果）。 */
function codeOf(output: unknown): unknown {
  if (typeof output !== 'object' || output === null) return undefined
  return (output as { code?: unknown }).code
}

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

/**
 * 某条工具结果是否是「被策略拒绝」：**有结构就以结构为准**，没有结构（老日志）才回落到文案前缀。
 *
 * 为什么不是「只看前缀」：那正是上游事故的形态 —— 正常结果只要**恰好**以那串前缀开头就被算成拒绝。
 * 为什么还留前缀兜底：本字段引入前的会话日志里只有文案；不兜底就等于老会话的拒绝计数静默失效。
 */
export function isDeniedToolResult(output: unknown): boolean {
  const code = codeOf(output)
  if (code !== undefined) return code === POLICY_DENY_CODE
  if (typeof output === 'string') return output.startsWith(POLICY_DENY_PREFIX)
  if (typeof output === 'object' && output !== null && 'error' in output) {
    const error = (output as { error?: unknown }).error
    return typeof error === 'string' && error.startsWith(POLICY_DENY_PREFIX)
  }
  return false
}

function reasonOf(output: unknown): string | undefined {
  // 结构化的原因优先（文案怎么渲染都不影响它）；没有结构才回落到「切前缀」
  if (typeof output === 'object' && output !== null) {
    const { code, reason } = output as { code?: unknown; reason?: unknown }
    if (code === POLICY_DENY_CODE && typeof reason === 'string') return reason
  }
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

/** 提醒阈值（与 repeat-reminder 的 [3,5,8] 同 idiom）：连续拒绝到这几档各提醒一次。 */
export const DEFAULT_DENIAL_NUDGE_THRESHOLDS: readonly number[] = [3, 5, 8]

/**
 * 提醒文案（**单一来源**：循环中的 `denial-guard` 与结束门的 `completion-guard` 共用）。
 * 点名「连续几次 + 累计几次 + 最近一次原因」，并给出**两条出路**（说明卡点 / 换路径）。
 */
export function denialNudgeText(counts: DenialCounts): string {
  const reason = counts.lastReason === undefined ? '' : `，最近一次：${counts.lastReason}`
  return `你已经被连续拒绝了 ${counts.consecutive} 次（本轮累计 ${counts.total} 次）${reason}。`
    + '停下来说明卡点，或换一条**不被拒绝**的路径——换着参数反复撞同一类拒绝不会成功；'
    + `确实需要越界操作就把它作为受阻原因报给用户（或登记 ${DECLARE_UNVERIFIABLE}）。`
}

/** 是否已构成「拒绝回环」（连续或累计越限）。 */
export function denialLoopActive(
  counts: DenialCounts,
  limits: { maxConsecutive?: number; maxTotal?: number } = {},
): boolean {
  return counts.consecutive >= (limits.maxConsecutive ?? DEFAULT_MAX_CONSECUTIVE_DENIALS)
    || counts.total >= (limits.maxTotal ?? DEFAULT_MAX_TOTAL_DENIALS)
}

/**
 * 「没有交互通道、已按拒绝收尾」的**单点标记**（`L-01` 飞书渠道要用它判断"这一轮是不是因为
 * 没法审批而被拒")。
 *
 * 为什么是常量：文案改一处、判定就静默失联（本文件开头记的正是这类漂移）。产出方
 * `permission-ask-flow.ts` 与识别方（服务端 `/chat` 的计数）都引用它。
 */
export const 无通道拒绝标记 = '无交互通道，已拒绝——fail-safe'

/**
 * 判断一条工具结果是不是「无通道拒绝」。
 *
 * 结果形状有两种：`dispatch` 的 error 正文（string），或 `tool/result.output`（可能包一层对象）。
 * 只认标记串，不做前缀猜测——`POLICY_DENY_PREFIX` 那条教训（正常结果恰好长得像前缀）在这里同样成立。
 */
export function 是无通道拒绝(output: unknown): boolean {
  if (typeof output === 'string') return output.includes(无通道拒绝标记)
  if (output === null || typeof output !== 'object') return false
  const 记录 = output as Record<string, unknown>
  if (typeof 记录.output === 'string') return 记录.output.includes(无通道拒绝标记)
  if (typeof 记录.error === 'string') return 记录.error.includes(无通道拒绝标记)
  try {
    return JSON.stringify(output).includes(无通道拒绝标记)
  } catch {
    return false
  }
}
