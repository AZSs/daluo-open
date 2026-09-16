/**
 * 会话目标的分操作面（spec/goal-ops.md）：**宿主/UI 用**的按操作入口，替代「单工具 operation 判别」。
 *
 * **为什么模型面仍是单工具**（`agent/tools/goal.ts`）而宿主面是分操作：dsh 那 6 个是
 * `@Remote`（给宿主/UI 的 RPC），不是「给模型加 6 个工具」的理由——工具越少，模型的选择越稳。
 * 两边共用同一份状态与校验（这里）。
 *
 * **不接 pause/resume（如实记，不假装对齐）**：dsh 的语义是
 * "Pause an active goal and **disarm automatic continuation**" / "**arm** a stopped goal …
 * while its round budget still has capacity"（`packages/goal/goal/src/index.ts:328,351`）——
 * 它们是 dsh **轮次驱动器**的开关，而 daluo 的 goal **刻意不是驱动器**
 * （`agent/tools/goal.ts` 头注：「不跑 round-driver/CAS（不推翻 A2）」）。
 * 只搬动词而没有那个机制就是空壳；「显式说明不再推进」已由 `blocked` 承载（完成门也认它）。
 */
import { LifecycleUserError, nextSeq, requireSessionId } from './lifecycle.ts'
import type { EventLog } from './event-log.ts'
import type { Goal } from './event/schema.ts'

/** 当前目标（只读）。 */
export function getGoal(log: EventLog): Goal | undefined {
  return log.state.goal
}

/** 状态集合（与 `GoalSchema.status` 同源；没有 paused——见文件头）。 */
export type GoalStatus = Goal['status']

async function setGoal(log: EventLog, goal: Goal, who: string): Promise<void> {
  if (goal.objective.trim() === '') throw new LifecycleUserError(`${who}: objective 不能为空`)
  await log.append({
    sessionId: requireSessionId(log, who),
    seq: nextSeq(log),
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
 * 清空当前目标（**留墓碑与历史**；对齐 dsh `clear` 的 "retaining a durable tombstone and history"）。
 * 没有目标 → fail loud（不写空墓碑）。
 */
export async function clearGoal(log: EventLog): Promise<void> {
  const current = getGoal(log)
  if (current === undefined) throw new LifecycleUserError('clearGoal: 当前没有目标')
  await log.append({
    sessionId: requireSessionId(log, 'clearGoal'),
    seq: nextSeq(log),
    ts: new Date().toISOString(),
    type: 'goal/cleared',
    goalId: current.goalId,
  })
}
