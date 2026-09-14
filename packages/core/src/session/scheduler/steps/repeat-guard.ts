/**
 * `repeat-guard`：**循环中**的重复调用熔断（spec/repeat-reminder.md 决策 8/9）。
 *
 * **为什么必须有牙齿**（2026-09-14 实测事故）：mock LLM 永远回同一个 tool_call（同工具 + 同参数）、
 * 工具集只有 1 个非只读 stub、**无预算** → LLM 被调 **250 次**后撞 `scheduler.MAX_STEPS`
 * **抛异常**（`Scheduler: 超过 1000 步仍未结束（疑似死循环）`），run 整个崩掉、调用方拿不到 stopReason。
 * 三条旧防线都够不着：repeat-reminder 是 advisory（只提醒不否决）、denial-guard 数的是**策略拒绝**
 * （本例零拒绝）、budget-guard 要装配 `RunInput.budget` 才生效（产品入口当时都不传）。
 *
 * **两档判据**（决策 9，跨项目实读产出）：
 * - **exact**：同工具 + **规范化同参数**连续达 `stopAt`（缺省 12）→ 停。
 * - **class**：同工具 + **同一类参数**（`classOf`：shell 取命令 program）连续达 `classStopAt`（缺省 16）→ 停。
 *   覆盖「换着参数撞同一件事」——exact 档拦不住的那种。**活跃目标**下 class 档放宽到 `classStopAtGoal`（24）：
 *   长自主任务里连续同类操作更正当（形态取自 Tianshu 的 goal 放宽）；**exact 档不放宽**（完全相同参数
 *   连调 12 次无论有没有目标都产生不了新信息）。
 *
 * 低档 `[3,5,8]` + class 提醒档（12）仍是 advisory（给模型自纠机会，见 tool-dispatch 的 observe）。
 * **装配位置**：tool-dispatch 之后、denial-guard 之前（每批工具结果看一次——分支是 step 不是 if）。
 */
import type { Step, StepOutcome } from '../scheduler.ts'
import type { EventLog } from '../../event-log.ts'
import { BUDGET_GUARD_STEP_ID } from '../../../agent/budget.ts'
import {
  DEFAULT_CLASS_STOP,
  DEFAULT_REPEAT_STOP_THRESHOLD,
  GOAL_CLASS_STOP,
} from '../../../agent/repeat-reminder.ts'

export const REPEAT_GUARD_STEP_ID = 'repeat-guard'

export interface RepeatGuardConfig {
  /** 未熔断时回到哪一步（缺省回预算守门；runner 装配为 denial-guard，保持链顺序）。 */
  next?: string
  /** exact 档：连续相同调用达到此数即停（缺省 `DEFAULT_REPEAT_STOP_THRESHOLD`；非法值 fail loud）。 */
  stopAt?: number
  /** class 档（无活跃目标）：连续同类调用达到此数即停（缺省 `DEFAULT_CLASS_STOP`）。 */
  classStopAt?: number
  /** class 档（活跃目标，放宽）：缺省 `GOAL_CLASS_STOP`。 */
  classStopAtGoal?: number
}

function requireThreshold(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 2) {
    throw new Error(`repeat-guard: 非法 ${name} ${value} —— 须为 ≥2 的整数`)
  }
  return value
}

/** 活跃目标（spec/goal.md）：class 档据此放宽（exact 档不看它）。 */
function goalActive(log: EventLog): boolean {
  return log.state?.goal?.status === 'active'
}

export function createRepeatGuardStep(config: RepeatGuardConfig = {}): Step {
  const next = config.next ?? BUDGET_GUARD_STEP_ID
  const stopAt = requireThreshold(config.stopAt ?? DEFAULT_REPEAT_STOP_THRESHOLD, 'stopAt')
  const classStopAt = requireThreshold(config.classStopAt ?? DEFAULT_CLASS_STOP, 'classStopAt')
  const classStopAtGoal = requireThreshold(config.classStopAtGoal ?? GOAL_CLASS_STOP, 'classStopAtGoal')

  return {
    id: REPEAT_GUARD_STEP_ID,
    async run(ctx, log: EventLog): Promise<StepOutcome> {
      const tracker = ctx.repeatTracker
      if (!tracker) return { next }
      // exact 优先：更具体、更可解释（两档同到时报 exact）
      const exact = tracker.lastChain()
      if (exact && exact.count >= stopAt) {
        ctx.repeatStop = { kind: 'exact', toolName: exact.toolName, count: exact.count, stopAt }
        return { next: 'end', reason: 'repeat-loop-abandoned' }
      }
      const limit = goalActive(log) ? classStopAtGoal : classStopAt
      const cls = tracker.lastClassChain()
      if (cls && cls.count >= limit) {
        ctx.repeatStop = {
          kind: 'class',
          toolName: cls.toolName,
          className: cls.className,
          count: cls.count,
          stopAt: limit,
        }
        return { next: 'end', reason: 'repeat-class-abandoned' }
      }
      return { next }
    },
  }
}
