import { describe, expect, it } from 'vitest'

import {
  CHANGED_BAR_TEXT,
  GONE_BAR_TEXT,
  changeBarOf,
  probeFailureOutcome,
  probeOutcome,
  unknownBarText,
} from '../../src/watch/probe.ts'

/**
 * 变更条探针的判据。判定本体是 `core/version.ts` 的 `probeVerdict`（逐字移植旧页 `version-core`，
 * `packages/server/src/ui/page.js:7394-7399`；核心判据在 `packages/web/test/core/version.test.ts`）；
 * 端点契约：`GET /file-version?path=` → 200 `{version,size}` / 404 `{error,code}`（`server.ts:2407-2421`、
 * `files.ts:253-267`）。这一层钉三件事：
 *
 * ① 四档语义没翻错（same/changed/gone/unknown）；
 * ② **探针失败不许当没变**——404 是「真没了」，其余失败一律 `unknown` 并带服务端原话（`page.js:7447`
 *    旧页是静默吞掉；本任务的反向要求，写进 `spec/file-watch.md` 呈现侧）；
 * ③ 变更条文案与按钮（changed/gone 才有「重新载入」）。
 */
describe('probeOutcome：四档判定（门面）', () => {
  it('★ same / changed / gone(404) / unknown(非 200 或版本没拿到)', () => {
    expect(probeOutcome(200, 5, 5)).toBe('same')
    expect(probeOutcome(200, 6, 5)).toBe('changed')
    expect(probeOutcome(404, undefined, 5)).toBe('gone')
    expect(probeOutcome(500, 5, 5)).toBe('unknown')
    expect(probeOutcome(200, undefined, 5)).toBe('unknown')
    expect(probeOutcome(200, 5, 0)).toBe('unknown')
  })
})

describe('probeFailureOutcome：失败也要分档（不许静默当没变）', () => {
  it('★ 404 ⇒ gone（服务端确实说「没有这个文件」）', () => {
    expect(probeFailureOutcome({ status: 404, message: '没有这个文件：src/a.ts', code: 'not-found' })).toEqual({
      verdict: 'gone',
      reason: '',
    })
  })

  it('★ 500 / 400 ⇒ unknown，原因带服务端原话 + code（决策 5）', () => {
    expect(probeFailureOutcome({ status: 500, message: '探不了盘', code: 'internal' })).toEqual({
      verdict: 'unknown',
      reason: 'HTTP 500：探不了盘（internal）',
    })
    expect(probeFailureOutcome({ status: 400, message: '不是常规文件', code: 'not-regular-file' }).verdict).toBe('unknown')
  })

  it('★ 网络层失败（没状态码）⇒ unknown，不冒充 HTTP 错误', () => {
    expect(probeFailureOutcome({ message: 'Failed to fetch' })).toEqual({
      verdict: 'unknown',
      reason: 'Failed to fetch',
    })
    expect(probeFailureOutcome({ status: 503, message: '' }).reason).toBe('HTTP 503：探针没回话')
  })
})

describe('changeBarOf：变更条画不画、画哪条', () => {
  it('★ changed：旧页文案 + 「重新载入」按钮', () => {
    expect(changeBarOf('changed')).toEqual({
      verdict: 'changed',
      text: CHANGED_BAR_TEXT,
      canReload: true,
    })
    expect(CHANGED_BAR_TEXT).toBe('文件已更新，当前显示为旧内容。')
  })

  it('★ gone：旧页文案（说清下面还是打开时那份）+ 「重新载入」按钮', () => {
    expect(changeBarOf('gone')).toEqual({
      verdict: 'gone',
      text: GONE_BAR_TEXT,
      canReload: true,
    })
    expect(GONE_BAR_TEXT).toBe('文件不在了（可能被删或改名），下面还是你打开时的那份。')
  })

  it('★ unknown：画「无法判断」，原因原样带上；**不给重载按钮**（点了也判不出来）', () => {
    const bar = changeBarOf('unknown', 'HTTP 500：探不了盘（internal）')
    expect(bar).toEqual({
      verdict: 'unknown',
      text: unknownBarText('HTTP 500：探不了盘（internal）'),
      canReload: false,
    })
    expect(bar?.text).toContain('无法判断文件是否变了：HTTP 500：探不了盘（internal）')
    expect(changeBarOf('unknown', '')?.text).toContain('原因不明')
  })

  it('★ same：不画（旧页同款）；探不到 ≠ 文件变更', () => {
    expect(changeBarOf('same')).toBeNull()
  })
})
