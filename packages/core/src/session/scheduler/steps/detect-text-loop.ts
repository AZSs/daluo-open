/**
 * detect-text-loop step（spec/scheduler.md 决策 3：分支是具名 step，不是 if）。
 * 读 fold 态最近 assistant 文本，命中重复 → 回 recover-text-loop；未命中 → nextOnMiss。
 *
 * **接真实主链（2026-09-14，spec/scheduler.md 演进节）**：装在 request 的**文本出口**
 * （`runner.ts` 的 `createRequestStep({ textNext: DETECT_TEXT_LOOP_STEP_ID })`），
 * 未命中才交给完成契约（completion-guard）。原「不接」的理由是「单轮生成即停，结构上无
 * ≥3 条连续文本源」——completion-guard 缺省开启后**该前提被证伪**：它会把文本出口回归
 * request 并 append `[system 纠正]`（`completion-guard.ts:512-523`），纠正循环本身就会
 * 造出连续多段 assistant 文本。此时若模型每次纠正都回同一段文本，纠正只是重复同一句话
 * （同样的输入 → 同样的输出），没有别的信号打破它——textLoop 补的就是这一口。
 */
import type { Step, StepContext, StepOutcome } from '../scheduler.ts'
import { detectTextLoop, extractTextRuns } from './text-loop.ts'
import { RECOVER_TEXT_LOOP_STEP_ID } from './recover-text-loop.ts'
import type { EventLog } from '../../event-log.ts'

/** 该 step 的 id（AgentRunner 装配 + request step 的文本出口都指向它）。 */
export const DETECT_TEXT_LOOP_STEP_ID = 'detect-text-loop'

export interface DetectTextLoopStepConfig {
  /** 连续重复多少条判定为 textLoop。 */
  triggerCount?: number
  /** 命中后下一步（默认 recover-text-loop）。 */
  nextOnHit?: string
  /** 未命中后下一步（缺省 `completion-guard`：文本出口的下一道闸）。 */
  nextOnMiss?: string
}

export function detectTextLoopStep(config: DetectTextLoopStepConfig = {}): Step {
  const triggerCount = config.triggerCount ?? 3
  const nextOnHit = config.nextOnHit ?? RECOVER_TEXT_LOOP_STEP_ID
  const nextOnMiss = config.nextOnMiss ?? 'completion-guard'
  return {
    id: DETECT_TEXT_LOOP_STEP_ID,
    run: async (_ctx: StepContext, log: EventLog): Promise<StepOutcome> => {
      const hit = detectTextLoop(extractTextRuns(log.state.messages), triggerCount)
      return hit
        ? { next: nextOnHit, reason: 'text-loop' }
        : { next: nextOnMiss }
    },
  }
}
