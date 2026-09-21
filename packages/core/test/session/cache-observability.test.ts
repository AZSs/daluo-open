import { describe, expect, it } from 'vitest'

import { cacheDiagnosticsForEvents, formatCacheDiagnostics } from '../../src/session/cache-observability.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/** 缓存观测（G8-04）：长会话成本、响应速度与稳定性的读侧诊断。 */

const base = { sessionId: 's1', ts: '2026-09-21T00:00:00.000Z' }

function assistant(seq: number, usage?: { promptTokens: number; completionTokens: number; cachedTokens?: number }): SessionEvent {
  return {
    ...base,
    seq,
    type: 'message/assistant',
    content: [{ type: 'text', text: `a${seq}` }],
    ...(usage ? { usage } : {}),
  }
}

const events = (...usage: (typeof assistant extends (seq: number, usage?: infer U) => unknown ? U : never)[]): SessionEvent[] =>
  usage.map((u, index) => assistant(index + 2, u))

describe('cacheDiagnosticsForEvents', () => {
  it('无 cachedTokens → no-cache-data；不说 0% 命中（缺数据不伪装成坏缓存）', () => {
    const d = cacheDiagnosticsForEvents(events(
      { promptTokens: 1000, completionTokens: 10 },
      { promptTokens: 1100, completionTokens: 10 },
    ))
    expect(d).toMatchObject({
      usageRequests: 2,
      cacheObservations: 0,
      missingCacheObservations: 2,
      steadyObservations: 0,
    })
    expect(d.hitRatePercent).toBeUndefined()
    expect(d.findings).toContain('no-cache-data')
    expect(formatCacheDiagnostics(d)).toContain('provider 未回缓存指标')
  })

  it('首请求冷缓存 0 → 只统计其后稳态；命中 98% 判 healthy', () => {
    const d = cacheDiagnosticsForEvents(events(
      { promptTokens: 1000, completionTokens: 10, cachedTokens: 0 },
      { promptTokens: 2000, completionTokens: 10, cachedTokens: 1960 },
      { promptTokens: 2100, completionTokens: 10, cachedTokens: 2058 },
    ))
    expect(d).toMatchObject({
      usageRequests: 3,
      cacheObservations: 3,
      coldExcluded: 1,
      steadyObservations: 2,
      steadyPromptTokens: 4100,
      steadyCachedTokens: 4018,
      hitRatePercent: 98,
      findings: [],
    })
    expect(formatCacheDiagnostics(d)).toContain('稳态命中 98%')
    expect(formatCacheDiagnostics(d)).toContain('（排除首冷 1；平均 prompt 2.1K tok）')
  })

  it('部分轮没回 cachedTokens → missing-cache-data（不能把缺账当 0 命中摊进分母）', () => {
    const d = cacheDiagnosticsForEvents(events(
      { promptTokens: 1000, completionTokens: 10, cachedTokens: 0 },
      { promptTokens: 2000, completionTokens: 10, cachedTokens: 1000 },
      { promptTokens: 3000, completionTokens: 10 },
    ))
    expect(d.usageRequests).toBe(3)
    expect(d.cacheObservations).toBe(2)
    expect(d.missingCacheObservations).toBe(1)
    expect(d.findings).toContain('missing-cache-data')
    expect(formatCacheDiagnostics(d)).toContain('1 轮缺缓存账')
  })

  it('平均 prompt < 512 → short-prefix：命中率不可判（缓存块对齐假象）', () => {
    const d = cacheDiagnosticsForEvents(events(
      { promptTokens: 100, completionTokens: 1, cachedTokens: 0 },
      { promptTokens: 200, completionTokens: 1, cachedTokens: 50 },
      { promptTokens: 300, completionTokens: 1, cachedTokens: 100 },
    ))
    expect(d.averageSteadyPromptTokens).toBe(250)
    expect(d.findings).toContain('short-prefix')
    expect(formatCacheDiagnostics(d)).toContain('低于 512 token 块对齐')
  })

  it('长前缀 + 稳态命中 < 50% → low-hit-rate，并给出三项排查清单', () => {
    const d = cacheDiagnosticsForEvents(events(
      { promptTokens: 1000, completionTokens: 1, cachedTokens: 0 },
      { promptTokens: 2000, completionTokens: 1, cachedTokens: 200 },
      { promptTokens: 2000, completionTokens: 1, cachedTokens: 300 },
    ))
    expect(d.hitRatePercent).toBe(13)
    expect(d.findings).toContain('low-hit-rate')
    expect(d.checklist).toEqual([
      '上下文是否频繁变化',
      '提示结构是否稳定',
      '任务是否被拆得过碎',
    ])
    expect(formatCacheDiagnostics(d)).toContain('稳态命中 13%')
    expect(formatCacheDiagnostics(d)).toContain('上下文是否频繁变化')
  })

  it('只有首冷一 Request 有缓存账 → cold-only（不足以判稳态）', () => {
    const d = cacheDiagnosticsForEvents(events(
      { promptTokens: 1000, completionTokens: 1, cachedTokens: 0 },
    ))
    expect(d.steadyObservations).toBe(0)
    expect(d.findings).toContain('cold-only')
    expect(formatCacheDiagnostics(d)).toContain('只有首冷请求有缓存账')
  })
})
