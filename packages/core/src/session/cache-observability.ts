/**
 * 缓存观测诊断（G8-04）：从事件日志重算 prompt cache 的稳态命中与异常信号。
 *
 * 上游口径（Tianshu observability-harness）：缓存指标用于观察重复上下文是否被有效复用，
 * 帮助判断成本、响应速度和长任务稳定性；命中率异常时检查：
 * ①上下文是否频繁变化；②提示结构是否稳定；③任务是否被拆得过碎。
 *
 * 本模块只做**读侧诊断**，不引入成本价格表（provider 计价差异大；本仓 `spec/budget.md`
 * 已记录“成本看板需有定价表”才做）。
 */
import type { SessionEvent } from './event/schema.ts'
import { describeCacheBreak } from '../agent/cache-break.ts'

/** DeepSeek 前缀缓存按块对齐（约 512 token）：短于此的命中率不能当稳定性证据。 */
export const CACHE_BLOCK_ALIGNMENT_TOKENS = 512
/** 长前缀下稳态命中率低于此值才算异常。 */
export const LOW_CACHE_HIT_RATE_PERCENT = 50

export type CacheDiagnosticFinding = 'no-cache-data' | 'missing-cache-data' | 'cold-only' | 'short-prefix' | 'low-hit-rate'

export interface CacheDiagnostics {
  /** 有 usage 的 assistant 轮数。 */
  usageRequests: number
  /** 其中 provider 明确回了 `cachedTokens` 的轮数。 */
  cacheObservations: 0 | number
  /** 有 usage 但没回 `cachedTokens` 的轮数。 */
  missingCacheObservations: number
  /** 首个缓存账为 0 时视为冷启动，从稳态统计中排除。 */
  coldExcluded: 0 | 1
  /** 稳态统计的请求数（排除首冷）。 */
  steadyObservations: number
  steadyPromptTokens: number
  steadyCachedTokens: number
  averageSteadyPromptTokens?: number
  /** 稳态命中率（0–100，四舍五入）；无稳态账则 undefined（不伪装 0%）。 */
  hitRatePercent?: number
  findings: readonly CacheDiagnosticFinding[]
  checklist: readonly string[]
  /**
   * **缓存断裂归因**（G1-04）：`prompt/cache-break` 事件的复盘清单（最近几条）。
   * 「这次为什么没命中」由此可答——命中率数字只说明「有没有」，归因才说明「为什么」。
   */
  breaks: readonly { seq: number; summary: string; prevSystemSeq?: number }[]
}

const CHECKLIST = ['上下文是否频繁变化', '提示结构是否稳定', '任务是否被拆得过碎'] as const

/** 最多回放几条断裂（usage 一行放不下更多；多了也不是「异常」而是「一直都在断」）。 */
export const MAX_REPORTED_CACHE_BREAKS = 3

export function cacheDiagnosticsForEvents(events: readonly SessionEvent[]): CacheDiagnostics {
  type AssistantWithUsage = Extract<SessionEvent, { type: 'message/assistant' }> & { usage: NonNullable<Extract<SessionEvent, { type: 'message/assistant' }>['usage']> }
  const usages = events
    .filter((e): e is AssistantWithUsage => e.type === 'message/assistant' && e.usage !== undefined)
    .map((e) => e.usage)

  const observations = usages.filter((u) => u.cachedTokens !== undefined)
  const firstIsCold = observations[0]?.cachedTokens === 0
  const steady = firstIsCold ? observations.slice(1) : observations
  const steadyPromptTokens = steady.reduce((sum, u) => sum + u.promptTokens, 0)
  const steadyCachedTokens = steady.reduce((sum, u) => sum + (u.cachedTokens ?? 0), 0)
  const averageSteadyPromptTokens = steady.length > 0 ? steadyPromptTokens / steady.length : undefined
  const hitRatePercent = steady.length > 0 && steadyPromptTokens > 0
    ? Math.round((steadyCachedTokens / steadyPromptTokens) * 100)
    : undefined

  const findings: CacheDiagnosticFinding[] = []
  if (observations.length === 0) findings.push('no-cache-data')
  if (usages.length > observations.length) findings.push('missing-cache-data')
  if (observations.length > 0 && steady.length === 0) findings.push('cold-only')
  if (averageSteadyPromptTokens !== undefined && averageSteadyPromptTokens < CACHE_BLOCK_ALIGNMENT_TOKENS) findings.push('short-prefix')
  if (
    hitRatePercent !== undefined
    && averageSteadyPromptTokens !== undefined
    && averageSteadyPromptTokens >= CACHE_BLOCK_ALIGNMENT_TOKENS
    && hitRatePercent < LOW_CACHE_HIT_RATE_PERCENT
  ) findings.push('low-hit-rate')

  return {
    usageRequests: usages.length,
    cacheObservations: observations.length,
    missingCacheObservations: usages.length - observations.length,
    coldExcluded: firstIsCold ? 1 : 0,
    steadyObservations: steady.length,
    steadyPromptTokens,
    steadyCachedTokens,
    ...(averageSteadyPromptTokens !== undefined ? { averageSteadyPromptTokens } : {}),
    ...(hitRatePercent !== undefined ? { hitRatePercent } : {}),
    findings,
    checklist: CHECKLIST,
    breaks: cacheBreaksForEvents(events),
  }
}

/**
 * 从事件日志取断裂归因（**读侧**：真相在事件里，不在 fold 态）。
 * 文案由 `describeCacheBreak` 单一来源渲染——读侧不另写一份字段名映射。
 */
export function cacheBreaksForEvents(events: readonly SessionEvent[]): CacheDiagnostics['breaks'] {
  const out: { seq: number; summary: string; prevSystemSeq?: number }[] = []
  for (const e of events) {
    if (e.type !== 'prompt/cache-break') continue
    out.push({
      seq: e.seq,
      summary: describeCacheBreak(e.findings),
      ...(e.prevSystemSeq === undefined ? {} : { prevSystemSeq: e.prevSystemSeq }),
    })
  }
  return out.slice(-MAX_REPORTED_CACHE_BREAKS)
}

function formatTokens(tokens: number): string {
  return tokens >= 1000 ? `${(Math.round(tokens / 100) / 10).toFixed(1)}K` : String(tokens)
}

/** 人类可读的一行诊断；不动原 usage 行，避免把主表挤成两行长文本。 */
export function formatCacheDiagnostics(d: CacheDiagnostics): string {
  if (d.findings.includes('no-cache-data')) {
    return `cache 诊断：provider 未回缓存指标（0/${d.usageRequests} 轮有账）——无法判定命中率`
  }
  if (d.findings.includes('cold-only')) {
    return `cache 诊断：只有首冷请求有缓存账（1/${d.usageRequests} 轮）——不足以判稳态`
  }
  const missing = d.missingCacheObservations > 0 ? `；${d.missingCacheObservations} 轮缺缓存账` : ''
  const cold = d.coldExcluded > 0 ? `排除首冷 ${d.coldExcluded}；` : ''
  const average = `平均 prompt ${formatTokens(Math.round(d.averageSteadyPromptTokens ?? 0))} tok）`
  const head = `cache 诊断：${d.cacheObservations}/${d.usageRequests} 轮有缓存账${missing}；稳态命中 ${d.hitRatePercent}%（${cold}${average}`
  if (d.findings.includes('short-prefix')) {
    return `${head}——低于 512 token 块对齐，命中率不可判`
  }
  if (d.findings.includes('low-hit-rate')) {
    return `${head}——异常：${d.checklist.join(' / ')}`
  }
  return head
}

/**
 * 断裂归因的一行（没有断裂 ⇒ undefined，**逐轮多一行会把 usage 挤满**）。
 * 复盘指引：拿 seq 与 `prevSystemSeq` 去日志里取**前后两份原文**（system 正文本来就在日志里）。
 */
export function formatCacheBreaks(breaks: CacheDiagnostics['breaks']): string | undefined {
  if (breaks.length === 0) return undefined
  const 逐条 = breaks.map((b) => `#${b.seq} ${b.summary}`).join('；')
  return `cache 断裂：${逐条}（复盘：取这些 seq 与其 prevSystemSeq 的 prompt/system 原文对比）`
}
