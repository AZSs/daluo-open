/** 会话回退（Rewind）的页面数据面：只读锚点 / 只读计划 / 真回退（`server/src/rewind-routes.ts`）。 */
import { JSON_POST, 请求 } from './apiHttp.ts'

export interface RevertCheckpoint {
  readonly hash: string
  readonly seq: number
  readonly label: string
}

/** 一个可回退锚点（只列 `status === 'boundary'` 的）。 */
export interface RevertAnchor {
  readonly toSeq: number
  readonly strategy: string
  readonly detail: string
  readonly checkpoint?: RevertCheckpoint
}

export interface RevertAnchors {
  readonly session: string
  readonly plans: readonly RevertAnchor[]
  /** 会话里**所有**回合消息数（含落在回合中间、不能当锚点的）。 */
  readonly total: number
}

export interface RevertPlan {
  readonly toSeq: number
  readonly status: 'boundary' | 'mid-turn' | 'out-of-range'
  readonly strategy: string
  readonly detail: string
  readonly checkpoint?: RevertCheckpoint
}

export interface RevertResult {
  readonly applied: true
  readonly logFile: string
  readonly toSeq: number
  readonly fileRestore?: { readonly checkpoint: string; readonly checkpointSeq: number; readonly label: string; readonly restored: string }
  readonly fileRestoreSkipped?: string
}

export function fetchRevertAnchors(session: string): Promise<RevertAnchors> {
  return 请求(`/revert?session=${encodeURIComponent(session)}`)
}

export function planRevert(session: string, to: number): Promise<{ readonly plan: RevertPlan; readonly applied: false }> {
  return 请求('/revert', JSON_POST({ session, to, plan: true }))
}

export function applyRevert(session: string, to: number): Promise<RevertResult> {
  return 请求('/revert', JSON_POST({ session, to }))
}
