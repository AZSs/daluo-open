/**
 * LLM 错误分类（spec/llm-errors.md）——**一张表**产出「结论」，取代「状态码布尔 + 各消费方各认一遍」。
 *
 * 类别是**闭集且只收有消费方的**（见 spec 决策 2 的表）：
 *   - `context-overflow` → 交上层压缩恢复（`agent/request-step.ts`）
 *   - `rate-limit` / `server-overloaded` → 可重试 + 同 provider 换模型重发（`llm/client.ts`）
 *   - `timeout` / `network` / `auth` / `aborted` → CLI 错误面（`cli/src/errors.ts`）的 kind 与 hint
 * 上游有而本仓**没有消费方**的类别（`QuotaExceeded` / `CyberPolicy` / `MisalignmentPolicyViolation`）
 * 不发明——照抄就是装饰，见 spec 的 Out of Scope（含重启条件）。
 *
 * 参考：opencode `packages/llm/src/provider-error.ts:4-27`（19 条溢出正则 + `400/413 空 body` 特例）、
 * codex `codex-rs/codex-api/src/error.rs:9-45`（类型化枚举：类别名互相独立，不看状态也能表达「这是什么失败」）、
 * 天枢 `api/error-classifier.ts:12-34`（分类 → 策略字段）。
 */
import { isAbortError } from './abort.ts'

/** retryable 状态码（对齐上游 shouldRetry：408/409/429/529 + >=500；4xx 其余硬错不重试）。 */
const RETRYABLE_STATUS = new Set([408, 409, 429, 529])

/** 流式 529 常被丢 status、只在 body 带 overloaded_error（上游 is529Error）。 */
const OVERLOADED_BODY = /overloaded_error/i

/**
 * **上游把错误放在 200 的流里**（spec/llm-transport.md 演进节）。
 *
 * 为什么单开一类：这类失败**不是 HTTP 错误**（状态码是 200），`LlmHttpError` 的 status 无从填；
 * 也不能算「可重试的网络错」——它多半是「这个模型不支持 / 参数不对」这种**重试无用**的事。
 * 真实事故（2026-09-19）：本地 codemaker 对不支持的模型回 `200` + `data: {"error":{…}}`，
 * 而流式解析只看 `choices[].delta` ⇒ 累出空文本 ⇒ 会话里落一条**空 assistant 消息**、
 * 页面白屏无提示（用户问「回复呢」）。所以它必须 **fail loud 且不重试**。
 */
export class LlmStreamError extends Error {
  readonly code: string | undefined

  constructor(message: string, code?: string) {
    super(message)
    this.name = 'LlmStreamError'
    this.code = code
  }
}

/**
 * 模型输出的**工具调用参数不是合法 JSON**（GitHub issue #5）。
 *
 * 为什么单独一类而不是普通 `Error`：普通 `Error` 会被 `classifyLlmError` 兜底成 `network`
 * （可重试），再被 CLI 归成 `unknown`（`retryable: false`）——**两条路都不对**。真实事故
 * （2026-10-22 宿主侧，0.1.2 真机）：一条跑了十几分钟的长链，模型给 `ask_answer` 吐了 600+ 字的
 * 中文长参数、JSON 被截断，run 直接以 `code:unknown / retryable:false` 结束，宿主只能
 * `detail.includes('arguments 非 JSON')` 猜——那正是 issue #3 想消灭的文本匹配。
 */
export class LlmToolArgsError extends Error {
  /** 出问题的工具名（可读提示要用；**不带参数原文**——它可能几百字，别让它进日志/终端）。 */
  readonly toolName: string | undefined
  /**
   * 上游给的 `finish_reason`（GitHub issue #9）。**`length` 是分水岭**：它说明这次输出是被
   * `max_tokens` 截断的 —— 同样的配置重采样还会再截断，而 `stop`/`tool_calls` 下的坏 JSON
   * 才是「采样手抖、重采样大概率就好」。不带它就只能把两种混成同一档。
   */
  readonly finishReason: string | undefined

  constructor(message: string, toolName?: string, finishReason?: string) {
    super(message)
    this.name = 'LlmToolArgsError'
    this.toolName = toolName
    this.finishReason = finishReason
  }
}

/**
 * 开了 `response_format` 但这次请求的 prompt 里没有 `json` 字样（2026-10-22，`spec/llm-transport.md`
 * 演进「response_format 开关」）。
 *
 * 为什么必须有自己的类：①上游（DeepSeek 系）对此**直接 400**，而那是个配置搭配问题、重试一万次也一样；
 * ②普通 `Error` 会被兜底成 `network`（可重试）⇒ 白白多重试几轮（实测 1.7s 全是重试），
 * CLI 那边还会给出「检查网络」的误导 hint。
 */
export class LlmResponseFormatError extends Error {
  constructor() {
    super(
      '开了结构化输出（response_format），但这次请求的 prompt 里没有出现 "json" 字样'
        + '——上游会直接 400。请在 prompt 里说明希望的 JSON 形状，或把 '
        + 'DALUO_LLM_RESPONSE_FORMAT / 设置 llm.responseFormat 设回 off。',
    )
    this.name = 'LlmResponseFormatError'
  }
}

/** 非 2xx 的 HTTP 错误（携带 status + Retry-After）。分类用 instance + status，不依赖 message 文本。 */
export class LlmHttpError extends Error {
  readonly status: number
  readonly retryAfterMs: number | undefined

  constructor(status: number, retryAfterMs: number | undefined, message?: string) {
    super(message ?? `LLM request failed: HTTP ${status}`)
    this.name = 'LlmHttpError'
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

/** 整体/流式 idle 超时（主动 abort）——明确不可重试（fail fast，防卡循环）。 */
export class LlmTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LlmTimeoutError'
  }
}

/**
 * 19 条上下文溢出措辞（逐条抄 `opencode/packages/llm/src/provider-error.ts:5-23`，措辞原样）。
 *
 * 为什么需要一张表而不是一条泛式：各家 provider 的措辞互不重叠（锚定「上下文/长度/窗口」词根的泛式
 * 会漏掉 `reduce the length of the messages`、`model_context_window_exceeded`、
 * `request entity too large` 这类**一个词根都不含**的写法）。漏判的代价不是「少认一个错」——
 * 它会让这条错误**落到上抛分支**，run 直接崩，而不是走既有的「压缩后重试」自愈路径。
 */
const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /prompt is too long/i,
  /input is too long for requested model/i,
  /exceeds the context window/i,
  /input token count.*exceeds the maximum/i,
  /maximum prompt length is \d+/i,
  /reduce the length of the messages/i,
  /maximum context length is \d+ tokens/i,
  /exceeds the limit of \d+/i,
  /exceeds the available context size/i,
  /greater than the context length/i,
  /context window exceeds limit/i,
  /exceeded model token limit/i,
  /context[_ ]length[_ ]exceeded/i,
  /request entity too large/i,
  /context length is only \d+ tokens/i,
  /input length.*exceeds.*context length/i,
  /prompt too long; exceeded (?:max )?context length/i,
  /too large for model with \d+ maximum context length/i,
  /model_context_window_exceeded/i,
]

/**
 * 溢出只可能挂在 400/413 上（**保守门**，与既有口径一致）：429/503/5xx 上的同文**不得**判溢出，
 * 否则会把限流/负载错吞成「该压缩」，重试与换模型两条路径同时失效。
 */
const OVERFLOW_STATUS = new Set([400, 413])

/**
 * 「空 body」也是溢出（本仓载荷形态）：`client.ts` 的非 2xx 分支构造
 * `LLM request failed: HTTP <status> <body 前 200 字>`，空 body ⇒ `<status>` 之后只剩空白。
 *
 * 为什么必要：网关/前置代理对超长请求体常常连 JSON 都不给就回 400/413——这一形态**没有可匹配的措辞**。
 * （opencode 对应的是它自己的 `400 (no body)` 标记串；本仓不产生那个串，故按本仓形态落判据。）
 */
const EMPTY_BODY_RE = /HTTP\s+(?:400|413)\s*$/i

export type LlmErrorCategory =
  | 'context-overflow'
  | 'rate-limit'
  | 'server-overloaded'
  | 'server-error'
  | 'network'
  | 'timeout'
  | 'auth'
  | 'stream-error'
  | 'aborted'
  /**
   * **模型输出不可用**（2026-10-22，GitHub issue #5）：上游把 `tool_calls[].arguments` 吐成非法 JSON
   * （长参数被截断时常见）。它不是「未知错误」，也不是传输层问题——**重新采样一次大概率就好**。
   * 消费方两处：`client.ts` 的重试循环（本类在解析后才产生，故实际由 `request-step` 的同轮重采样消费）、
   * 以及 CLI 错误面的 `model-output` 档（`HOST_RETRYABLE = true`）。
   */
  | 'model-output'
  /**
   * **输出被 max_tokens 截断**（GitHub issue #9，`finish_reason=length` 的那些坏 tool 参数）。
   *
   * 与 `model-output` 的分界就是处置：`model-output` 是「采样手抖 ⇒ 重采样大概率就好」，
   * `truncated` 是「这轮的输出上限不够 ⇒ 重采样还会在同一个位置断掉」，重试纯属空转。
   * 消费方是 CLI 错误面的 `truncated` 档（`HOST_RETRYABLE = false`，hint 指向 maxTokens）。
   */
  | 'truncated'
  | 'fatal'

/** 一张表的输出：类别 + 三个消费方各自要的位（重试 / 等待 / 换模型）。 */
export interface LlmErrorVerdict {
  category: LlmErrorCategory
  /** 重试循环消费（`client.ts` 的 `fetchWithRetry`）。 */
  retryable: boolean
  /** 服务端给的等待（`Retry-After`）——有则优先于指数退避。 */
  retryAfterMs?: number
  /** 触发「同 provider 换模型重发」（`client.ts` 的 `fallbackModels`）。 */
  capacity: boolean
}

/** 按状态码分类（`isRetryableStatus` 与 `classifyLlmError` 共用同一张表 —— 不许有第二份判定）。 */
function categoryForStatus(status: number, bodyText: string): LlmErrorVerdict {
  if (status === 429) return { category: 'rate-limit', retryable: true, capacity: true }
  if (status === 529) return { category: 'server-overloaded', retryable: true, capacity: true }
  if (status === 503) return { category: 'server-overloaded', retryable: true, capacity: false }
  if (status === 0 && OVERLOADED_BODY.test(bodyText)) {
    return { category: 'server-overloaded', retryable: true, capacity: false }
  }
  if (status === 401 || status === 403) return { category: 'auth', retryable: false, capacity: false }
  if (status >= 500 || RETRYABLE_STATUS.has(status)) {
    return { category: 'server-error', retryable: true, capacity: false }
  }
  return { category: 'fatal', retryable: false, capacity: false }
}

/**
 * context-length 溢出分类（spec/scheduler.md 决策 3 的 overflow 真实触发源；
 * 多形态识别见 spec/llm-errors.md 决策 3）。
 *
 * 判据：`status ∈ {400,413}` 且（命中 19 条措辞之一 **或** body 为空）。非 `LlmHttpError` 一律 false
 * （判定要读 status，普通 `Error` 没有）。**误报防护**：401/429/503 上的同文、400 上的非溢出文案
 * （参数错 / auth 错）都不得命中——宁可漏判也不误把可重试错吞成「该压缩」。
 */
export function isContextOverflowError(err: unknown): boolean {
  if (!(err instanceof LlmHttpError)) return false
  if (!OVERFLOW_STATUS.has(err.status)) return false
  return CONTEXT_OVERFLOW_PATTERNS.some((p) => p.test(err.message)) || EMPTY_BODY_RE.test(err.message)
}

/**
 * 分类的唯一入口（spec/llm-errors.md 决策 1）。顺序即优先级：
 * 先认「本层自己构造的类」（超时/流内错误帧/abort），再认 HTTP 形态，最后把其余当传输层网络错。
 */
export function classifyLlmError(err: unknown): LlmErrorVerdict {
  // 超时主动 abort：不重试（fail fast，防卡循环）
  if (err instanceof LlmTimeoutError) return { category: 'timeout', retryable: false, capacity: false }
  // 200 里的错误帧：重试无用（模型不支持 / 参数不对），别空转
  if (err instanceof LlmStreamError) return { category: 'stream-error', retryable: false, capacity: false }
  // 模型吐了非法工具参数：**可重试**（重新采样同一 step 大概率就好）——但也别进 capacity 换模型链
  // （那不是「这台模型装不下」，换模型解决不了采样抖动）
  if (err instanceof LlmToolArgsError) {
    // `finish_reason=length`：输出被 max_tokens 截断 ⇒ 重采样无用（issue #9）。
    // 不算 capacity：capacity 走的是「同 provider 换模型重发」，而这里要改的是**输出上限**，
    // 换模型可能同样截断（也各有各的上限）——把处置权交给宿主（CLI 的 hint 指 maxTokens）。
    if (err.finishReason === 'length') return { category: 'truncated', retryable: false, capacity: false }
    return { category: 'model-output', retryable: true, capacity: false }
  }
  // 结构化开关与 prompt 搭配错：**配置问题，重试无用**（`fatal`，不是 network）
  if (err instanceof LlmResponseFormatError) return { category: 'fatal', retryable: false, capacity: false }
  // 用户/外部打断（含子代理 stop）：不重试
  if (isAbortError(err)) return { category: 'aborted', retryable: false, capacity: false }
  if (err instanceof LlmHttpError) {
    if (isContextOverflowError(err)) {
      return { category: 'context-overflow', retryable: false, capacity: false }
    }
    const base = categoryForStatus(err.status, err.message)
    return err.retryAfterMs === undefined ? base : { ...base, retryAfterMs: err.retryAfterMs }
  }
  // 其余网络错误（连接重置 / ECONNRESET / TypeError: fetch failed）→ 视为可重试（对齐上游 APIConnectionError）。
  // 不按 message 细化成 timeout/overloaded：那是「猜文案」，本片的立论恰恰是**不猜**。
  return { category: 'network', retryable: true, capacity: false }
}

/** 该状态码是否可重试（按状态查表的投影；保留签名让既有判据逐条继续有效）。 */
export function isRetryableStatus(status: number, bodyText = ''): boolean {
  return categoryForStatus(status, bodyText).retryable
}

/** 错误是否可重试（分类表的投影）。 */
export function isRetryableError(err: unknown): boolean {
  return classifyLlmError(err).retryable
}

/**
 * 是不是**本模块认得**的 LLM 错误（`LlmHttpError` / `LlmTimeoutError` / `LlmStreamError` / `LlmToolArgsError` / AbortError）。
 *
 * 为什么需要它：`classifyLlmError` 的兜底分支把「其余」当**传输层网络错**（可重试）——这条启发式只在
 * 传输层内成立（那里能到这里的确实只有 fetch 的 `TypeError: fetch failed` 之类）。但传输层之外的调用方
 * （`cli/src/errors.ts` 的顶层 catch）会收到**任意**错误（fs 错、zod 错、业务错），若直接信 category
 * 就会把「未知错」误判成网络错、提示「检查网络」。所以外部调用方先问这个门，再信类别。
 */
export function isLlmError(err: unknown): boolean {
  return err instanceof LlmHttpError
    || err instanceof LlmTimeoutError
    || err instanceof LlmStreamError
    // 模型输出坏（issue #5）：**也是「本模块认得的错」**——它产生于解析响应之后，但语义上属于
    // 「LLM 这一层给的坏东西」，与传输层无关。不认它 ⇒ 外部调用方会去信 `network` 兜底，给出
    // 「检查网络」的误导 hint。
    || err instanceof LlmToolArgsError
    // 结构化开关的搭配错：同属「LLM 这一层」的失败，认它才不会被
    // `network` 兜底骗成「检查网络」。
    || err instanceof LlmResponseFormatError
    || isAbortError(err)
}

/** capacity 错（429 限流 / 529 负载）——模型 fallback 切换触发条件（对齐上游 529 fallback）。 */
export function isCapacityError(err: unknown): boolean {
  return classifyLlmError(err).capacity
}

/**
 * **HTTP 200 但 body 里是业务错误**时的诊断尾巴（企业网关的常见形态：`{code, msg, result}`）。
 *
 * 为什么要有（2026-11-12 实测）：缺失 `choices[0].message` 时只报「missing choices」，
 * 而那家网关把「`feature-phase-name` 写错」放在 200 的 `msg` 里 —— 整段被丢掉，接入方
 * 只能靠 curl 重放才看得到「featurePhaseName 未找到对应配置: probe」。诊断面必须带上游原话。
 * 只取诊断字段、限长 300（body 可能很大，也可能 echo 回提示词）；取不到就返回空串
 * （消息与改动前逐字一致，不给「无信息也要加括号」的噪声）。
 */
export function describeUnexpectedBody(raw: unknown): string {
  if (raw === null || typeof raw !== 'object') return ''
  const rec = raw as Record<string, unknown>
  const nested = rec.error as Record<string, unknown> | undefined
  const 候选 = [rec.msg, rec.message, nested?.message, rec.code]
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
  if (候选.length === 0) return ''
  return `（上游原话：${候选.join(' / ').replace(/\s+/g, ' ').slice(0, 300)}）`
}
