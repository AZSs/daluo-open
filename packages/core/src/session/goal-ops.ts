import { appendEventLocked } from './event-log.ts'
/**
 * 会话目标的分操作面（spec/goal-ops.md）：**宿主/UI 用**的按操作入口，替代「单工具 operation 判别」。
 *
 * **为什么模型面仍是单工具**（`agent/tools/goal.ts`）而宿主面是分操作：dsh 那 6 个是
 * `@Remote`（给宿主/UI 的 RPC），不是「给模型加 6 个工具」的理由——工具越少，模型的选择越稳。
 * 两边共用同一份状态与校验（这里）。
 *
 * **pause/resume（2026-11-05 用户裁定接入）**：dsh 的 pause/resume 是它轮次驱动器的
 * arm/disarm；daluo 的 goal 刻意不是驱动器（`agent/tools/goal.ts` 头注：不跑 round-driver/CAS）。
 * 这里接的是**用户侧语义**：`paused` = 用户主动把目标挂起——目标仍可见，但 completion-guard
 * 只认 `active`，所以暂停期间不再要求「完成必须显式表态」；恢复写回 `active`。
 * 与 `blocked` 的区别：blocked 是「声明不再推进」（模型/用户给出的终态），paused 是
 * 「暂时搁置、随时恢复」。**不是** dsh 的「arm 自动续跑」——daluo 本来就没有自动续跑。
 */
import { LifecycleUserError, requireSessionId } from './lifecycle.ts'
import type { EventLog } from './event-log.ts'
import type { Goal } from './event/schema.ts'

/** 当前目标（只读）。 */
export function getGoal(log: EventLog): Goal | undefined {
  return log.state.goal
}

/** 状态集合（与 `GoalSchema.status` 同源；paused = 用户挂起，completion-guard 只认 active）。 */
export type GoalStatus = Goal['status']

async function setGoal(log: EventLog, goal: Goal, who: string): Promise<void> {
  if (goal.objective.trim() === '') throw new LifecycleUserError(`${who}: objective 不能为空`)
  await appendEventLocked(log, {
    sessionId: requireSessionId(log, who),
    ts: new Date().toISOString(),
    type: 'goal/set',
    goalId: goal.goalId,
    objective: goal.objective.trim(),
    status: goal.status,
    ...(goal.criteria !== undefined && goal.criteria.trim() !== '' ? { criteria: goal.criteria.trim() } : {}),
  })
}

/** 建目标（已有目标 → fail loud：唯一目标，改请用 `editGoal`；要重立先 `clearGoal`）。 */
export async function createGoal(
  log: EventLog,
  input: { objective: string; criteria?: string; goalId?: string },
): Promise<void> {
  if (getGoal(log) !== undefined) {
    throw new LifecycleUserError('createGoal: 已有目标（会话目标唯一）——改内容用 editGoal，重立先 clearGoal')
  }
  await setGoal(log, {
    goalId: input.goalId ?? `goal-${Date.now().toString(36)}`,
    objective: input.objective,
    status: 'active',
    ...(input.criteria !== undefined ? { criteria: input.criteria } : {}),
  }, 'createGoal')
}

/**
 * 改目标内容（objective / criteria）——**不动状态**（对齐 dsh `edit` 的
 * "Edit objective and/or round cap **without changing phase**"，`:322`）。
 */
export async function editGoal(
  log: EventLog,
  input: { objective?: string; criteria?: string },
): Promise<void> {
  const current = getGoal(log)
  if (current === undefined) throw new LifecycleUserError('editGoal: 当前没有目标（先后用 createGoal）')
  if (input.objective === undefined && input.criteria === undefined) {
    throw new LifecycleUserError('editGoal: objective 与 criteria 至少要给一个')
  }
  await setGoal(log, {
    ...current,
    ...(input.objective !== undefined ? { objective: input.objective } : {}),
    ...(input.criteria !== undefined ? { criteria: input.criteria } : {}),
  }, 'editGoal')
}

/**
 * 改状态。**`completed` 只在这里**（完成门只认 `active`，见 `completion-guard.goalUnconfirmed`）。
 * 目标已在目标状态 → 幂等返回（不写冗余事件）。
 */
export async function setGoalStatus(log: EventLog, status: GoalStatus): Promise<void> {
  const current = getGoal(log)
  if (current === undefined) throw new LifecycleUserError('setGoalStatus: 当前没有目标')
  if (current.status === status) return
  await setGoal(log, { ...current, status }, 'setGoalStatus')
}

/** 声明完成（= `setGoalStatus('completed')`，给调用方一个说人话的名字）。 */
export const completeGoal = (log: EventLog): Promise<void> => setGoalStatus(log, 'completed')

/** 声明受阻（= `setGoalStatus('blocked')`）：显式表态「不再推进」，完成门认它。 */
export const blockGoal = (log: EventLog): Promise<void> => setGoalStatus(log, 'blocked')

/**
 * 暂停（用户动作）：目标挂起但保留——completion-guard 只认 `active`，暂停期间不再
 * 逼模型显式表态完成；恢复用 `resumeGoal` 写回 `active`（同 goalId）。
 */
export const pauseGoal = (log: EventLog): Promise<void> => setGoalStatus(log, 'paused')

/** 恢复（用户动作）：把挂起的目标写回 `active`（已是 active 则幂等）。 */
export const resumeGoal = (log: EventLog): Promise<void> => setGoalStatus(log, 'active')

/**
 * 清空当前目标（**留墓碑与历史**；对齐 dsh `clear` 的 "retaining a durable tombstone and history"）。
 * 没有目标 → fail loud（不写空墓碑）。
 */
export async function clearGoal(log: EventLog): Promise<void> {
  const current = getGoal(log)
  if (current === undefined) throw new LifecycleUserError('clearGoal: 当前没有目标')
  await appendEventLocked(log, {
    sessionId: requireSessionId(log, 'clearGoal'),
    ts: new Date().toISOString(),
    type: 'goal/cleared',
    goalId: current.goalId,
  })
}
