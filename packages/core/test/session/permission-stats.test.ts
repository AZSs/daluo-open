import { describe, expect, it } from 'vitest'

import { permissionStats, permissionSuggestion, renderPermissionStats } from '../../src/session/permission-stats.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * **权限裁决统计**（`P1-l`，spec/permission-response.md 演进「裁决统计」）。
 *
 * 纯派生：从事件流算「调用数 / 询问数 / 拒绝数 / 询问率」并排序。判据钉四个口径：
 * ①calls = assistant 的 tool-call 块数（拒了也算「想调」）；②asks 只算 kind=permission 且带 toolName；
 * ③denies = allow:false / deny 按钮 / timeout·abandoned（fail-safe 收尾）；④排序按询问率降序。
 */

const ts = '2026-11-19T00:00:00.000Z'
const 调 = (seq: number, toolName: string, id: string): SessionEvent =>
  ({ sessionId: 's1', seq, ts, type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: id, toolName, input: {} }] }) as SessionEvent
const 问 = (seq: number, id: string, tool: string): SessionEvent =>
  ({ sessionId: 's1', seq, ts, type: 'ask/requested', id, kind: 'permission', question: 'q', toolName: tool }) as SessionEvent
const 答 = (seq: number, id: string, 允许: boolean): SessionEvent =>
  ({ sessionId: 's1', seq, ts, type: 'ask/answered', id, allow: 允许, reason: 'user' }) as SessionEvent

describe('permissionStats（纯派生）', () => {
  it('★ 5 ask / 1 deny 的日志：bash calls=6 asks=5 denies=1 askRate=83.3%，且按询问率排第一', () => {
    const events: SessionEvent[] = [
      ...[1, 2, 3, 4, 5, 6].map((i) => 调(i, 'bash', `c${i}`)),
      调(7, 'read_file', 'r1'),
      调(8, 'read_file', 'r2'),
      ...[1, 2, 3, 4, 5].map((i) => 问(10 + i, `a${i}`, 'bash')),
      ...[1, 2, 3, 4].map((i) => 答(20 + i, `a${i}`, true)),
      答(30, 'a5', false),
    ]
    const stats = permissionStats(events)
    expect(stats[0]).toEqual({ tool: 'bash', calls: 6, asks: 5, denies: 1, askRate: 5 / 6 })
    const read = stats.find((s) => s.tool === 'read_file')!
    expect(read).toEqual({ tool: 'read_file', calls: 2, asks: 0, denies: 0, askRate: 0 })
    expect(stats.map((s) => s.tool)).toEqual(['bash', 'read_file'])
    expect(permissionSuggestion(stats[0]!)).toContain('没被批准')
    expect(permissionSuggestion(read)).toBeUndefined()
    const 文本 = renderPermissionStats(stats, { sessions: 1 })
    expect(文本).toContain('bash')
    expect(文本).toContain('83.3%')
    expect(文本).toContain('建议')
  })

  it('★ 拒绝口径：deny 按钮 / timeout / abandoned 都算「没被批准」；allow=true 不算', () => {
    const events: SessionEvent[] = [
      调(1, 'write_file', 'c1'),
      问(2, 'x1', 'write_file'), 问(3, 'x2', 'write_file'), 问(4, 'x3', 'write_file'),
      答(5, 'x1', true),
      { sessionId: 's1', seq: 6, ts, type: 'ask/answered', id: 'x2', optionId: 'deny-session', reason: 'user' } as SessionEvent,
      { sessionId: 's1', seq: 7, ts, type: 'ask/answered', id: 'x3', allow: true, reason: 'timeout' } as SessionEvent,
    ]
    const stat = permissionStats(events)[0]!
    expect(stat.asks).toBe(3)
    expect(stat.denies, 'deny 按钮 + timeout（fail-safe 按拒绝）').toBe(2)
  })

  it('★ 没 toolName 的权限询问 / kind=question 不进统计（不猜归属）', () => {
    const events: SessionEvent[] = [
      调(1, 'bash', 'c1'),
      { sessionId: 's1', seq: 2, ts, type: 'ask/requested', id: 'q1', kind: 'permission', question: 'q' } as SessionEvent,
      { sessionId: 's1', seq: 3, ts, type: 'ask/requested', id: 'q2', kind: 'question', question: 'q', toolName: 'bash' } as SessionEvent,
    ]
    const stats = permissionStats(events)
    expect(stats).toEqual([{ tool: 'bash', calls: 1, asks: 0, denies: 0, askRate: 0 }])
  })

  it('空事件流 ⇒ 空统计；渲染说「没有权限裁决」而不是编一行零', () => {
    expect(permissionStats([])).toEqual([])
    expect(renderPermissionStats([])).toContain('没有可统计')
  })
})
