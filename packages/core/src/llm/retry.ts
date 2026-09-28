/**
 * LLM transport 的**退避与重试循环**（spec/llm-transport.md 演进）——对齐 claudecode `withRetry.ts` 语义裁剪：
 * 指数退避（cap 32s）+ jitter 0–25% + 调用方传入的 `Retry-After` 毫秒 + abort-aware sleep。
 * 纯逻辑层（无 fetch/网络依赖），可注入 rand/sleep 单测；`client.ts` 的 `fetchWithRetry` 消费。
 *
 * **错误分类不在这里**（2026-09-28 迁出，spec/llm-errors.md）：哪些错可重试、哪些该换模型、
 * 哪些该先压缩，全在 `llm/error-classify.ts` 的一张表里。本文件只管「给定可重试判定与延迟，怎么退避与循环」
 * ——两个职责分开是为了**同一条语义只有一张表**（此前 client / CLI 各自再认一遍，实测已出过事故）。
 */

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
