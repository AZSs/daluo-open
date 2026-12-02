/**
 * CLI 结构化输出（`--output-format text|json|stream-json`，`spec/cli-structured-output.md`，`G9-02`）。
 *
 * 为什么单独立一个模块：`--output-format` 的**判定**（哪些档位合法、`is_error` 怎么算、
 * 一条 NDJSON 行长什么样）必须能**单测**；`run.ts` 顶层 `main()` 是 import 即执行副作用的，
 * 判定写在里面就只能靠真子进程间接验证（`G9-03` 那片吃过这个亏）。
 *
 * 三条不许漂的口径：
 * ① `is_error` **与进程退出码同源**（`errors.ts` 的 `STOP_REASON_EXIT_CODES`）——「唯一算成功的档是
 *    `plan-submitted`」只在那张表里定义一次，这里不另立一套「非 success 即错」。
 * ② 非法档位**抛错**，绝不静默退化成 `text`（静默退化 ⇒ 脚本静默拿到人读文本，是最难自查的一类失败）。
 * ③ `text` 档在这份模块里**没有任何分支**：老档的行为由 `run.ts` 原样保留，不借机改。
 */
import type { RunOutput, RunStopReason } from '@daluo/core'

import { exitCodeForStopReason } from './errors.ts'

export type OutputFormat = 'text' | 'json' | 'stream-json'

/** 合法档位（**唯一清单**：usage 文案、报错文案、校验都据它）。 */
export const OUTPUT_FORMATS: readonly OutputFormat[] = ['text', 'json', 'stream-json']

/** 缺省档 = 现状（回复 + `日志:` 两行）。 */
export const DEFAULT_OUTPUT_FORMAT: OutputFormat = 'text'

function isOutputFormat(value: string): value is OutputFormat {
  return (OUTPUT_FORMATS as readonly string[]).includes(value)
}

/** `text` 以外都要把 stdout 让给结构化数据（人读信息改走 stderr）。 */
export function isStructuredFormat(format: OutputFormat): boolean {
  return format !== DEFAULT_OUTPUT_FORMAT
}

/**
 * 解析 `--output-format` 的取值：缺省（未给）⇒ `text`；非法值 ⇒ **抛错**（调用方转 `EXIT.input`）。
 * 大小写不宽容（`JSON` 不是本仓的档位名）——宽容化会让「写错的档」看起来能用。
 */
export function parseOutputFormat(raw: string | undefined): OutputFormat {
  if (raw === undefined) return DEFAULT_OUTPUT_FORMAT
  if (isOutputFormat(raw)) return raw
  throw new Error(`--output-format 只接受 ${OUTPUT_FORMATS.join(' | ')}，收到 "${raw}"`)
}

export interface ResultPayloadInput {
  sessionId: string
  logFile: string
  /** 最终回复文本（`RunOutput.reply`）。 */
  reply: string
  /** 本轮的墙钟耗时（进程内 `Date.now()` 差；**不是** provider 侧延迟）。 */
  durationMs: number
  stopReason?: RunStopReason
  turns?: number
  usage?: RunOutput['usage']
  /** 收尾时的上下文水位（`RunOutput.contextTokens`：最后一次请求实测的 prompt，且晚于最后一次压缩）。 */
  contextTokens?: number
  /** 窗口（**分母**）——收缩时从 `SessionCompactBudget.contextWindowTokens` 取，与 `contextTokens` 成对出现。 */
  contextWindow?: number
  /** 本次 run 生效的时长上限（`RunOutput.budgetMs`：没设 `maxDurationMs` 就没这个字段）。 */
  budgetMs?: number
  /** 本次 run 的实际墙钟（`RunOutput.elapsedMs`；spec/budget-duration-observability.md）。 */
  elapsedMs?: number
  /** 只在 `budget-time` 停止时出现：`elapsedMs − budgetMs`（回合边界判据实际超了多少）。 */
  budgetOverrunMs?: number
  /** **整次 run** 的墙钟（含 queued 回合；`RunOutput.runElapsedMs`，2026-12-02 对抗审查）。编排器算外部硬超时看它。 */
  runElapsedMs?: number
  /**
   * 收尾时**仍在跑**的后台任务数（issue #48）：宿主据此知道这次停止有没有留下尾巴。
   * **0 不写**（没有尾巴时这个字段没有信息量；写 0 会让宿主以为要处理一个「0 号尾巴」）。
   */
  backgroundTasksPending?: number
}

/**
 * `result` 对象（`json` 的全部 stdout / `stream-json` 的最后一行）。
 * 字段名取 **snake_case**（`session_id` / `log_file` / `duration_ms` / `stop_reason`）——与上游逐字对齐。
 */
export interface ResultPayload {
  type: 'result'
  subtype: string
  is_error: boolean
  session_id: string
  log_file: string
  result: string
  duration_ms: number
  turns?: number
  usage?: RunOutput['usage']
  stop_reason?: RunStopReason
  /**
   * 上下文水位与窗口（2026-10-22 加，GitHub issue #2）：`usage` 是**累加**、这两个是**此刻水位**——
   * 宿主此前只能拿「最后一次 usage」自己猜，而本仓反复强调这两者不能混（`run-output.ts:22-29`）。
   * **有才带**：`contextTokens` 要靠真请求的实测锚点（一次都没发成 ⇒ 不写，而不是写 0）。
   */
  context_tokens?: number
  context_window?: number
  /**
   * 本次 run **生效的时长上限**（ms；issue #47）：`budget-time` 是**回合边界**判据，实际停止必然晚于它，
   * 宿主拿 `duration_ms - budget_ms` 就能算出「超了多少」，不必自己记账；**没设 ⇒ 整块不出现**。
   */
  budget_ms?: number
  /**
   * 收尾时**仍在跑**的后台任务数（issue #48）：后台任务是进程内运行态（进程死即灭），
   * 收尾会终止它们 —— 这个数说的是**终止前**还剩几个，让宿主知道这次停止留没留尾巴。**有才带。**
   */
  background_tasks_pending?: number
}

export function buildResultPayload(input: ResultPayloadInput): ResultPayload {
  return {
    type: 'result',
    subtype: input.stopReason ?? 'success',
    is_error: exitCodeForStopReason(input.stopReason) !== 0,
    session_id: input.sessionId,
    log_file: input.logFile,
    result: input.reply,
    duration_ms: input.durationMs,
    // `turns` / `usage` **有才带**（对齐 runner 的既有口径：不编造）
    ...(input.turns !== undefined ? { turns: input.turns } : {}),
    ...(input.usage !== undefined ? { usage: input.usage } : {}),
    ...(input.stopReason !== undefined ? { stop_reason: input.stopReason } : {}),
    ...(input.contextTokens !== undefined ? { context_tokens: input.contextTokens } : {}),
    ...(input.contextWindow !== undefined ? { context_window: input.contextWindow } : {}),
    ...(input.budgetMs !== undefined ? { budget_ms: input.budgetMs } : {}),
    ...(input.elapsedMs !== undefined ? { elapsed_ms: input.elapsedMs } : {}),
    ...(input.budgetOverrunMs !== undefined ? { budget_overrun_ms: input.budgetOverrunMs } : {}),
    ...(input.runElapsedMs !== undefined ? { run_elapsed_ms: input.runElapsedMs } : {}),
    ...(input.backgroundTasksPending !== undefined && input.backgroundTasksPending > 0
      ? { background_tasks_pending: input.backgroundTasksPending }
      : {}),
  }
}

/**
 * 结构化**错误**载荷（2026-10-22 加，GitHub issue #3）：`{"type":"error","code":…,"retryable":…}`。
 *
 * 为什么需要它：`classifyCliError` 早就把错误分成了 8 类（`errors.ts`），但顶层 catch 只把它印成
 * **一行人话**（`daluo: …` + `提示：…`）⇒ 把 daluo 当子进程管的宿主只能对 stderr 做正则
 * （真实踩过：`"responseTime":0.401` 被当成 401）。这里把**已经算出来的分类**外化成一行 NDJSON。
 *
 * **与 `result` 同一条 stdout 契约**：`type` 字段区分两者，宿主按 `type` 分支即可；错误行**代替**
 * `result` 出现（run 没跑到底 ⇒ 没有 reply/subtype 可给），不是"跑完之后再加一句"。
 *
 * `retryable` 是**宿主视角**（换个时刻拿同样输入再跑一次有没有机会成功），**不是** core
 * `classifyLlmError` 那个进程内字段（那个答的是"立刻重发有没有用"，超时在那里是 `false`）——
 * 语义分界与取值表见 `errors.ts` 的 `HOST_RETRYABLE`。
 */
export interface ErrorPayload {
  type: 'error'
  /** 稳定闭集（`CliErrorKind`）：config / corrupt / network / timeout / interrupted / usage / rate-limit / auth / unknown。 */
  code: string
  /** 宿主**再跑一次**的收益（见上）。 */
  retryable: boolean
  /** 人读详情（与 stderr 上那句 `daluo: …` 同一份文本）。 */
  detail: string
}

export function buildErrorPayload(input: { code: string; retryable: boolean; detail: string }): ErrorPayload {
  return { type: 'error', code: input.code, retryable: input.retryable, detail: input.detail }
}

/**
 * 一行 NDJSON（末尾恰好一个 `\n`）——用于 `json` 的全部 stdout、以及 `stream-json` 末尾那一行
 * **`result` 对象**。`JSON.stringify` 把值里的换行转义掉 ⇒ **行内不可能出现裸换行**，一条值就是一行。
 *
 * ⚠️ `stream-json` 的**事件行不走这里**：那些行必须与会话日志**逐字**相同，故用存储层自己的
 * 序列化器（`serializeEvent`，见 `run.ts` 的 `onEvent`）。这里只编码 `result`——它**不是**日志事件。
 */
export function ndjsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`
}
