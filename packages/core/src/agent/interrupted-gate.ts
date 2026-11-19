/**
 * **推进闸**（`P0-2`，spec/session-lifecycle.md 演进）：上一回合有「结果未知」的调用时，
 * 未显式确认（`RunInput.resolveUnknownOutcome`）就**拒绝推进**。
 *
 * 返回 `undefined` = 放行；返回 `RunOutput` = 拒绝（`stopReason: 'unknown-outcome'`）——
 * **一个事件都不写**：拒绝推进不该改变日志真相，查完实际状态回来还是同一份日志。
 * 拆出 runner 的理由同 `run-output.ts`：runner 顶在源码预算 ceiling 上，这块是纯装配。
 */
import type { EventLog } from '../session/event-log.ts'
import { pendingUnknownOutcomes, unknownOutcomeRefusal } from '../session/recovery.ts'
import type { RunOutput } from './run-output.ts'

export function unknownOutcomeGate(
  log: EventLog,
  resolveUnknownOutcome: boolean | undefined,
  sessionId: string,
): RunOutput | undefined {
  const 未确认 = pendingUnknownOutcomes(log)
  if (未确认.length === 0 || resolveUnknownOutcome === true) return undefined
  return { reply: unknownOutcomeRefusal(未确认), logFile: log.file, sessionId, stopReason: 'unknown-outcome' }
}
