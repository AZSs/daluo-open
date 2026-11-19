import { describe, expect, it } from 'vitest'

import { 汇总缓存, 用例缓存列 } from '../../../../scripts/eval/cache-report.ts'
import type { SessionEvent } from '../../../../packages/core/src/session/event/schema.ts'

/**
 * **eval 缓存命中列 + 汇总口径**（`P2`，spec/eval-harness.md 演进「对外缓存命中对标表」）。
 *
 * 判据：①首轮 cachedTokens===0 视为冷启动排除；②一项稳态轮 <2 时不把单轮读成"命中率"；
 * ③有 usage 没 cachedTokens 的轮记「缺账」而不是 0%；④汇总按 Σcached/Σprompt 加权并给出缺账/
 * 首冷计数与口径句（任何人可复算）。
 */

const 轮 = (seq: number, usage: { promptTokens: number; completionTokens?: number; cachedTokens?: number }): SessionEvent =>
  ({ sessionId: 's', seq, ts: '2026-11-19T00:00:00.000Z', type: 'message/assistant', content: [], usage }) as SessionEvent

describe('用例缓存列（复用 cache-observability 稳态口径）', () => {
  it('★ 首冷排除后两轮稳态：prompt/cached 求和、命中率四舍五入、coldExcluded=1', () => {
    const c = 用例缓存列([轮(1, { promptTokens: 1000, cachedTokens: 0 }), 轮(2, { promptTokens: 1000, cachedTokens: 900 }), 轮(3, { promptTokens: 1000, cachedTokens: 950 })])
    expect(c.promptTokens).toBe(2000)
    expect(c.cachedTokens).toBe(1850)
    expect(c.hitRatePercent).toBe(Math.round((1850 / 2000) * 100))
    expect(c.steadyObservations).toBe(2)
    expect(c.coldExcluded).toBe(1)
  })

  it('★ 只有一轮缓存账 ⇒ 不给命中率（一轮的比值不是率）；缺账单独计数、不写 0', () => {
    const 单轮 = 用例缓存列([轮(1, { promptTokens: 1000, cachedTokens: 700 })])
    expect(单轮.hitRatePercent).toBeUndefined()
    expect(单轮.steadyObservations).toBe(1)
    const 缺账 = 用例缓存列([轮(1, { promptTokens: 1000 }), 轮(2, { promptTokens: 1000 })])
    expect(缺账.missingCachedRounds).toBe(2)
    expect(缺账.cachedTokens).toBeUndefined()
    expect(缺账.hitRatePercent, '没有缓存账就不能伪装 0%').toBeUndefined()
    expect(缺账.findings).toContain('no-cache-data')
  })
})

describe('跑批缓存汇总（按 token 加权 + 口径句）', () => {
  it('★ Σcached/Σprompt 只加有稳态账的任务；缺账/首冷各自计数；无稳态 ⇒ undefined', () => {
    const 甲 = 用例缓存列([轮(1, { promptTokens: 500, cachedTokens: 0 }), 轮(2, { promptTokens: 1000, cachedTokens: 800 }), 轮(3, { promptTokens: 1000, cachedTokens: 900 })])
    const 乙 = 用例缓存列([轮(1, { promptTokens: 300, cachedTokens: 0 }), 轮(2, { promptTokens: 1000, cachedTokens: 500 }), 轮(3, { promptTokens: 1000, cachedTokens: 700 })])
    const 丙 = 用例缓存列([轮(1, { promptTokens: 900 })]) // 缺账
    const 汇 = 汇总缓存([甲, 乙, 丙])
    expect(汇.promptTokens).toBe(4000)
    expect(汇.cachedTokens).toBe(2900)
    expect(汇.hitRatePercent).toBe(Math.round((2900 / 4000) * 100))
    expect(汇.steadyCases).toBe(2)
    expect(汇.missingCases).toBe(1)
    expect(汇.notes.length).toBeGreaterThanOrEqual(4)
    expect(汇.notes.join('|')).toContain('Σcached / Σprompt')
    // 没有稳态账时：不伪装 0%
    const 空汇 = 汇总缓存([丙])
    expect(空汇.hitRatePercent).toBeUndefined()
    expect(空汇.cachedTokens).toBeUndefined()
  })
})
