/**
 * **基准结果归档**（`P1-o`，spec/eval-harness.md 演进「对外可核查的成绩单」）。
 *
 * 缺口（研究结论）：本仓有真跑过的外部 benchmark（TB / SWE Lite），但结果只散在 `.scratch` 与
 * spec 叙述里，**没有仓内可核查的成绩单**——「跑过」与「拿得出、别人能复算」是两件事。若存把 89 题
 * 逐题 CSV/JSON/xlsx 与口径声明一起发。本仓不照抄它的榜单叙事（自测 ≠ 官方榜），只补**归档格式 +
 * 口径字段 + 闸**：
 *
 * 每条结果必须能回答五个问题（缺一即闸红）：
 * - **case**：哪道题（名字稳定，可对回用例集）；
 * - **score**：得分（本题判据过=1、不过=0；不编小数）；
 * - **ok**：判据是否通过（与 score 同源，冗余是为了人读与机器读各取所需）；
 * - **model**：跑在哪个模型上（缺省脚本化模型 `'scripted'`——脚本模式跑的是假模型，**不许冒充真模型**）；
 * - **trials** / **timeoutMs**：试次与**超时口径**（两套超时口径不可混用——`spec/eval-harness.md`
 *   的既有纪律；不写就没人知道「没过」是模型不行还是超时被杀）。
 *
 * 归档文件头还带 `format`/`suite`/`generatedAt`：格式版本让未来读侧能拒收陌生结构；`generatedAt`
 * 让「这份成绩单什么时候跑的」可查。
 */

/** 归档格式版本（读侧据此拒收陌生结构）。 */
export const ARCHIVE_FORMAT = 'daluo-benchmark-v1'

export interface BenchmarkCaseResult {
  case: string
  /** 判据是否通过。 */
  ok: boolean
  /** 得分（本题：过=1、不过=0；**不编**部分分）。 */
  score: number
  /** 单题墙钟毫秒（可缺——脚本模式的部分用例可能没量）。 */
  durationMs?: number
}

export interface BenchmarkArchive {
  format: typeof ARCHIVE_FORMAT
  suite: string
  /** 模型名；脚本模式必须写 `'scripted'`（不许冒充真模型）。 */
  model: string
  /** 每题试次（≥1）。 */
  trials: number
  /** 超时口径（毫秒；每题/每次尝试的超时上界，0 = 未设）。 */
  timeoutMs: number
  generatedAt: string
  results: BenchmarkCaseResult[]
}

/** 构造归档（由 `run-evals` 调；也供判据直喂形状）。 */
export function buildArchive(input: {
  suite: string
  model: string
  results: readonly { case: string; ok: boolean; durationMs?: number }[]
  trials?: number
  timeoutMs?: number
  generatedAt?: string
}): BenchmarkArchive {
  return {
    format: ARCHIVE_FORMAT,
    suite: input.suite,
    model: input.model,
    trials: input.trials ?? 1,
    timeoutMs: input.timeoutMs ?? 0,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    results: input.results.map((r) => ({
      case: r.case,
      ok: r.ok,
      score: r.ok ? 1 : 0,
      ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}),
    })),
  }
}

/**
 * **口径字段校验**（闸与读侧共用同一份判据，不各写一套）：返回问题清单（空 = 合格）。
 * 判的是「这份成绩单能不能被别人复算」，不是「分数好不好看」。
 */
export function archiveFieldProblems(原始: unknown): string[] {
  const 问题: string[] = []
  if (原始 === null || typeof 原始 !== 'object' || Array.isArray(原始)) return ['不是 JSON 对象']
  const a = 原始 as Record<string, unknown>
  if (a.format !== ARCHIVE_FORMAT) 问题.push(`format 必须是 '${ARCHIVE_FORMAT}'（收到 ${JSON.stringify(a.format)}）`)
  if (typeof a.suite !== 'string' || a.suite.trim() === '') 问题.push('缺 suite（哪套用例）')
  if (typeof a.model !== 'string' || a.model.trim() === '') 问题.push('缺 model（跑在哪个模型上；脚本模式必须写 scripted）')
  if (typeof a.trials !== 'number' || !Number.isInteger(a.trials) || a.trials < 1) 问题.push('trials 必须是 ≥1 的整数')
  if (typeof a.timeoutMs !== 'number' || !Number.isFinite(a.timeoutMs) || a.timeoutMs < 0) 问题.push('缺 timeoutMs（超时口径；0 = 未设也要写）')
  if (typeof a.generatedAt !== 'string' || Number.isNaN(Date.parse(a.generatedAt))) 问题.push('generatedAt 必须是可解析的时间')
  if (!Array.isArray(a.results) || a.results.length === 0) {
    问题.push('results 必须是非空数组')
    return 问题
  }
  a.results.forEach((r, i) => {
    if (r === null || typeof r !== 'object' || Array.isArray(r)) {
      问题.push(`results[${i}] 不是对象`)
      return
    }
    const x = r as Record<string, unknown>
    if (typeof x.case !== 'string' || x.case.trim() === '') 问题.push(`results[${i}] 缺 case`)
    if (typeof x.ok !== 'boolean') 问题.push(`results[${i}] ok 必须是布尔`)
    if (typeof x.score !== 'number' || !Number.isFinite(x.score)) 问题.push(`results[${i}] 缺 score`)
  })
  return 问题
}
