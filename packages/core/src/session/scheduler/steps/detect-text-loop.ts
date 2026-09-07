/**
 * detect-text-loop step（spec/scheduler.md 决策 3：分支是具名 step，不是 if）。
 * 读 fold 态最近 assistant 文本，命中重复 → 回 recover-text-loop；未命中 → 交给 tool-dispatch。
 */
import type { Step, StepContext, StepOutcome } from '../scheduler.ts'
import { detectTextLoop, extractTextRuns } from './text-loop.ts'
import type { EventLog } from '../../event-log.ts'

export interface DetectTextLoopStepConfig {
  /** 连续重复多少条判定为 textLoop。 */
  triggerCount?: number
  /** 命中后下一步（默认 recover-text-loop）。 */
  nextOnHit?: string
  /** 未命中后下一步（默认 tool-dispatch）。 */
  nextOnMiss?: string
}

export function detectTextLoopStep(config: DetectTextLoopStepConfig = {}): Step {
  const triggerCount = config.triggerCount ?? 3
  const nextOnHit = config.nextOnHit ?? 'recover-text-loop'
  const nextOnMiss = config.nextOnMiss ?? 'tool-dispatch'
  return {
    id: 'detect-text-loop',
    run: async (_ctx: StepContext, log: EventLog): Promise<StepOutcome> => {
      const hit = detectTextLoop(extractTextRuns(log.state.messages), triggerCount)
      return hit
        ? { next: nextOnHit, reason: 'text-loop' }
        : { next: nextOnMiss }
    },
  }
}
