/**
 * **时长预算预警的 CLI 提示行**（`spec/budget-duration-observability.md`，2026-12-02，下游审查清单 #6）。
 *
 * 为什么要有这一行：`maxDurationMs` 是**回合边界**判据不是闹钟——到点不会中途打断工具，而是在下一个边界停。
 * 用户在终端里等一个长任务时，最想知道的是「还有多久会软停」；编排器读 stderr 同理。
 * 纯函数：判据直接喂输入，不必真跑一轮。
 */
import type { BudgetTimeWarning } from '@daluo/core'

/** 毫秒 → 人读的「X 分 Y 秒」（不足一分钟只给秒）。 */
function 人读(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(s / 60)
  return m === 0 ? `${s} 秒` : `${m} 分 ${s % 60} 秒`
}

/** 预算用到阈值时打到 stderr 的一行（宿主回调 `onBudgetWarning` 的 CLI 出口）。 */
export function 时长预警行(warning: BudgetTimeWarning): string {
  return (
    `⚠ 时长预算已用 ${Math.round(warning.threshold * 100)}%：已用 ${人读(warning.elapsedMs)} / 预算 ${人读(warning.limitMs)}`
    + `（剩 ${人读(warning.remainingMs)}）——到点会在回合边界停止，不会中途打断正在跑的工具；`
    + '若外部还有硬超时，请留 20–30% 余量'
  )
}
