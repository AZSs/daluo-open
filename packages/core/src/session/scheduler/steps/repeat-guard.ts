/**
 * `repeat-guard`：**循环中**的重复调用熔断（spec/repeat-reminder.md「advisory → 有界熔断」）。
 *
 * **为什么必须有牙齿**（2026-09-14 实测事故）：mock LLM 永远回同一个 tool_call（同工具 + 同参数）、
 * 工具集只有 1 个非只读 stub、**无预算** → LLM 被调 **250 次**后撞 `scheduler.MAX_STEPS=1000`
 * **抛异常**（`Scheduler: 超过 1000 步仍未结束（疑似死循环）`），run 整个崩掉、调用方拿不到 stopReason。
 * 三条旧防线都够不着：repeat-reminder 是 advisory（只提醒不否决）、denial-guard 数的是**策略拒绝**
 * （本例零拒绝）、budget-guard 要装配 `RunInput.budget` 才生效（产品入口当时都不传）。
 *
 * **语义**：`[3,5,8]` 三档仍是提醒（advisory，给模型自纠机会，见 tool-dispatch 的 observe）；
 * 连续**完全相同**的调用达到 `stopAt`（缺省 12）→ 判定「无进展」→ `end` + reason，不再发下一次 request。
 * 只在**同工具 + 规范化同参数**时计数（链在参数变化时重置），故对「换参数继续干」零误伤。
 *
 * **装配位置**：tool-dispatch 之后、denial-guard 之前（每批工具结果看一次——分支是 step 不是 if）。
 */
import type { Step, StepOutcome } from '../scheduler.ts'
import { BUDGET_GUARD_STEP_ID } from '../../../agent/budget.ts'
import { DEFAULT_REPEAT_STOP_THRESHOLD } from '../../../agent/repeat-reminder.ts'

export const REPEAT_GUARD_STEP_ID = 'repeat-guard'

export interface RepeatGuardConfig {
  /** 未熔断时回到哪一步（缺省回预算守门；runner 装配为 denial-guard，保持链顺序）。 */
  next?: string
  /** 熔断档：连续相同调用达到此数即停（缺省 `DEFAULT_REPEAT_STOP_THRESHOLD`；非法值 fail loud）。 */
  stopAt?: number
}

export function createRepeatGuardStep(config: RepeatGuardConfig = {}): Step {
  const next = config.next ?? BUDGET_GUARD_STEP_ID
  const stopAt = config.stopAt ?? DEFAULT_REPEAT_STOP_THRESHOLD
  if (!Number.isInteger(stopAt) || stopAt < 2) {
    throw new Error(`repeat-guard: 非法 stopAt ${stopAt} —— 须为 ≥2 的整数`)
  }

  return {
    id: REPEAT_GUARD_STEP_ID,
    async run(ctx): Promise<StepOutcome> {
      const streak = ctx.repeatTracker?.lastChain()
      if (!streak || streak.count < stopAt) return { next }
      // 置熔断记录（runner 读它生成终止说明 + stopReason）——与 budget 的 state.stop 同形
      ctx.repeatStop = { toolName: streak.toolName, count: streak.count, stopAt }
      return { next: 'end', reason: 'repeat-loop-abandoned' }
    },
  }
}
