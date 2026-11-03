import { describe, expect, it } from 'vitest'

import { groupRecent, relativeTime, rowTime } from '../src/time.ts'

const now = Date.parse('2026-11-03T16:00:00+08:00')

describe('relativeTime', () => {
  it('按窗口给出人话：刚刚 / 分钟 / 小时 / 昨天 / 天 / 月日', () => {
    expect(relativeTime(now - 10_000, now)).toBe('刚刚')
    expect(relativeTime(now - 5 * 60_000, now)).toBe('5 分钟前')
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe('3 小时前')
    expect(relativeTime(now - 30 * 3_600_000, now)).toBe('昨天')
    expect(relativeTime(now - 4 * 86_400_000, now)).toBe('4 天前')
    expect(relativeTime(Date.parse('2026-09-01T08:00:00+08:00'), now)).toBe('09-01')
  })

  it('缺时间（0 / NaN）返回空串而不是「刚刚」', () => {
    expect(relativeTime(0, now)).toBe('')
    expect(relativeTime(Number.NaN, now)).toBe('')
  })

  it('未来时间不倒退成负数', () => {
    expect(relativeTime(now + 60_000, now)).toBe('刚刚')
  })
})

describe('groupRecent', () => {
  it('取组内最近一次活动', () => {
    expect(groupRecent([{ lastActiveMs: now - 3 * 3_600_000 }, { lastActiveMs: now - 60_000 }], now)).toBe('1 分钟前')
  })
  it('空组返回空串', () => {
    expect(groupRecent([], now)).toBe('')
  })
})

describe('rowTime', () => {
  it('今天给 HH:MM，跨天给 MM-DD', () => {
    expect(rowTime(Date.parse('2026-11-03T09:05:00+08:00'), now)).toBe('09:05')
    expect(rowTime(Date.parse('2026-10-19T21:00:00+08:00'), now)).toBe('10-19')
  })
})
