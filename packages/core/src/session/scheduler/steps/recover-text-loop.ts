/**
 * recover-text-loop step（spec/scheduler.md 决策 3）：检测命中后的恢复动作。
 * v1 骨架：返回 request（游标回归）。真实恢复（改 prompt 追加纠正）随 LLM transport 接入时在此 run 内实现。
 */
import type { Step, StepOutcome } from '../scheduler.ts'

export function recoverTextLoopStep(config: { next?: string } = {}): Step {
  const next = config.next ?? 'request'
  return {
    id: 'recover-text-loop',
    run: async (): Promise<StepOutcome> => {
      return { next, reason: 'text-loop-recovered' }
    },
  }
}
