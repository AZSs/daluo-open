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
import { describeCacheBreak, describeCacheGap } from '../agent/cache-break.ts'

/** DeepSeek 前缀缓存按块对齐（约 512 token）：短于此的命中率不能当稳定性证据。 */
export const CACHE_BLOCK_ALIGNMENT_TOKENS = 512
/** 长前缀下稳态命中率低于此值才算异常。 */
export const LOW_CACHE_HIT_RATE_PERCENT = 50
/**
 * 「稳态」至少要有这么多轮缓存账——**一轮的比值不是率**（2026-10-23）。
 *
 * 一轮的低命中常常只是「前缀刚建立」：缓存按块对齐，首轮往往只命中几百 token 的公共前缀。
 * 旧口径用「首轮 `cachedTokens === 0` 才算冷」把它排除，可首轮真回了 768 token 时就不排了
 * ⇒ 单样本直接判「命中率异常」，让用户去查一个不存在的故障（真日志 85 份里 3 份被这样误判）。
 */
export const MIN_STEADY_OBSERVATIONS = 2

export type CacheDiagnosticFinding = 'no-cache-data' | 'missing-cache-data' | 'cold-only' | 'insufficient-steady' | 'short-prefix' | 'low-hit-rate'

export interface CacheDiagnostics {
  /** 有 usage 的 assistant 轮数。 */
  usageRequests: number
  /** 其中 provider 明确回了 `cachedTokens` 的轮数。 */
  cacheObservations: 0 | number
  /** 有 usage 但没回 `cachedTokens` 的轮数。 */
  missingCacheObservations: number
  /**
   * 有 usage 但**无从归因**的轮数（`G1-04` 自审 M5，来自 `message/assistant.cacheUnattributed`）。
   * 与 `missingCacheObservations` 不是一回事：那个是「provider 这一轮没给缓存账」，这个是
   * 「账给了、但没有可比基线 ⇒ 断没断不知道」（进程首轮 / 基线被 fan-out 挤掉）。
   */
  unattributedRequests: number
  /** 首个缓存账为 0 时视为冷启动，从稳态统计中排除。 */
  coldExcluded: 0 | 1
  /** 稳态统计的请求数（排除首冷）。 */
  steadyObservations: number
  steadyPromptTokens: number
  steadyCachedTokens: number
  averageSteadyPromptTokens?: number
  /** 稳态命中率（0–100，四舍五入）；稳态不足 `MIN_STEADY_OBSERVATIONS` 轮则 undefined（不伪装 0%，也不拿单轮当率）。 */
  hitRatePercent?: number
  /**
   * **只有一轮**缓存账时那一轮的实测命中率（0–100）。它**不是**稳态命中率——一轮的比值不是率，
   * 而首轮的低命中通常只是「前缀刚建立」。单列这一格是为了既不丢信息、也不把一次读数说成率。
   */
  onlySampleRatePercent?: number
  findings: readonly CacheDiagnosticFinding[]
  checklist: readonly string[]
  /**
   * **缓存断裂归因**（G1-04）：`prompt/cache-break` 事件的复盘清单（最近几条）。
   * 「这次为什么没命中」由此可答——命中率数字只说明「有没有」，归因才说明「为什么」。
   */
  breaks: readonly { seq: number; summary: string; prevSystemSeq?: number }[]
  /** 日志里断裂归因的**总条数**（`breaks` 只回放最近几条；不报总数就会被误读成「只断过这几条」）。 */
  breaksTotal: number
  /**
   * 其中**我们自己造的**下降（`G1-56`：紧随其后的压缩 / 回收）——**不算故障**，单列出来。
   * `breaksTotal` 只数非预期的那些，否则「回收一次算一次断裂」，命中率诊断就没人信了。
   */
  expectedDrops: number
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
  // 「率」要 ≥ MIN_STEADY_OBSERVATIONS 轮才成立；只有一轮时把那一轮的数单列（口径不同 ⇒ 字段不同）。
  const hitRatePercent = steady.length >= MIN_STEADY_OBSERVATIONS && steadyPromptTokens > 0
    ? Math.round((steadyCachedTokens / steadyPromptTokens) * 100)
    : undefined
  const onlySampleRatePercent = steady.length === 1 && steadyPromptTokens > 0
    ? Math.round((steadyCachedTokens / steadyPromptTokens) * 100)
    : undefined

  const findings: CacheDiagnosticFinding[] = []
  if (observations.length === 0) findings.push('no-cache-data')
  if (usages.length > observations.length) findings.push('missing-cache-data')
  if (observations.length > 0 && steady.length === 0) findings.push('cold-only')
  if (steady.length === 1) findings.push('insufficient-steady')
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
    unattributedRequests: events.filter((e) => e.type === 'message/assistant' && e.cacheUnattributed === true).length,
    coldExcluded: firstIsCold ? 1 : 0,
    steadyObservations: steady.length,
    steadyPromptTokens,
    steadyCachedTokens,
    ...(averageSteadyPromptTokens !== undefined ? { averageSteadyPromptTokens } : {}),
    ...(hitRatePercent !== undefined ? { hitRatePercent } : {}),
    ...(onlySampleRatePercent !== undefined ? { onlySampleRatePercent } : {}),
    findings,
    checklist: CHECKLIST,
    breaks: cacheBreaksForEvents(events),
    breaksTotal: cacheBreakCountForEvents(events),
    expectedDrops: cacheBreakCountForEvents(events, { expectedOnly: true }),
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
    // 预期下降（G1-56）照样列出来（它是**事实**），但**明说是预期的** —— 否则用户会去查一个不存在的故障。
    const 前缀 = e.expected === true ? `预期下降（${e.expectedReason ?? '我们自己刚做的事'}）：` : ''
    const 量 = e.measured === undefined ? '' : `命中 ${e.measured.prevCacheRead} → ${e.measured.cacheRead}（降 ${e.measured.drop}）：`
    // 时效维（G1-55）：**只有「无客户端改动」才说话**（改过东西时下降本来就有解释，别抢话）。
    const 时效 = e.sinceLastAssistantMs === undefined ? undefined : describeCacheGap(e.sinceLastAssistantMs, e.findings.length > 0)
    out.push({
      seq: e.seq,
      summary: `${前缀}${量}${describeCacheBreak(e.findings)}${时效 === undefined ? '' : `；${时效}`}`,
      ...(e.prevSystemSeq === undefined ? {} : { prevSystemSeq: e.prevSystemSeq }),
    })
  }
  return out.slice(-MAX_REPORTED_CACHE_BREAKS)
}

/** 日志里全部断裂归因的条数（读侧只回放最近 N 条 ⇒ 要能说出「一共几条、这里没显示几条」）。 */
export function cacheBreakCountForEvents(events: readonly SessionEvent[], opts?: { expectedOnly?: boolean }): number {
  let n = 0
  for (const e of events) {
    if (e.type !== 'prompt/cache-break') continue
    const isExpected = e.expected === true
    if (opts?.expectedOnly === true ? isExpected : !isExpected) n += 1
  }
  return n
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
  // 上面两个早退分支（0 轮有账 / 只有首冷）本身就说清了归因面 ⇒ 这里只在「有稳态账」时补这一位，
  // 免得同一行把「有几轮没数据」说两遍。
  const unattributed = d.unattributedRequests > 0 ? `；${d.unattributedRequests} 轮无从归因` : ''
  const cold = d.coldExcluded > 0 ? `排除首冷 ${d.coldExcluded}；` : ''
  const average = `平均 prompt ${formatTokens(Math.round(d.averageSteadyPromptTokens ?? 0))} tok）`
  // **率与单次读数分开说**：`稳态命中 X%` 只在 ≥2 轮时出现；只有一轮时说「这一轮命中 X%」，
  // 否则读者会把一次读数当成率，进而去查「上下文是否频繁变化」这个并不存在的问题。
  const 命中 = d.hitRatePercent !== undefined
    ? `稳态命中 ${d.hitRatePercent}%（${cold}${average}`
    : d.onlySampleRatePercent !== undefined
      ? `这一轮命中 ${d.onlySampleRatePercent}%（${cold}${average}`
      : undefined
  const 单样本 = d.findings.includes('insufficient-steady') ? `；只有 ${d.steadyObservations} 轮缓存账，算不出稳态命中率` : ''
  const head = `cache 诊断：${d.cacheObservations}/${d.usageRequests} 轮有缓存账${missing}${unattributed}${命中 === undefined ? '' : `；${命中}`}${单样本}`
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
 *
 * 复盘指引按字段分流（2026-09-21 自审 M3）：
 * - `静态 system 变了` ⇒ 拿 seq 与 `prevSystemSeq` 取**前后两份 `prompt/system` 原文**对比（正文在日志里）；
 * - `工具 schema 变了` ⇒ 看事件里的 `detail`（点名到工具 + 是哪一半变的）——逐工具原文**不在日志里**
 *   （`prompt/system` 只记工具名与整体指纹），要改什么得回代码/配置；
 * - `历史被重写` ⇒ 看那几个 seq 之间的 `compaction/summary`（条数变化也写在文案里）。
 */
export function formatCacheBreaks(breaks: CacheDiagnostics['breaks'], total = breaks.length): string | undefined {
  if (breaks.length === 0) return undefined
  const 逐条 = breaks.map((b) => `#${b.seq} ${b.summary}`).join('；')
  // **总数要说出来**：只回放最近 N 条而不报总数，复盘者会以为就断了这几条
  const 头部 = total > breaks.length ? `cache 断裂（最近 ${breaks.length}/${total} 条）：` : 'cache 断裂：'
  return `${头部}${逐条}`
}
