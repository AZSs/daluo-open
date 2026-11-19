/**
 * 非流式**响应体**超时（issue #52，`spec/llm-transport.md` 演进节）。
 *
 * 为什么需要：超时只盖到「拿到 Response」不够 —— `fetchOnce` 在 `doFetch` 返回后清掉定时器，而
 * `completeOnce` 的 `await response.json()` 在那之后。provider 发完响应头再挂住 body 时 fetch 不返回、
 * 定时器已失效 ⇒ 本次 run **永久挂起**。这里给 body 消费加同一条超时：到点先 `response.body.cancel()`
 * 释放连接，再抛 `LlmTimeoutError`（与非流式首字节超时同档、不可重试：重试一个已卡住的 provider
 * 只会把挂起拖成 N 倍）。流式路径不用它（有 idle watchdog）。
 *
 * 从 `client.ts` 拆出：那边顶着 800 行红线（新增这段就 811）。
 */
import { LlmTimeoutError } from './error-classify.ts'

export async function 读响应体<T>(response: Response, timeoutMs: number): Promise<T> {
  let 定时: ReturnType<typeof setTimeout> | undefined
  try {
    const 超时 = new Promise<never>((_, reject) => {
      定时 = setTimeout(() => {
        void response.body?.cancel().catch(() => undefined)
        reject(new LlmTimeoutError(`LLM response body timeout after ${timeoutMs}ms`))
      }, timeoutMs)
      定时.unref?.()
    })
    return await Promise.race([response.json() as Promise<T>, 超时])
  } finally {
    if (定时 !== undefined) clearTimeout(定时)
  }
}
