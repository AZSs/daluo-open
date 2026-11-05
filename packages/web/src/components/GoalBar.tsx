import type { ThreadGoalData } from '../api.ts'

interface GoalBarProps {
  readonly goal: ThreadGoalData
  /** 会话在跑：暂停/恢复/清除都禁用（日志归那一轮写；服务端也会 409）。 */
  readonly busy: boolean
  readonly onPause: () => void
  readonly onResume: () => void
  readonly onClear: () => void
}

const 状态词 = (status: ThreadGoalData['status']): string =>
  status === 'completed' ? '✓ 已完成' : status === 'paused' ? '已暂停' : status === 'blocked' ? '⊘ 已阻塞' : '进行中'

/**
 * 目标条（模块 18）：**输入卡上方**一行 —— 目标原文 + 状态 + ⏸/▶ + ✕。
 *
 * 只显示 fold 投影里的目标（`GET /thread` 的 `goal`），自己不做状态缓存：
 * 每次操作后由调用方重取 `/thread`，条的状态天然与事件一致。
 * 长目标条上省略、`title` 显示全文（用户 2026-11-05 裁定「长目标需要 hover 可看」）。
 */
export function GoalBar({ goal, busy, onPause, onResume, onClear }: GoalBarProps) {
  if (goal.objective === '') return null
  return (
    <div className={`goal-bar${goal.status === 'completed' ? ' done' : ''}${goal.status === 'paused' ? ' paused' : ''}`}>
      <span className="tag">◆ 目标</span>
      <span className="txt" title={goal.objective}>{goal.objective}</span>
      <span className="goal-status">{状态词(goal.status)}</span>
      {goal.status === 'active' ? (
        <button className="goal-icon" type="button" title="暂停目标（挂起，不再要求完成表态）" aria-label="暂停目标" disabled={busy} onClick={onPause}>⏸</button>
      ) : null}
      {goal.status === 'paused' ? (
        <button className="goal-icon" type="button" title="恢复目标（写回 active）" aria-label="恢复目标" disabled={busy} onClick={onResume}>▶</button>
      ) : null}
      <button className="goal-icon" type="button" title="清除目标（直接消失，历史不删）" aria-label="清除目标" disabled={busy} onClick={onClear}>✕</button>
    </div>
  )
}
