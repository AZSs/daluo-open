import { describe, expect, it, vi } from 'vitest'

import {
  applyJitter, backoffBaseMs, backoffMs, isRetryableStatus, isContextOverflowError,
  LlmHttpError, LlmTimeoutError, sleep, withRetry,
} from '../../src/llm/retry.ts'
import { LlmClient } from '../../src/llm/client.ts'
import type { LlmConfig } from '../../src/llm/env.ts'

/** transport（spec/llm-transport.md 演进）：retryable 分类 + 退避/jitter + Retry-After + abort-aware + 客户端集成。 */

const config: LlmConfig = { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }

function successBody(content = 'ok'): unknown {
  return { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] }
}

function fetchStatus(status: number, headers: Record<string, string> = {}): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify({ error: 'x' }), { status, headers: { 'Content-Type': 'application/json', ...headers } })) as unknown as typeof fetch
}

describe('retryable 分类与退避（纯函数）', () => {
  it('isRetryableStatus：408/409/429/529/>=500 retryable；其余 4xx 硬错否', () => {
    for (const s of [408, 409, 429, 500, 503, 529]) expect(isRetryableStatus(s)).toBe(true)
    for (const s of [400, 401, 403, 404, 422]) expect(isRetryableStatus(s)).toBe(false)
  })

  it('backoffBaseMs 指数且 cap 32s；jitter 0–25%', () => {
    expect(backoffBaseMs(1)).toBe(500)
    expect(backoffBaseMs(2)).toBe(1000)
    expect(backoffBaseMs(3)).toBe(2000)
    expect(backoffBaseMs(20)).toBe(32_000) // cap
    const b = backoffMs(1, () => 0.5)
    expect(b).toBeGreaterThanOrEqual(500)
    expect(b).toBeLessThanOrEqual(500 + 500 * 0.25)
    expect(applyJitter(100, () => 1)).toBe(125)
  })

  it('LlmTimeoutError / AbortError 不可重试（isRetryableError 经 withRetry 表现为立即抛）', async () => {
    const t = vi.fn(async () => {
      throw new LlmTimeoutError('t')
    })
    await expect(withRetry({ attempt: t, maxRetries: 3, isRetryable: (e) => !(e instanceof LlmTimeoutError) })).rejects.toThrow(LlmTimeoutError)
    expect(t).toHaveBeenCalledTimes(1)
  })
})

describe('withRetry（纯循环）', () => {
  it('可重试错后成功：尝试次数 = 失败 + 1；sleep abort-aware', async () => {
    let calls = 0
    const attempt = vi.fn(async () => {
      calls += 1
      if (calls < 3) throw new LlmHttpError(503, undefined)
      return 'ok'
    })
    const result = await withRetry({
      attempt,
      maxRetries: 3,
      isRetryable: (e) => e instanceof LlmHttpError,
      baseDelayMs: 2,
      rand: () => 0,
    })
    expect(result).toBe('ok')
    expect(attempt).toHaveBeenCalledTimes(3)
  })

  it('超过 maxRetries 仍失败 → 抛最后错误（不无限重试）', async () => {
    const attempt = vi.fn(async () => {
      throw new LlmHttpError(503, undefined)
    })
    await expect(withRetry({ attempt, maxRetries: 2, isRetryable: (e) => e instanceof LlmHttpError, baseDelayMs: 2, rand: () => 0 }))
      .rejects.toThrow(LlmHttpError)
    expect(attempt).toHaveBeenCalledTimes(3) // 1 试 + 2 重试
  })

  it('Retry-After 优先于退避', async () => {
    let calls = 0
    const attempt = vi.fn(async () => {
      calls += 1
      if (calls === 1) throw new LlmHttpError(429, 5) // 5ms
      return 'ok'
    })
    const t0 = Date.now()
    await withRetry({
      attempt,
      maxRetries: 1,
      isRetryable: (e) => e instanceof LlmHttpError,
      retryAfterMs: (e) => (e instanceof LlmHttpError ? e.retryAfterMs : undefined),
      rand: () => 0, // 若无 Retry-After 会用退避 base 500（会被测出慢）；5ms 走 Retry-After 则快
    })
    expect(attempt).toHaveBeenCalledTimes(2)
    expect(Date.now() - t0).toBeLessThan(100)
  })

  it('外部 signal 中止 → sleep 中断抛 AbortError', async () => {
    const controller = new AbortController()
    const attempt = vi.fn(async () => {
      throw new LlmHttpError(503, undefined)
    })
    const run = withRetry({ attempt, maxRetries: 5, isRetryable: () => true, signal: controller.signal, baseDelayMs: 100_000, rand: () => 0 })
    setTimeout(() => controller.abort(), 5)
    await expect(run).rejects.toThrow(/Aborted/)
  })
})

describe('LlmClient 重试集成', () => {
  it('429 → 200：内部重试成功（baseDelay 缩倍保快）', async () => {
    let calls = 0
    const fetchMock = vi.fn(async () => {
      calls += 1
      return calls === 1 ? new Response(JSON.stringify({ error: 'rate' }), { status: 429 }) : new Response(JSON.stringify(successBody()), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock, 120_000, { maxRetries: 2, baseDelayMs: 3 })
    const r = await client.complete([{ role: 'user', content: 'x' }])
    expect(r.content).toBe('ok')
    expect(calls).toBe(2)
  })

  it('5xx 重试耗尽 → 抛 LlmHttpError（携带 status）', async () => {
    const fetchMock = fetchStatus(503)
    const client = new LlmClient(config, fetchMock, 120_000, { maxRetries: 1, baseDelayMs: 3 })
    await expect(client.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(/503/)
    expect((fetchMock as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2)
  })

  it('401 硬错不重试（单发即时抛）', async () => {
    const fetchMock = fetchStatus(401)
    const client = new LlmClient(config, fetchMock, 120_000, { maxRetries: 3, baseDelayMs: 3 })
    await expect(client.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(/401/)
    expect((fetchMock as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1)
  })

  it('Retry-After 头直取（429 + retry-after 秒 → 不再走退避）', async () => {
    let calls = 0
    const fetchMock = vi.fn(async () => {
      calls += 1
      return calls === 1
        ? new Response(JSON.stringify({ error: 'r' }), { status: 429, headers: { 'retry-after': '0' } })
        : new Response(JSON.stringify(successBody()), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock, 120_000, { maxRetries: 1, baseDelayMs: 10_000 }) // 若无 Retry-After 会退避 10s+
    const r = await client.complete([{ role: 'user', content: 'x' }])
    expect(r.content).toBe('ok')
    expect(calls).toBe(2)
  })
})

describe('模型 fallback（capacity 529/429 逐模型重发）', () => {
  it('主模型 529 耗尽 → 切 fallbackModels 下一模型成功（换 model 重发）', async () => {
    const calls: string[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const model = (JSON.parse(init.body as string) as { model: string }).model
      calls.push(model)
      // 主模型 m 返回 529；fallback m2 返回 200
      const ok = model !== 'm'
      return ok
        ? new Response(JSON.stringify(successBody('from-m2')), { status: 200, headers: { 'Content-Type': 'application/json' } })
        : new Response(JSON.stringify({ error: 'overload' }), { status: 529 })
    }) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock, 120_000, { maxRetries: 1, baseDelayMs: 3, fallbackModels: ['m2'] })
    const r = await client.complete([{ role: 'user', content: 'x' }])
    expect(r.content).toBe('from-m2')
    expect(calls[0]).toBe('m')
    expect(calls[calls.length - 1]).toBe('m2')
  })

  it('4xx 硬错（非 capacity）不触发 fallback', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'auth' }), { status: 401 })) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock, 120_000, { maxRetries: 0, fallbackModels: ['m2'] })
    await expect(client.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(/401/)
    expect((fetchMock as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1) // 没换模型
  })
})

describe('流式 idle watchdog', () => {
  it('无 chunk 超过 streamIdleTimeoutMs → LlmTimeoutError（cancel 流，不可重试）', async () => {
    // 自制只读 body：read 永不 resolve，验证 idle watchdog 触发并 cancel 底层 reader。
    // **必须是真 `Response`**（2026-09-19）：改前这里是手搓对象 `{ok,status,body}`——**没有 `headers`**。
    // 而 `completeStream` 现在要先看 `content-type` 判「上游有没有忽略 stream」，读 headers 当场崩。
    // 教训（本仓同族）：**桩要模仿它替代的那个 API**，不能只补今天恰好用到的那几个字段。
    const cancel = vi.fn(async () => undefined)
    // `pull` 永不 resolve ⇒ `read()` 一直悬着（**不能用空 `start`**：那种流会立刻关闭，
    // 于是走的是「流读完但没帧」那条兜底，而不是 idle watchdog——第一版就这么写错的）
    const body = new ReadableStream<Uint8Array>({
      pull: () => new Promise<never>(() => {}),
      cancel,
    })
    const fakeResponse = new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    const fetchMock = vi.fn(async () => fakeResponse) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock, 120_000, { maxRetries: 0, streamIdleTimeoutMs: 30 })
    await expect(client.completeStream([{ role: 'user', content: 'x' }])).rejects.toThrow(/idle/)
    expect(cancel).toHaveBeenCalled()
  }, 5000)
})

describe('流式 usage 累计', () => {
  it('末 chunk 带 usage → 聚合进结果', async () => {
    const chunks = [
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'hi' } }] }) + '\n\n',
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 } }) + '\n\n',
      'data: [DONE]\n\n',
    ]
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(new TextEncoder().encode(c))
        controller.close()
      },
    })
    const fetchMock = vi.fn(async () => new Response(body, { status: 200 })) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)
    const r = await client.completeStream([{ role: 'user', content: 'x' }])
    expect(r.content).toBe('hi')
    expect(r.usage).toEqual({ promptTokens: 7, completionTokens: 2 })
  })
})

describe('isContextOverflowError', () => {
  it('400 + maximum context length → true（deepseek/OpenAI 形态）', () => {
    const err = new LlmHttpError(400, undefined, 'LLM request failed: HTTP 400 {"error":{"message":"This model\'s maximum context length is 65536 tokens. However your messages resulted in 68000 tokens"}}')
    expect(isContextOverflowError(err)).toBe(true)
  })

  it('400 + prompt is too long → true（Anthropic 形态）', () => {
    const err = new LlmHttpError(400, undefined, 'LLM request failed: HTTP 400 prompt is too long: 90000 tokens > 80000 maximum')
    expect(isContextOverflowError(err)).toBe(true)
  })

  it('非 400 status（401/429/503）+ 同文 → false（不吞 retryable/capacity/auth）', () => {
    const msg = 'HTTP 500 maximum context length exceeded'
    expect(isContextOverflowError(new LlmHttpError(401, undefined, msg))).toBe(false)
    expect(isContextOverflowError(new LlmHttpError(429, undefined, msg))).toBe(false)
    expect(isContextOverflowError(new LlmHttpError(503, undefined, msg))).toBe(false)
  })

  it('400 + 非溢出文案（invalid api key）→ false（content-filter/auth 不误伤）', () => {
    expect(isContextOverflowError(new LlmHttpError(400, undefined, 'LLM request failed: HTTP 400 invalid api key'))).toBe(false)
  })

  it('非 LlmHttpError（普通 Error 带同文）→ false', () => {
    expect(isContextOverflowError(new Error('maximum context length'))).toBe(false)
  })
})
