import { describe, expect, it } from 'vitest'

import { runDurationParts } from '../../src/core/duration.ts'

describe('回合用时片段（dsh formatRunDuration 逐字口径）', () => {
  it('不足 1 秒也显示 0 秒（负值夹到 0）', () => {
    expect(runDurationParts(-5)).toEqual([{ text: '0', numeric: true }, { text: '秒', numeric: false }])
    expect(runDurationParts(999)).toEqual([{ text: '0', numeric: true }, { text: '秒', numeric: false }])
  })

  it('分钟档：分 + 秒都出现，秒不去前导零', () => {
    const parts = runDurationParts(19 * 60_000 + 58_000)
    expect(parts.map((part) => part.text).join('')).toBe('19分58秒')
    expect(parts.filter((part) => part.numeric).map((part) => part.text)).toEqual(['19', '58'])
  })

  it('小时档：小时 + 分 + 秒', () => {
    expect(runDurationParts((3600 + 120 + 5) * 1000).map((part) => part.text).join('')).toBe('1小时2分5秒')
  })

  it('满 60 秒才出现「分」', () => {
    expect(runDurationParts(59_999).map((part) => part.text).join('')).toBe('59秒')
    expect(runDurationParts(60_000).map((part) => part.text).join('')).toBe('1分0秒')
  })
})
