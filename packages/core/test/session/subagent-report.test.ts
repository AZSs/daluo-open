import { describe, expect, it } from 'vitest'
import { reportVerdict } from '../../src/session/subagent-report.ts'

/** 裁决单一入口：status 优先；老日志才按魔法前缀回退（S10/S11 残余收口）。 */

describe('reportVerdict', () => {
  it('有 status ⇒ 以 status 为准（模型正常回复带前缀也不误判）', () => {
    expect(reportVerdict({ result: '__evidence_missing__: 我是正常回复', status: 'completed' })).toEqual({ status: 'completed' })
    expect(reportVerdict({ result: 'x', status: 'unverified' })).toEqual({ status: 'unverified' })
    expect(reportVerdict({ result: 'x', status: 'failed', failureKind: 'subagent-error' })).toEqual({ status: 'failed', failureKind: 'subagent-error' })
  })

  it('老日志（无 status）按前缀回退', () => {
    expect(reportVerdict({ result: '__evidence_missing__: 缺验证' })).toEqual({ status: 'failed', failureKind: 'evidence-missing' })
    expect(reportVerdict({ result: '__evidence_unverified__: 没日志' })).toEqual({ status: 'unverified' })
    expect(reportVerdict({ result: '__verify_not_reproduced__: 复现失败' })).toEqual({ status: 'failed', failureKind: 'verify-not-reproduced' })
    expect(reportVerdict({ result: '__subagent_error__: boom' })).toEqual({ status: 'failed', failureKind: 'subagent-error' })
    expect(reportVerdict({ result: '__verifier_error__: boom' })).toEqual({ status: 'failed', failureKind: 'subagent-error' })
    expect(reportVerdict({ result: '读完了' })).toEqual({ status: 'completed' })
  })
})
