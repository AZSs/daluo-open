/**
 * completion-guard step（spec/a2-plan-goal.md A2b：显式完成机制）。
 *
 * **问题**：request step 此前把「LLM 不再要求调工具」直接当作完成（`{next:'end'}`）——
 * 完成是**推断**出来的（模型不说话 = 干完了），于是「敷衍」在结构上无法被发现：
 * 目标还挂着 active，run 已经结束，用户以为干完了。A2 层1 的探测已证实纯指引不是硬保证
 * （agent 会用自编轻验证敷衍，甚至用 globalThis 挂载绕开真实实现）。
 *
 * **契约**（对齐 dsh goal 的显式 complete + round cap，但不引入 goal 状态机）：
 * 会话一旦有**活跃目标**（`state.goal.status === 'active'`），文本出口就不再等于完成——
 * 游标回归 request 继续干，直到模型用 `goal update status=completed` **显式**宣布完成
 * （或 `status=blocked` 显式声明受阻）。提醒有上限（默认 2，对齐 recover-text-loop），
 * 超限就如实结束：runner 据同一判据补 `stopReason: 'goal-incomplete'` 并把说明写进回复，
 * **绝不谎报完成**。
 *
 * **参考实读**（禁止胡扯）：dsh `packages/goal/tool-goal/src/index.ts:40` 有模型面
 * `update_goal` 的 `complete` 动作（`:113-121` 提示词「Mark complete only when the objective
 * is actually achieved」），完成受**权威**门禁而非证据门禁（`authority.ts:111-118`）；
 * 自动续跑由 round driver 做、到 `maxGoalRounds` 以 `round-limit` 收束
 * （`goal-round-driver/src/index.ts:140-183`）。claudecode 侧是同形：Stop 钩子可返回
 * `blockingError`，主循环据此**重新进入**（`src/query/stopHooks.ts:60-63,257-267`，
 * `src/query.ts:1282-1302`），`TaskCompleted` 钩子拦截「标记为完成」并在被拦时返回反馈
 * （`src/utils/hooks.ts:3776-3796`）。**二者都没有**内置「没跑测试就不许结束」的证据硬闸
 * （验证只在提示词层：dsh `goal-round-driver/src/prompt.ts:20-23`、claudecode 的
 * VERIFICATION_AGENT 特性开关）——故 daluo 只强制「显式完成声明」，不发明超参考的
 * 验证证据门禁。
 *
 * **为什么用 goal 而不是 todo**：todo 是有序步骤清单（可重排/可放弃，无会话级终态动作）；
 * goal 的 `completed`/`blocked` 才是「完成」这一**显式声明**（spec/goal.md 语义边界）。
 * **为什么排除 plan 模式**：计划中本就还没进入执行，此时要求标记完成是错的——对齐 dsh
 * goal 的 `activation` 语义（未 armed 的 goal 不驱动续跑）。
 */
import type { Goal } from '../../event/schema.ts'
import type { EventLog } from '../../event-log.ts'
import type { Step, StepOutcome } from '../scheduler.ts'

/** 该 step 的 id（runner 装配 + request step 的文本出口都指向它）。 */
export const COMPLETION_GUARD_STEP_ID = 'completion-guard'

/** 默认最多提醒次数（对齐 recover-text-loop 的 maxRecoveries）。 */
export const DEFAULT_COMPLETION_NUDGES = 2

/** 活跃目标：存在且尚未终态（completed/blocked 都算已表态，放行）。 */
export function activeGoal(goal: Goal | undefined): Goal | undefined {
  return goal?.status === 'active' ? goal : undefined
}

/**
 * 该 fold 态是否「完成未被确认」——**step 与 runner 共用同一判据**（防两处条件漂移）：
 * 有活跃目标、且不在计划模式。
 */
export function goalUnconfirmed(goal: Goal | undefined, planMode: boolean | undefined): boolean {
  return activeGoal(goal) !== undefined && planMode !== true
}

/** 未确认完成时写进返回文本的说明（与预算终止说明同层——调方要能看见「为什么停在这儿」）。 */
export function describeGoalIncomplete(goal: Goal): string {
  return `（本轮结束时目标「${goal.objective}」仍未标记完成（status=active）——完成未被确认。若已完成，用 goal update status=completed 显式声明；若受阻，用 status=blocked 说明卡点）`
}

export interface CompletionGuardConfig {
  /** 提醒后回到哪一步（默认 request）。 */
  next?: string
  /** 最多提醒次数（默认 2）；超限如实结束，不无限回环。 */
  maxNudges?: number
}

/**
 * 造一个 completion-guard step。计数在闭包内（per-run，与 recover-text-loop 同形）。
 */
export function createCompletionGuardStep(config: CompletionGuardConfig = {}): Step {
  const next = config.next ?? 'request'
  const maxNudges = config.maxNudges ?? DEFAULT_COMPLETION_NUDGES
  let nudges = 0

  return {
    id: COMPLETION_GUARD_STEP_ID,
    run: async (_ctx, log: EventLog): Promise<StepOutcome> => {
      const current = log.state.goal
      const reason = current === undefined
        ? 'no-goal'
        : `goal-${current.status}${log.state.planMode === true ? '-planning' : ''}`
      const goal = activeGoal(current)
      // 无目标（问答/闲聊——不设契约，也就没有额外的 LLM 往返）/ 已显式完成或受阻 / 计划模式 → 放行
      if (goal === undefined || log.state.planMode === true) {
        return { next: 'end', reason }
      }
      nudges += 1
      if (nudges > maxNudges) {
        // 提醒无效：如实结束（runner 据同一判据补 stopReason + 说明），不无限回环
        return { next: 'end', reason: 'goal-incomplete-abandoned' }
      }
      // append user 纠正（[system 纠正] 前缀，与 recover-text-loop 同形）——下一轮 request 看到它
      const sessionId = log.state.sessionId
      if (sessionId) {
        await log.append({
          sessionId,
          seq: log.snapshot().length + 1,
          ts: new Date().toISOString(),
          type: 'message/user',
          content: `[system 纠正] 会话目标「${goal.objective}」仍为 active——你还没有显式宣布完成。若已完成：调 goal update status=completed，并在回复里说明你如何验证的；若无法推进：调 goal update status=blocked 说明卡点；否则继续执行，不要停在中途。`,
        })
      }
      return { next, reason: `goal-incomplete-nudged-${nudges}` }
    },
  }
}
