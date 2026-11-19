import { describe, expect, it, vi } from 'vitest'

import { LlmClient, parseRetryAfterMs } from '../../src/llm/client.ts'
import { LlmTimeoutError } from '../../src/llm/error-classify.ts'
import type { LlmConfig } from '../../src/llm/env.ts'

/** LlmClient 非流式 chat.completions（spec/llm-transport.md 决策 2：纯网络层，fetch 注入）。 */

const config: LlmConfig = {
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-v4-flash',
}

function mockFetchResponse(body: unknown, status = 200): typeof fetch {
  return vi.fn(async () =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  ) as unknown as typeof fetch
}

describe('Retry-After 三形态（G7-07）与失败可诊断上下文（G7-34）', () => {
  it('★ 解析：`retry-after-ms` 优先；整数秒；HTTP-date；认不出才 undefined', () => {
    const now = Date.UTC(2026, 9, 14, 12, 0, 0)
    expect(parseRetryAfterMs(null, '250'), '① 毫秒形态（OpenAI 用这个头名）').toBe(250)
    expect(parseRetryAfterMs('3', null), '② 整数秒').toBe(3_000)
    expect(parseRetryAfterMs('3', '250'), '两者都有 ⇒ 毫秒优先').toBe(250)
    expect(
      parseRetryAfterMs('Wed, 14 Oct 2026 12:00:02 GMT', null, now),
      '③ HTTP-date ⇒ 与 now 的差',
    ).toBe(2_000)
    expect(parseRetryAfterMs('Wed, 14 Oct 2026 11:59:59 GMT', null, now), '过去的时刻 ⇒ 0（不是负数）').toBe(0)
    expect(parseRetryAfterMs('soon', null), '认不出 ⇒ undefined（退避兜底）').toBeUndefined()
    expect(parseRetryAfterMs('', null)).toBeUndefined()
    expect(parseRetryAfterMs(null, null)).toBeUndefined()
  })

  it('★ 接线：429 + `retry-after-ms: 1` ⇒ **按它重试**（不落到 ≥500ms 的指数退避）', async () => {
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      return n === 1
        ? new Response('{"error":"rate limited"}', { status: 429, headers: { 'retry-after-ms': '1' } })
        : new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock, undefined, { baseDelayMs: 500 })
    const t0 = Date.now()
    const r = await client.complete([{ role: 'user', content: 'hi' }])
    const 用时 = Date.now() - t0
    expect(r.content).toBe('ok')
    expect(n, '重试了一次').toBe(2)
    expect(用时, `服务端说 1ms 就等 1ms（实测 ${用时}ms；若没认这个头会 ≥500ms）`).toBeLessThan(300)
  })

  it('★ 失败时带上服务端 request-id（排障的唯一把手）+ body 只截一段', async () => {
    const fetchMock = vi.fn(async () =>
      new Response('{"error":"boom"}', { status: 500, headers: { 'x-request-id': 'req_abc123' } }),
    ) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock, undefined, { maxRetries: 0 })
    await expect(client.complete([{ role: 'user', content: 'hi' }])).rejects.toThrow(/request-id: req_abc123/)
  })
})

describe('LlmClient.complete', () => {
  it('发正确 URL/header/body，解析 content + reasoning', async () => {
    const fetchMock = mockFetchResponse({
      id: 'x',
      object: 'chat.completion',
      created: 1,
      model: 'deepseek-v4-flash',
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: '你好', reasoning_content: '先想一下' },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    })
    const client = new LlmClient(config, fetchMock)

    const result = await client.complete([{ role: 'user', content: 'hi' }])

    // 请求构造正确
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]!
    const [url, init] = call as [string, RequestInit]
    expect(url).toBe('https://api.example.com/v1/chat/completions')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test')
    const body = JSON.parse(init.body as string)
    expect(body.model).toBe('deepseek-v4-flash')
    expect(body.stream).toBe(false)
    // 非流式**不该**带 stream_options（那是流式专用；带上有的网关会 400）
    expect(body).not.toHaveProperty('stream_options')

    // 解析正确
    expect(result.content).toBe('你好')
    expect(result.reasoning).toBe('先想一下')
    expect(result.finishReason).toBe('stop')
    // usage 透出（自审补：原零覆盖）
    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 5 })
  })

  it('无 reasoning_content 时 reasoning 为 undefined', async () => {
    const fetchMock = mockFetchResponse({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hi' } }],
    })
    const client = new LlmClient(config, fetchMock)

    const result = await client.complete([{ role: 'user', content: 'x' }])
    expect(result.content).toBe('hi')
    expect(result.reasoning).toBeUndefined()
  })

  it('非 2xx → throw（带 status）', async () => {
    const fetchMock = mockFetchResponse({ error: 'boom' }, 401)
    const client = new LlmClient(config, fetchMock)

    await expect(client.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(/401/)
  })

  it('fetch 抛网络错误 → 上抛（maxRetries 0 = 单发）', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('network down')
    }) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock, 120_000, { maxRetries: 0 })

    await expect(client.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(/network down/)
  })

  it('超时（主动 abort）→ LlmTimeoutError（不可重试，fail fast）', async () => {
    // fetch 挂起直到 signal abort
    const fetchMock = vi.fn((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      }),
    ) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock, 50) // 50ms 超时

    await expect(client.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(/timeout after 50ms/)
  })

  it('超时可从 **config** 取（产品入口只 new LlmClient(config)，env 配了必须生效）', async () => {
    // 这条锁的是「三级取超时」里的 config 那一级：产品入口从不传构造入参，
    // 若把 config.timeoutMs 这一级删掉，本用例会退化成等默认 120s → 超时失败。
    const fetchMock = vi.fn((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      }),
    ) as unknown as typeof fetch
    const client = new LlmClient({ ...config, timeoutMs: 40 }, fetchMock) // 注意：不传第三个入参

    await expect(client.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(/timeout after 40ms/)
  })

  it('choices 缺失 → throw（不静默返回空成功）', async () => {
    const fetchMock = mockFetchResponse({ choices: [] })
    const client = new LlmClient(config, fetchMock)

    await expect(client.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(/choices/)
  })

  it('baseUrl 尾斜杠不会造成双斜杠 URL', async () => {
    const fetchMock = mockFetchResponse({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hi' } }],
    })
    const client = new LlmClient({ ...config, baseUrl: 'https://x.com/v1/' }, fetchMock)

    await client.complete([{ role: 'user', content: 'x' }])
    const call = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect((call as [string])[0]).toBe('https://x.com/v1/chat/completions')
  })

  it('退避 sleep 期间外部 abort → 立即 AbortError（signal 接入 withRetry，不等满退避）', async () => {
    // fetch 恒返回 429（retryable）→ 进入指数退避 sleep
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'rate limit' }), { status: 429, headers: { 'Content-Type': 'application/json' } }),
    ) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock, 120_000, { maxRetries: 5, baseDelayMs: 60_000 }) // 长退避：abort 打断 vs 等满退避可区分
    const controller = new AbortController()

    const promise = client.complete([{ role: 'user', content: 'x' }], { signal: controller.signal })
    // 等第一次 fetch 返回 429、进入退避 sleep
    await new Promise((r) => setTimeout(r, 20))
    controller.abort()

    await expect(promise).rejects.toThrow(/Abort/)
  })
})

/**
 * `parseUsage`：provider 原始载荷 → 本仓命名（**非流式与流式单一来源**，spec/llm-transport.md 演进节）。
 * 字段名来自真 provider 探针（见 spec/session-event.md 演进节的原始载荷）。
 */
describe('parseUsage（usage 解析单一来源）', () => {
  it('★ 映射 prompt/completion + details 里的缓存与思维 token', async () => {
    const { parseUsage } = await import('../../src/llm/client.ts')
    expect(parseUsage({
      prompt_tokens: 35, completion_tokens: 16, total_tokens: 51,
      prompt_tokens_details: { cached_tokens: 32 },
      completion_tokens_details: { reasoning_tokens: 16 },
    })).toEqual({ promptTokens: 35, completionTokens: 16, cachedTokens: 32, reasoningTokens: 16 })
  })

  it('无 usage / 两个主字段都缺 → undefined（**不伪造 0**）', async () => {
    const { parseUsage } = await import('../../src/llm/client.ts')
    expect(parseUsage(undefined)).toBeUndefined()
    expect(parseUsage(null)).toBeUndefined()
    expect(parseUsage({})).toBeUndefined()
  })

  it('details 缺省 → 对应字段不写（不是 0）', async () => {
    const { parseUsage } = await import('../../src/llm/client.ts')
    const u = parseUsage({ prompt_tokens: 5, completion_tokens: 2 })
    expect(u).toEqual({ promptTokens: 5, completionTokens: 2 })
    expect(u?.cachedTokens).toBeUndefined()
  })
})

/**
 * issue #52：非流式超时只覆盖到「拿到 Response」，`fetchOnce` 在返回 Response 后立刻 clearTimeout ——
 * provider 发完响应头再挂住 body 时 fetch 不返回、定时器已失效 ⇒ 本次 run 永久挂起。
 */
describe('非流式响应体超时（issue #52）', () => {
  it('★ header 已到、body 挂住 ⇒ timeoutMs 后以 LlmTimeoutError 结束，不永久挂起', async () => {
    const 挂住的body = new ReadableStream<Uint8Array>({
      start() {
        /* 永不 enqueue、永不 close：模拟 provider 发了头之后卡住 */
      },
    })
    const fetchMock = vi.fn(async () => new Response(挂住的body, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch

    const llm = new LlmClient(config, fetchMock, 80)
    const 开始 = Date.now()
    await expect(llm.complete([{ role: 'user', content: 'hi' }])).rejects.toBeInstanceOf(LlmTimeoutError)
    expect(Date.now() - 开始, '要在超时附近结束，不能等到 5s/永久').toBeLessThan(2_000)
  })

  it('对照：正常 body 照常返回（没有把正常路径变成超时）', async () => {
    const fetchMock = mockFetchResponse({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] })
    const llm = new LlmClient(config, fetchMock, 2_000)
    await expect(llm.complete([{ role: 'user', content: 'hi' }])).resolves.toMatchObject({ content: 'ok' })
  })
})
