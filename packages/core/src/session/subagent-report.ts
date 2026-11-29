/**
 * `subagent/report` 的**裁决单一入口**（2026-11-29 系统性收口）。
 *
 * 为什么需要：S10 之前成败只体现在 `result` 的魔法前缀，消费方各自 `startsWith('__')`；S10 加了
 * `status` 之后如果每个读者仍自己判，就会出现「新读者看 status、老读者看前缀」两套口径（S10/S11
 * 的残余正是这么来的）。本函数是**唯一**派生点：有 status 用 status；老日志没有 status 才回退前缀。
 *
 * 注意：正常回复**恰好以**魔法前缀开头时，只要生产点写了 `status:'completed'` 就以 status 为准——
 * 这正是 S10 要修的「模型正常回复被误判失败」。
 */
import type { SubagentReport } from './event/schema.ts'

export type ReportStatus = 'completed' | 'failed' | 'unverified'
export type ReportFailureKind = 'evidence-missing' | 'verify-not-reproduced' | 'subagent-error'

export interface ReportVerdict {
  status: ReportStatus
  failureKind?: ReportFailureKind
}

/** 从 report 事件派生裁决（status 优先；仅老日志按 result 前缀回退）。 */
export function reportVerdict(event: Pick<SubagentReport, 'status' | 'failureKind' | 'result'>): ReportVerdict {
  if (event.status !== undefined) {
    return { status: event.status, ...(event.failureKind !== undefined ? { failureKind: event.failureKind } : {}) }
  }
  const r = event.result
  if (r.startsWith('__evidence_unverified__')) return { status: 'unverified' }
  if (r.startsWith('__evidence_missing__')) return { status: 'failed', failureKind: 'evidence-missing' }
  if (r.startsWith('__verify_not_reproduced__')) return { status: 'failed', failureKind: 'verify-not-reproduced' }
  if (r.startsWith('__subagent_error__') || r.startsWith('__verifier_error__')) {
    return { status: 'failed', failureKind: 'subagent-error' }
  }
  return { status: 'completed' }
}
