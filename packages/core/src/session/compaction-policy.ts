/**
 * 压缩策略的**单一来源**（红线③：`overflow`/`compaction` 是 step，不是写死在循环里的 if）。
 *
 * **为什么要有这个文件**（2026-10-15）：实测 `compactSession(` 有**三处**直接调用，各自带一份硬编码缺省
 * —— `agent/request-step.ts` 的 `?? 8`、`scheduler/steps/overflow.ts` 的 `?? 8`、`agent/council/tools.ts`
 * 的 `?? 6`：同一个业务事实（「压完保留几条」「连续压几次熔断」）散成了三份值，改一处必漂。
 * 结构门 `test/session/no-hardcoded-loop-branch.test.ts` 的 **R2** 现在按处数钉住它（引擎调用面只许 1 处、
 * 这些常量只许定义 1 次）。
 *
 * **口径**：本文件是「压几次 / 保留多少 / 清场后重置什么」的**唯一决定处**；三条驱动路径
 * （预算主动压 / 溢出紧急压 / 议会场末压）的语义**各不相同**（是否带 LLM 摘要、是否 `force`、是否逐次减半），
 * 那些差异**留在各自调用方**。不把三条路径合成一个函数 —— 它们的差异是真实的，合成只会把差异变成隐藏参数。
 */
import type { EventLog } from './event-log.ts'
import { compactSession, type CompactOptions, type CompactVerdict } from './compaction.ts'

/**
 * 连续压缩熔断上限。三家实读一致：claudecode `MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3`、
 * sirius `MAX_COMPACTION_FAILURES = 3`、codex 报错后优雅停（`session/turn.rs:534-544`）。
 */
export const MAX_COMPACTIONS = 3

/** 预算路径的缺省保留窗口（条数）。 */
export const DEFAULT_KEEP_MESSAGES = 8

/** 溢出路径逐次减半的**地板**（`minKeepMessages` 的缺省）。 */
export const MIN_KEEP_MESSAGES = 2

/**
 * 议会席位会话「场末压缩」的缺省保留窗口。
 *
 * **有意小于 `DEFAULT_KEEP_MESSAGES`**：席位会话是**项目级持久、跨场复用**的，压得更凶一点以控席位历史。
 * 该值此前是 `agent/council/tools.ts` 里的裸 `6`（同一个事实的第三份值）——收进来是为了**让它是个有名字的决定**，
 * 不是把它抹平。
 */
export const COUNCIL_KEEP_MESSAGES = 6

/** 预算路径的保留窗口：调用方配了就用，没配就用缺省。 */
export function keepForBudget(configured: number | undefined): number {
  return configured ?? DEFAULT_KEEP_MESSAGES
}

/** 溢出路径第 `attempt` 次尝试的保留窗口：逐次减半，地板 `floor`（缺省 `MIN_KEEP_MESSAGES`）。 */
export function keepForOverflowAttempt(base: number, attempt: number, floor: number = MIN_KEEP_MESSAGES): number {
  return Math.max(Math.floor(base / 2 ** (attempt - 1)), floor)
}

/** 压缩清场后的会话级重置（自动记忆去重 + 累计预算）—— 三条路径共用**同一份**语义。 */
export function resetMemoryAfterCompaction(session: { injected: Set<string>; used: number } | undefined): void {
  if (session === undefined) return
  session.injected.clear()
  session.used = 0
}

/** **唯一**的引擎调用面：三条驱动路径都经它 ⇒ `compactSession(` 在全仓只有一处调用。 */
export async function compactOnce(log: EventLog, options: CompactOptions): Promise<CompactVerdict> {
  return compactSession(log, options)
}
