/**
 * **eval 产物的缓存命中列 + 汇总口径**（`P2`，spec/eval-harness.md 演进「对外缓存命中对标表」）。
 *
 * 缺口（研究结论）：本仓对缓存只有**自家聚合**（`cache-observability.ts` 的日志诊断），eval 跑批产物里
 * 没有 per-task 的 prompt/cached/命中率列，也没有「这份数怎么算的」口径——于是对外只能说"我们大概
 * 99%"，别人没法复算。若存把五道同题的命中率做成表并给公式与限制。本仓补**列 + 汇总 + 口径**，
 * 不搬它的跨框架对比结论（口径不同就不可比，见 spec 的边界）。
 *
 * 口径（复用 `cache-observability.ts` 的稳态定义，**不另写一套**）：
 * - 每任务：`promptTokens`/`cachedTokens` = **稳态轮**（首轮 `cachedTokens===0` 视为冷启动排除）的合计；
 *   `hitRatePercent` 只在稳态轮 >= `MIN_STEADY_OBSERVATIONS` 时才给（一轮的比值不是率）；
 *   `missingCachedRounds` = 有 usage 但 provider 没回缓存账的轮数（**缺账单列**，不和 0% 混）；
 * - 汇总：**按 token 加权**——Σcached / Σprompt（只加有稳态账的任务），并同时报「几个任务有稳态账、
 *   几个缺账、几个只跑出首冷」；不足任何稳态账 => 命中率 `undefined`（不伪装 0%）。
 *
 * 边界：这是**本仓自测口径**，不是榜单。跨框架对照必须同模型/同任务/同试次/同协议才可比——
 * 本仓只给可复算的产品（列 + 口径 + 原始归档），不宣称"比 X 好/差"。
 */
import { cacheDiagnosticsForEvents, MIN_STEADY_OBSERVATIONS } from '../../packages/core/src/session/cache-observability.ts'
import type { SessionEvent } from '../../packages/core/src/session/event/schema.ts'

/** 一个用例的缓存列（见文件头口径）。 */
export interface 用例缓存列 {
  /** 稳态轮的 prompt token 合计（首冷已排除）。 */
  promptTokens: number
  /** 稳态轮的 cached token 合计；**一轮缓存账都没有 => undefined**（不伪造 0）。 */
  cachedTokens?: number
  /** 稳态命中率（0–100，四舍五入）；稳态轮不足 `MIN_STEADY_OBSERVATIONS` => undefined。 */
  hitRatePercent?: number
  /** 参与命中率统计的轮数（换算法：稳态轮）。 */
  steadyObservations: number
  /** 首轮被判为冷启动并排除（0/1）。 */
  coldExcluded: 0 | 1
  /** 有 usage 但没回缓存账的轮数（「缺账单」列；与 0% 命中不是一回事）。 */
  missingCachedRounds: number
  /** 诊断发现（`no-cache-data` / `missing-cache-data` / `insufficient-steady` …），原样保留。 */
  findings: readonly string[]
}

/** 从一个用例的事件流算缓存列（薄包装：口径全在 `cacheDiagnosticsForEvents`）。 */
export function 用例缓存列(events: readonly SessionEvent[]): 用例缓存列 {
  const d = cacheDiagnosticsForEvents(events)
  return {
    promptTokens: d.steadyPromptTokens,
    ...(d.cacheObservations > 0 ? { cachedTokens: d.steadyCachedTokens } : {}),
    ...(d.hitRatePercent !== undefined ? { hitRatePercent: d.hitRatePercent } : {}),
    steadyObservations: d.steadyObservations,
    coldExcluded: d.coldExcluded,
    missingCachedRounds: d.missingCacheObservations,
    findings: d.findings,
  }
}

/** 跑批汇总（按 token 加权；口径句随数一起出，任何人可复算）。 */
export interface 缓存汇总 {
  /** 参与加权的 prompt token 合计（只含有稳态账的任务）。 */
  promptTokens: number
  /** 参与加权的 cached token 合计；无任何缓存账 => undefined。 */
  cachedTokens?: number
  /** 加权命中率（Σcached/Σprompt，四舍五入）；无稳态账 => undefined。 */
  hitRatePercent?: number
  /** 有稳态账（稳态轮 >= MIN）的任务数。 */
  steadyCases: number
  /** 缺缓存账（有 usage 却没回 cachedTokens）的任务数。 */
  missingCases: number
  /** 只跑出首冷（稳态轮为 0）的任务数。 */
  coldOnlyCases: number
  /** 口径说明（逐句可核）。 */
  notes: string[]
}

/**
 * 口径句的**唯一来源**（归档与报告共用）：改口径只改这里。
 * 逐句可核：命中率公式 / 稳态定义 / 缺账单列 / 自测非榜单边界。
 */
export function 缓存口径(MIN稳态轮数: number = MIN_STEADY_OBSERVATIONS): string[] {
  return [
    '命中率 = Σcached / Σprompt（按 token 加权，只加有稳态账的任务）',
    `稳态 = 排除首轮 cachedTokens===0 的冷启动；命中率至少 ${MIN稳态轮数} 轮才给（一轮的比值不是率）`,
    '缺账单 = 有 usage 但 provider 没回 cachedTokens 的轮数——它不是 0% 命中，单列',
    '本口径是自测，不是榜单；跨框架对照需同模型/同任务/同试次/同协议',
  ]
}

export function 汇总缓存(列s: readonly 用例缓存列[]): 缓存汇总 {
  const 有态 = 列s.filter((c) => c.steadyObservations >= MIN_STEADY_OBSERVATIONS && c.cachedTokens !== undefined)
  const promptTokens = 有态.reduce((s, c) => s + c.promptTokens, 0)
  const cachedTokens = 有态.reduce((s, c) => s + (c.cachedTokens ?? 0), 0)
  return {
    promptTokens,
    steadyCases: 有态.length,
    missingCases: 列s.filter((c) => c.missingCachedRounds > 0).length,
    coldOnlyCases: 列s.filter((c) => c.coldExcluded === 1 && c.steadyObservations === 0).length,
    ...(有态.length > 0 ? { cachedTokens } : {}),
    ...(有态.length > 0 && promptTokens > 0 ? { hitRatePercent: Math.round((cachedTokens / promptTokens) * 100) } : {}),
    notes: 缓存口径(),
  }
}

/** 渲染成一行终端摘要（`run-evals` 文本档末行；JSON 档给结构）。 */
export function render缓存行(汇: 缓存汇总): string {
  const 率 = 汇.hitRatePercent !== undefined ? `${汇.hitRatePercent}%` : '(无稳态账)'
  const cached = 汇.cachedTokens !== undefined ? String(汇.cachedTokens) : '(无)'
  return `缓存（稳态口径）：prompt ${汇.promptTokens} / cached ${cached} / 命中率 ${率}`
    + `（有稳态账 ${汇.steadyCases} 条、缺账 ${汇.missingCases} 条、只首冷 ${汇.coldOnlyCases} 条；Σcached/Σprompt 加权）`
}
