import { describe, expect, it } from 'vitest'

import { 提醒文案, 首个待提醒 } from '../src/reminderBanner.ts'

/**
 * **[AC-41] 提醒提示条（D-16）**：到点只提醒、不自动跑 —— 提示条**不提供「开始执行」**，
 * 只有「知道了」（确认后不再提醒）。
 */
describe('[AC-41] 提醒文案', () => {
  it('★ 没有该提醒 ⇒ 空串（调用方据此不画）', () => {
    expect(提醒文案(undefined, new Date())).toBe('')
  })

  it('★ 到了就给文案；**过了一分钟以上**才说「已过 N 分钟」（刚到的别提"已过 0 分钟"）', () => {
    const 条 = { id: 'r', at: '2026-12-01T09:00:00.000Z', text: ' 开会 ' }
    expect(提醒文案(条, new Date('2026-12-01T09:00:30.000Z'))).toBe('提醒：开会')
    expect(提醒文案(条, new Date('2026-12-01T09:05:00.000Z'))).toContain('已过 5 分钟')
  })

  it('★ 空文本不给文案（不画一条「提醒：」）', () => {
    expect(提醒文案({ id: 'r', at: '2026-12-01T09:00:00.000Z', text: '   ' }, new Date())).toBe('')
  })

  it('★ 首个待提醒跳过已确认的', () => {
    const 已确认 = { id: 'a', at: '2026-12-01T09:00:00.000Z', text: 'a', firedAt: '2026-12-01T09:01:00.000Z' }
    const 待办 = { id: 'b', at: '2026-12-01T10:00:00.000Z', text: 'b' }
    expect(首个待提醒([已确认, 待办])?.id).toBe('b')
    expect(首个待提醒([已确认])).toBeUndefined()
  })
})
