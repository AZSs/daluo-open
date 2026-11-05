/**
 * 目标 / 计划模式的写入口（模块 18）：`POST /goal` 与 `POST /plan-mode`。
 *
 * 都是「写一次事件 → 回投影」：写成功后调用方重取 `GET /thread`，前端不留影子状态；
 * 会话在跑时服务端回 409（同一份日志不能两个写者），UI 照转原话。
 */
import { JSON_POST, 请求 } from './apiHttp.ts'
import type { ThreadGoalData } from './api.ts'

/** 目标写入口的操作（`POST /goal`；objective 只有 set 需要）。 */
export type GoalOp = 'set' | 'pause' | 'resume' | 'clear'

/** 设/改 · 暂停 · 恢复 · 清除目标（服务端写 goal/set 或 goal/cleared；跑中 409）。 */
export function goalAction(session: string, op: GoalOp, objective?: string): Promise<{ readonly goal: ThreadGoalData | null }> {
  return 请求<{ goal: ThreadGoalData | null }>('/goal', JSON_POST({
    session,
    op,
    ...(objective === undefined ? {} : { objective }),
  }))
}

/** 用户手动开/关计划模式（`POST /plan-mode` → `plan/mode` 事件；跑中 409）。 */
export function setPlanMode(session: string, active: boolean): Promise<{ readonly planMode: boolean }> {
  return 请求<{ planMode: boolean }>('/plan-mode', JSON_POST({ session, active }))
}
