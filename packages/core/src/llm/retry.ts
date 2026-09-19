/**
 * LLM transport 重试/退避（spec/llm-transport.md 演进）——对齐 claudecode `withRetry.ts` 语义裁剪：
 * retryable 错误码分类 + 指数退避（cap 32s）+ jitter 0–25% + `Retry-After` + abort-aware sleep。
 * 纯逻辑层（无 fetch/网络依赖），可注入 rand/sleep 单测；client.ts 的 request 经 withRetry 消费。
 */
import { isAbortError } from './abort.ts'
/** retryable 状态码（对齐上游 shouldRetry：408/409/429/529 + >=500；4xx 其余硬错不重试）。 */
const RETRYABLE_STATUS = new Set([408, 409, 429, 529])

/** 流式 529 常被丢 status、只在 body 带 overloaded_error（上游 is529Error）。 */
const OVERLOADED_BODY = /overloaded_error/i

export function isRetryableStatus(status: number, bodyText = ''): boolean {
  if (status >= 500) return true
  if (RETRYABLE_STATUS.has(status)) return true
  if (status === 0 && OVERLOADED_BODY.test(bodyText)) return true
  return false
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

export function isRetryableError(err: unknown): boolean {
  if (err instanceof LlmTimeoutError) return false // 超时主动 abort，不重试
  if (err instanceof LlmStreamError) return false // 流内错误帧：重试无用（模型不支持/参数不对），别空转
  if (isAbortError(err)) return false // 用户/外部 abort，不重试
  if (err instanceof LlmHttpError) return isRetryableStatus(err.status)
  // 其余网络错误（连接重置/ECONNRESET/TypeError）→ 视为可重试（对齐上游 APIConnectionError）
  return true
}

/**
 * context-length 溢出分类（spec/scheduler.md 决策 3：overflow 真实触发源）。
 * LLM 超长会话返回 context-length 类 400 硬错（deepseek/OpenAI "maximum context length"、
 * Anthropic 风格 "prompt is too long"）——isRetryableStatus 对 400 判不可重试，故此前直接抛、run 崩。
 * 判据保守：status===400 为主门（429/503/529/5xx 天然不命中，不吞 retryable/capacity），
 * 只 match 带 context-length/window/limit/size 或 prompt/messages/input too long 的文案
 * （不 match 裸 maximum/too many——content-filter 400 不误伤）。
 */
const CONTEXT_OVERFLOW_RE =
  /context\s*(length|window|limit|size)|(?:prompt|messages?|input)\s+(?:is\s+)?too\s+(?:long|large)|maximum\s+context/i

export function isContextOverflowError(err: unknown): boolean {
  return err instanceof LlmHttpError && err.status === 400 && CONTEXT_OVERFLOW_RE.test(err.message)
}

/** 指数退避 base：500ms×2^(attempt-1) cap 32s（attempt 从 1 计，对齐上游）。base 可注入（测试缩倍）。 */
export function backoffBaseMs(attempt: number, baseDelayMs = 500): number {
  return Math.min(baseDelayMs * 2 ** (attempt - 1), 32_000)
}

/** jitter：base + 均匀 0–25% × base（rand 注入可测；默认 Math.random）。 */
export function applyJitter(base: number, rand: () => number): number {
  return base + base * 0.25 * rand()
}

/** 完整退避 = base + jitter。 */
export function backoffMs(attempt: number, rand: () => number = Math.random, baseDelayMs = 500): number {
  return applyJitter(backoffBaseMs(attempt, baseDelayMs), rand)
}

/** abort-aware sleep：signal 中止 → 抛 AbortError；否则到点 resolve。 */
export async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
  })
}

export interface WithRetryOptions<T> {
  /** 单次尝试（attemptNo 从 1 计）；非重试/重试耗尽时上抛的错误由 isRetryable 决定。 */
  attempt: (attemptNo: number) => Promise<T>
  /** 最多重试次数（0 = 只试 1 次）。 */
  maxRetries: number
  /** 该错误是否可重试。 */
  isRetryable: (err: unknown) => boolean
  /** 从错误取 Retry-After（毫秒）；缺省用指数退避。 */
  retryAfterMs?: (err: unknown) => number | undefined
  /** 外部中止信号（每轮开头 + sleep 间 abort-aware）。 */
  signal?: AbortSignal
  /** jitter 随机源（测试注入固定值）。 */
  rand?: () => number
  /** base 退避基数（测试缩倍保快）。 */
  baseDelayMs?: number
  /** 每次重试前回调（埋点/日志用）。 */
  onRetry?: (err: unknown, attemptNo: number, delayMs: number) => void
}

/** 通用重试循环：attempt → 可重试且未超次 → 退避（Retry-After 优先）→ 再试。 */
export async function withRetry<T>(opts: WithRetryOptions<T>): Promise<T> {
  let attemptNo = 0
  for (;;) {
    attemptNo += 1
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    try {
      return await opts.attempt(attemptNo)
    } catch (err) {
      if (!opts.isRetryable(err) || attemptNo > opts.maxRetries) throw err
      const ra = opts.retryAfterMs?.(err)
      const delay = ra !== undefined ? ra : backoffMs(attemptNo, opts.rand, opts.baseDelayMs)
      opts.onRetry?.(err, attemptNo, delay)
      await sleep(delay, opts.signal)
    }
  }
}
