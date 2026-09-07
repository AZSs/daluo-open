/**
 * overflow 恢复 step 对（spec/scheduler.md 决策 3）：detect-overflow + compact。
 * overflow 触发信号 v1 经 ctx 注入（模拟 LLM context-overflow 返回）；真 LLM 是 transport 替换点。
 * 检测逻辑在各 step 自己的 run 里——调度器/主循环零 overflow 硬编码。
 */
import type { Step, StepContext, StepOutcome } from '../scheduler.ts'
import type { EventLog } from '../../event-log.ts'

export interface OverflowStepConfig {
  /** 命中后下一步（默认 compact）。 */
  nextOnOverflow?: string
  /** 未溢出后下一步（默认 tool-dispatch）。 */
  nextOnClear?: string
}

export function detectOverflowStep(config: OverflowStepConfig = {}): Step {
  const nextOnOverflow = config.nextOnOverflow ?? 'compact'
  const nextOnClear = config.nextOnClear ?? 'tool-dispatch'
  return {
    id: 'detect-overflow',
    run: async (ctx: StepContext, _log: EventLog): Promise<StepOutcome> => {
      if (ctx.overflow?.triggered === true) {
        return { next: nextOnOverflow, reason: 'context-overflow' }
      }
      return { next: nextOnClear }
    },
  }
}

/**
 * compact step：v1 骨架——真实 compaction 引擎属后续模块（spec/scheduler.md §5）。
 * 当前只表达「压缩后回 request」的调度路径（游标回归），引擎接入时替换其 run 即可。
 */
export function compactStep(config: { next?: string } = {}): Step {
  const next = config.next ?? 'request'
  return {
    id: 'compact',
    run: async (_ctx: StepContext, _log: EventLog): Promise<StepOutcome> => {
      return { next, reason: 'compacted' }
    },
  }
}
