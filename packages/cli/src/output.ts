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
  }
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
