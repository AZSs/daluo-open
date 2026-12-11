import { appendEventLocked } from '../../event-log.ts'
/**
 * `denial-guard`：**循环中**的拒绝熔断（spec/policy.md「拒绝熔断」，2026-09-13 真跑后加固）。
 *
 * **为什么必须挪进循环**（真跑证据）：原先只在**结束门**（模型试图结束时的 completion-guard）
 * 检查，且连续计数是**尾部**语义——Run 5 里模型最长连续被拒 **10 次**、累计 17 次，却**一次提醒都没发**：
 * 它中途用只读命令做对照、末尾又调了成功的 `declare_unverifiable`，到门口时连续已归零；
 * 而累计 17 < 20 也没到止损线。也就是说：**只要模型最后收得住，熔断就永远沉默**，
 * 而它要拦的正是「正在打转」那一刻。
 *
 * **语义**（挪进循环后，「live 连续」就是准确信号，不需要「窗口峰值」那种为门口检查打的补丁）：
 * - 每批工具结果之后看一次 `countDenials`；
 * - **连续**拒绝跨过 `[3,5,8]` 档 → 各提醒一次（同一段连续里不重复；连续归零后重新计数）；
 * - **累计** ≥ 20 → 直接**中止**（`denial-loop-abandoned`）——不等模型自己收尾。
 */
import type { Step, StepOutcome } from '../scheduler.ts'
import { BUDGET_GUARD_STEP_ID } from '../../../agent/budget.ts'
import type { EventLog } from '../../event-log.ts'
import {
  DEFAULT_DENIAL_NUDGE_THRESHOLDS,
  DEFAULT_MAX_TOTAL_DENIALS,
  countDenials,
  denialNudgeText,
} from '../../../agent/denial.ts'

export const DENIAL_GUARD_STEP_ID = 'denial-guard'

export interface DenialGuardConfig {
  /** 只算本轮（装配方按 run 边界切；缺省 0 = 全日志）。 */
  fromSeq?: number
  /** 正常通过时回到哪一步（缺省回预算守门，与 tool-dispatch 的既有去向一致）。 */
  next?: string
  /** 累计拒绝上限（缺省 20，对齐 claudecode denialTracking）。 */
  maxTotal?: number
  /** 连续提醒档（缺省 [3,5,8]）。 */
  thresholds?: readonly number[]
}

export function createDenialGuardStep(config: DenialGuardConfig = {}): Step {
  const next = config.next ?? BUDGET_GUARD_STEP_ID
  const maxTotal = config.maxTotal ?? DEFAULT_MAX_TOTAL_DENIALS
  const thresholds = [...(config.thresholds ?? DEFAULT_DENIAL_NUDGE_THRESHOLDS)].sort((a, b) => a - b)
  const minThreshold = thresholds[0] ?? Number.POSITIVE_INFINITY
  const fromSeq = config.fromSeq ?? 0
  /** 本段连续里已提醒到哪一档（连续归零后重置——新的一段打转值得再提醒）。 */
  let nudgedAt = 0

  return {
    id: DENIAL_GUARD_STEP_ID,
    async run(_ctx, log: EventLog): Promise<StepOutcome> {
      const counts = countDenials(log.snapshot().filter((e) => e.seq > fromSeq))
      // 累计**先判**（与当前连续无关）：真跑里模型的典型形态是「撞一次 → 换个只读命令做对照 → 再撞」
      // ——连续永远到不了 3，只有累计能看出「它一直在撞」（Run 5：17 次拒绝、最长连续 10，交替分布）
      if (counts.total >= maxTotal) return { next: 'end', reason: 'denial-loop-abandoned' }
      if (counts.consecutive < minThreshold) {
        nudgedAt = 0 // 不再打转 → 重置（下次打转重新提醒）
        return { next }
      }
      const reached = thresholds.filter((t) => t <= counts.consecutive).at(-1) ?? 0
      if (reached <= nudgedAt) return { next } // 这一档已提醒过，不重复刷屏
      nudgedAt = reached
      const sessionId = log.state.sessionId
      if (sessionId !== undefined) {
        await appendEventLocked(log, {
          sessionId,
          ts: new Date().toISOString(),
          type: 'message/user',
          content: `[system 纠正] ${denialNudgeText(counts)}`,
        })
      }
      return { next, reason: `denial-nudged-${reached}` }
    },
  }
}
