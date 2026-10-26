import { describe, expect, it } from 'vitest'

import { cacheDiagnosticsForEvents, formatCacheBreaks, formatCacheDiagnostics } from '../../src/session/cache-observability.ts'
import { describeCacheBreak } from '../../src/agent/cache-break.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/** 缓存观测（G8-04）：长会话成本、响应速度与稳定性的读侧诊断。 */

const base = { sessionId: 's1', ts: '2026-09-21T00:00:00.000Z' }

// 返回**具体分支**（不是 `SessionEvent` 联合）：否则本文件里给事件加字段会被联合上下文挡下，
// 只能靠 `as SessionEvent` 蒙过去 —— 那正好把「字段名写错」也一起蒙了。
function assistant(seq: number, usage?: { promptTokens: number; completionTokens: number; cachedTokens?: number }): Extract<SessionEvent, { type: 'message/assistant' }> {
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

/**
 * 单样本不是率（2026-10-23）：`hitRatePercent` 的定义是「**稳态**命中率」，
 * 而一轮的比值不是率 —— 首轮的低命中常常只是「前缀刚建立」（缓存按块对齐，命中几百 token）。
 * 真日志里 85 份中有 19 份只有一轮缓存账，其中 3 份被旧口径判成「异常」并让用户去查
 * 「上下文是否频繁变化 / 提示结构是否稳定」，那是**假警报**。
 */
describe('稳态命中率的最小样本量（单轮不算率）', () => {
  it('★ 只有一轮有账 + 低命中 → 不报 low-hit-rate，单列这一轮的命中率', () => {
    // 真日志里的形状：21273 prompt / 768 cached ⇒ 4%，旧口径直接判「异常」
    const d = cacheDiagnosticsForEvents(events({ promptTokens: 21273, completionTokens: 100, cachedTokens: 768 }))
    expect(d.steadyObservations).toBe(1)
    expect(d.hitRatePercent, '一轮的比值不是「稳态」命中率').toBeUndefined()
    expect(d.onlySampleRatePercent, '这一轮的数照样说，只是换个名字').toBe(4)
    expect(d.findings).toContain('insufficient-steady')
    expect(d.findings, '单轮不许判异常').not.toContain('low-hit-rate')
    const line = formatCacheDiagnostics(d)
    expect(line).toContain('这一轮命中 4%')
    expect(line).toContain('算不出稳态命中率')
    expect(line, '别让用户去查不存在的故障').not.toContain('上下文是否频繁变化')
  })

  it('★ 首冷 + 只跟了一轮 ⇒ 同样不判率（口径不许只对「只有一轮」这一种形状生效）', () => {
    const d = cacheDiagnosticsForEvents(events(
      { promptTokens: 1000, completionTokens: 1, cachedTokens: 0 },
      { promptTokens: 3000, completionTokens: 1, cachedTokens: 2940 },
    ))
    expect(d.coldExcluded).toBe(1)
    expect(d.steadyObservations).toBe(1)
    expect(d.hitRatePercent).toBeUndefined()
    expect(d.onlySampleRatePercent).toBe(98)
    expect(d.findings).toContain('insufficient-steady')
    expect(formatCacheDiagnostics(d)).toContain('算不出稳态命中率')
  })

  it('★ 正控：两轮稳态 ⇒ 照旧报稳态命中率、不出现「样本不足」（默认两侧都钉住）', () => {
    const d = cacheDiagnosticsForEvents(events(
      { promptTokens: 2000, completionTokens: 1, cachedTokens: 1900 },
      { promptTokens: 2000, completionTokens: 1, cachedTokens: 1900 },
    ))
    expect(d.steadyObservations).toBe(2)
    expect(d.hitRatePercent).toBe(95)
    expect(d.onlySampleRatePercent, '两轮以上时单轮那一格该空着').toBeUndefined()
    expect(d.findings).not.toContain('insufficient-steady')
    expect(formatCacheDiagnostics(d)).toContain('稳态命中 95%')
  })
})

describe('缓存断裂归因的读侧（G1-04）', () => {
  const 断裂 = (seq: number, extra: Record<string, unknown> = {}): SessionEvent => ({
    ...base,
    seq,
    type: 'prompt/cache-break',
    findings: [{ field: 'tool-schema', before: 'aaaa', after: 'bbbb', detail: 'read_file' }],
    prevSystemSeq: 9,
    ...extra,
  })

  it('★ 从**事件**读出断裂（不走 fold 态）并渲染成一行（含点名与复盘指引）', () => {
    const d = cacheDiagnosticsForEvents([...events({ promptTokens: 5000, completionTokens: 10, cachedTokens: 4000 }), 断裂(7)])
    expect(d.breaks).toEqual([{ seq: 7, summary: '工具 schema 变了（read_file）', prevSystemSeq: 9 }])
    const line = formatCacheBreaks(d.breaks)
    expect(line).toContain('#7')
    expect(line).toContain('read_file')
    // 复盘指引：**system 断裂看两份 prompt/system 原文；工具断裂看 detail**（逐工具原文不在日志里）
    expect(formatCacheDiagnostics(cacheDiagnosticsForEvents([断裂(8)]))).toBeDefined()
    expect(formatCacheBreaks(cacheDiagnosticsForEvents([{ ...断裂(9), findings: [{ field: 'system', before: 'a', after: 'b' }] } as SessionEvent]).breaks))
      .toContain('#9')
  })

  it('★ G1-56：**预期下降**照样列出（事实）但不算进 breaksTotal，单列 expectedDrops', () => {
    const d = cacheDiagnosticsForEvents([
      断裂(7),
      断裂(8, { findings: [], expected: true, expectedReason: '紧邻的回收清掉了被遮蔽的工具结果' }),
    ])
    expect(d.breaksTotal, '只数非预期的那条').toBe(1)
    expect(d.expectedDrops).toBe(1)
    expect(d.breaks.map((b) => b.seq), '预期的那条照样在列表里（它是事实）').toEqual([7, 8])
    expect(d.breaks[1]!.summary, '明说是预期的，别让人去查不存在的故障').toContain('预期下降')
  })

  it('★ G1-54/55：渲染带上**实测降幅**与无改动时的时效判定', () => {
    const d = cacheDiagnosticsForEvents([
      断裂(7, { findings: [], measured: { prevCacheRead: 10_000, cacheRead: 3_000, drop: 7_000 }, sinceLastAssistantMs: 2 * 60 * 60_000 }),
    ])
    expect(d.breaks[0]!.summary).toContain('命中 10000 → 3000（降 7000）')
    expect(d.breaks[0]!.summary).toContain('无客户端改动')
    expect(d.breaks[0]!.summary).toContain('大概率服务端缓存已过期')
  })

  it('没有断裂 ⇒ 渲染 undefined（正常续跑不该多占一行）', () => {
    expect(formatCacheBreaks([])).toBeUndefined()
    expect(cacheDiagnosticsForEvents(events({ promptTokens: 10, completionTokens: 1 })).breaks).toEqual([])
  })

  it('断裂多也只回放最近 N 条（usage 一行放不下更多；无 prevSystemSeq 的老事件也不崩）', () => {
    const many = cacheDiagnosticsForEvents([断裂(3), 断裂(4, { prevSystemSeq: undefined }), 断裂(5), 断裂(6), 断裂(7)])
    expect(many.breaks.map((b) => b.seq)).toEqual([5, 6, 7])
    expect(formatCacheBreaks(many.breaks)).not.toContain('undefined')
  })
})

/**
 * `G1-04` 自审 M5 的读侧：日志里标了「这一轮无从归因」，usage 上要说得出来。
 *
 * 与 `missingCacheObservations`（provider 没回缓存账）**不是同一件事**：这里是「账给了、但没基线可比」。
 * 混成一个数，用户会去查 provider —— 该查的是「这轮为什么没基线」（首轮 / 基线被挤掉 / 上轮没账）。
 */
describe('无归因轮次的读侧（G1-04 自审 M5）', () => {
  const 无归因 = (seq: number): SessionEvent => ({
    ...assistant(seq, { promptTokens: 5000, completionTokens: 10, cachedTokens: 4000 }),
    cacheUnattributed: true,
  })

  it('★ 数出来并说清楚是「无从归因」，不与「缺缓存账」混为一谈', () => {
    const d = cacheDiagnosticsForEvents([无归因(2), assistant(3, { promptTokens: 5000, completionTokens: 10, cachedTokens: 5000 })])
    expect(d.unattributedRequests).toBe(1)
    expect(d.missingCacheObservations, '两轮的缓存账都在 ⇒ 不是 provider 没给').toBe(0)
    const line = formatCacheDiagnostics(d)
    expect(line).toContain('1 轮无从归因')
    expect(line).not.toContain('缺缓存账')
  })

  it('没标 ⇒ 0 且一个字都不印（旧日志同义：不虚报也不降级）', () => {
    const d = cacheDiagnosticsForEvents(events({ promptTokens: 5000, completionTokens: 10, cachedTokens: 5000 }))
    expect(d.unattributedRequests).toBe(0)
    expect(formatCacheDiagnostics(d)).not.toContain('无从归因')
  })
})

describe('断裂归因的文案与总数（G1-04 自审 M6）', () => {
  const 断裂 = (seq: number, findings: unknown[]): SessionEvent =>
    ({ sessionId: 's1', seq, ts: '2026-09-21T00:00:00.000Z', type: 'prompt/cache-break', findings } as SessionEvent)

  it('★ 文案要留住**关键数字**：`历史被重写（40 → 3 条）`、`模型变了（a → b）`、`静态 system 变了`', () => {
    expect(describeCacheBreak([{ field: 'history-rewritten', before: '40', after: '3' }])).toBe('历史被重写（40 → 3 条）')
    expect(describeCacheBreak([{ field: 'model', before: 'm1', after: 'm2' }])).toBe('模型变了（m1 → m2）')
    expect(describeCacheBreak([{ field: 'system', before: 'a', after: 'b' }])).toBe('静态 system 变了')
    expect(describeCacheBreak([{ field: 'tool-schema', before: 'a', after: 'b', detail: 'read_file（description 变了）' }]))
      .toBe('工具 schema 变了（read_file（description 变了））')
    expect(describeCacheBreak([{ field: 'tools', before: 'a', after: 'b' }]), 'detail 为空时不许渲染成裸词').toBe('工具清单变了')
  })

  it('★ 超过回放上限 ⇒ 说出总数（不许静默丢）', () => {
    const events = [断裂(3, [{ field: 'system', before: 'a', after: 'b' }]), 断裂(4, [{ field: 'system', before: 'a', after: 'b' }]), 断裂(5, [{ field: 'system', before: 'a', after: 'b' }]), 断裂(6, [{ field: 'system', before: 'a', after: 'b' }]), 断裂(7, [{ field: 'system', before: 'a', after: 'b' }])]
    const d = cacheDiagnosticsForEvents(events)
    expect(d.breaksTotal).toBe(5)
    expect(d.breaks.map((b) => b.seq)).toEqual([5, 6, 7])
    expect(formatCacheBreaks(d.breaks, d.breaksTotal)).toContain('最近 3/5 条')
  })
})
