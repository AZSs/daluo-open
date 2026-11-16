import { describe, expect, it, vi } from 'vitest'

import { LlmClient } from '../../src/llm/client.ts'
import type { LlmConfig } from '../../src/llm/env.ts'

/** LlmClient.completeStream 流式 SSE（spec/streaming.md）：mock SSE body，验证聚合 + onDelta。 */

const config: LlmConfig = { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }

/** 构造一个 SSE Response body（多 data: 行）。 */
function sseResponse(chunks: unknown[]): Response {
  const body = chunks
    .map((c) => `data: ${JSON.stringify(c)}\n\n`)
    .concat('data: [DONE]\n\n')
    .join('')
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function contentChunk(text: string, finish?: string): unknown {
  return { choices: [{ index: 0, delta: { content: text }, finish_reason: finish ?? null }] }
}
function reasoningChunk(text: string): unknown {
  return { choices: [{ index: 0, delta: { reasoning_content: text }, finish_reason: null }] }
}

describe('LlmClient.completeStream', () => {
  it('content 分片聚合拼接 + onDelta 收到各片', async () => {
    const fetchMock = vi.fn(async () => sseResponse([
      contentChunk('你'),
      contentChunk('好'),
      contentChunk('！', 'stop'),
    ])) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)

    const deltas: { kind: string; text: string }[] = []
    const result = await client.completeStream(
      [{ role: 'user', content: 'hi' }],
      { onDelta: (d) => deltas.push(d) },
    )

    expect(result.content).toBe('你好！')
    expect(result.finishReason).toBe('stop')
    expect(deltas).toEqual([
      { kind: 'text', text: '你' },
      { kind: 'text', text: '好' },
      { kind: 'text', text: '！' },
    ])
  })

  it('reasoning 与 content 分开聚合与回调', async () => {
    const fetchMock = vi.fn(async () => sseResponse([
      reasoningChunk('先'),
      reasoningChunk('想想'),
      contentChunk('答案', 'stop'),
    ])) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)

    const kinds: string[] = []
    const result = await client.completeStream(
      [{ role: 'user', content: 'hi' }],
      { onDelta: (d) => kinds.push(d.kind) },
    )

    expect(result.content).toBe('答案')
    expect(result.reasoning).toBe('先想想')
    expect(kinds).toEqual(['reasoning', 'reasoning', 'text'])
  })

  it('请求体带 stream:true', async () => {
    const fetchMock = vi.fn(async () => sseResponse([contentChunk('x', 'stop')])) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)

    await client.completeStream([{ role: 'user', content: 'hi' }])

    const init = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]![1] as RequestInit
    const body = JSON.parse(init.body as string)
    expect(body.stream).toBe(true)
  })

  /**
   * 流式 usage（G1-26 / D§2.3）：OpenAI 系只在请求体写了 `stream_options.include_usage` 时才在
   * 末块回 usage。不写这一个字段 ⇒ 流式路径上 promptTokens **静默缺失** ⇒ token 账、压缩预算与
   * `tokenEstimator` 自校准全都没有实测源（只剩估算），而流式正是产品的主路径。
   */
  it('★ 请求体带 stream_options.include_usage（否则流式 usage 静默缺失）', async () => {
    const fetchMock = vi.fn(async () => sseResponse([contentChunk('x', 'stop')])) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)

    await client.completeStream([{ role: 'user', content: 'hi' }])

    const init = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]![1] as RequestInit
    const body = JSON.parse(init.body as string)
    expect(body.stream_options).toEqual({ include_usage: true })
  })

  it('★ 端点不认这个字段时可关（装配旋钮，不是猜）——关掉后请求体不带它', async () => {
    const fetchMock = vi.fn(async () => sseResponse([contentChunk('x', 'stop')])) as unknown as typeof fetch
    const client = new LlmClient({ ...config, streamIncludeUsage: false }, fetchMock)

    await client.completeStream([{ role: 'user', content: 'hi' }])

    const init = (fetchMock as ReturnType<typeof vi.fn>).mock.calls[0]![1] as RequestInit
    const body = JSON.parse(init.body as string)
    expect(body).not.toHaveProperty('stream_options')
  })

  it('★ 末块 usage 被解析进结果（流式与非流式同一来源 parseUsage）', async () => {
    const fetchMock = vi.fn(async () => sseResponse([
      contentChunk('x'),
      // 末块（OpenAI 系: choices 为空、只带 usage；这里留一个空 delta 也不影响——解析只看 usage）
      { choices: [{ index: 0, finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 1234, completion_tokens: 7 } },
    ])) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)

    const result = await client.completeStream([{ role: 'user', content: 'hi' }])
    expect(result.usage).toEqual({ promptTokens: 1234, completionTokens: 7 })
  })

  it('无 onDelta 纯聚合返回', async () => {
    const fetchMock = vi.fn(async () => sseResponse([
      contentChunk('a'),
      contentChunk('b', 'stop'),
    ])) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)

    const result = await client.completeStream([{ role: 'user', content: 'hi' }])
    expect(result.content).toBe('ab')
  })

  it('坏 JSON 行忽略不崩，正常 chunk 照常聚合', async () => {
    const fetchMock = vi.fn(async () => new Response(
      'data: {"choices":[{"delta":{"content":"好"}}]}\n\n' +
      'data: {not-json\n\n' + // 坏行
      'data: {"choices":[{"delta":{"content":"了"},"finish_reason":"stop"}]}\n\n' +
      'data: [DONE]\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    )) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)

    const result = await client.completeStream([{ role: 'user', content: 'hi' }])
    expect(result.content).toBe('好了')
    expect(result.finishReason).toBe('stop')
  })

  it('finish_reason=tool_calls 但流式无 tool_calls delta → fail loud（上游异常）', async () => {
    const fetchMock = vi.fn(async () => new Response(
      'data: {"choices":[{"delta":{"content":null},"finish_reason":"tool_calls"}]}\n\n' +
      'data: [DONE]\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    )) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)

    await expect(client.completeStream([{ role: 'user', content: 'hi' }])).rejects.toThrow(/tool_calls/)
  })

  it('tool_calls 流式聚合：delta.tool_calls 按 index 分片 → arguments 跨块拼成完整 JSON', async () => {
    // 分片模拟：首块 id/name/空 arguments，后续块 arguments 增量
    const fetchMock = vi.fn(async () => new Response(
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":""}}]}}]}\n\n' +
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":"}}]}}]}\n\n' +
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"/tmp/a.txt\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n' +
      'data: [DONE]\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    )) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)

    const result = await client.completeStream([{ role: 'user', content: '读文件' }])
    expect(result.finishReason).toBe('tool_calls')
    expect(result.tool_calls).toEqual([
      { id: 'call_1', type: 'function', name: 'read_file', arguments: '{"path":"/tmp/a.txt"}' },
    ])
  })

  /**
   * 分片不带 `index`（GitHub issue #20）：OpenAI 兼容网关 / 本地推理常见。
   * 改前 `tc.index ?? 0` 把所有分片塞进 0 号槽 ⇒ 一个调用消失、另一个的 arguments 拼成非法 JSON，
   * 而 `finishStream` 只看 `id && name` ⇒ 把合并后的坏调用原样返回（工具拿到坏参数要么报错要么跑错命令）。
   */
  it('★ tool_calls 分片不带 index：两个不同 id ⇒ 仍是两个调用（改前合并成一个且 arguments 非法）', async () => {
    const fetchMock = vi.fn(async () => sseResponse([
      { choices: [{ delta: { tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"path":"/a"}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ id: 'call_b', type: 'function', function: { name: 'bash', arguments: '{}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ])) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)

    const result = await client.completeStream([{ role: 'user', content: 'hi' }])
    expect(result.tool_calls).toEqual([
      { id: 'call_a', type: 'function', name: 'read_file', arguments: '{"path":"/a"}' },
      { id: 'call_b', type: 'function', name: 'bash', arguments: '{}' },
    ])
  })

  it('★ tool_calls 分片 index 恒为 0 却给两个不同 id ⇒ fail loud（不静默挑一个、不拼坏参数）', async () => {
    const fetchMock = vi.fn(async () => sseResponse([
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'read_file', arguments: '{"path":"/a"}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_b', function: { name: 'bash', arguments: '{}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
    ])) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)

    // 断言按**成因**认：「同一个槽」这句两条错误文案都含（拼接痕迹那条也这么说），
    // 只认它的话把「同槽两 id」的判定删掉，这条会因为另一条判据报错而假绿（实测过一次）。
    await expect(client.completeStream([{ role: 'user', content: 'hi' }])).rejects.toThrow(/把两个不同的调用写进了同一个槽/)
  })
})

/**
 * 流内错误帧（spec/llm-transport.md 演进节，2026-09-19 用户实测驱动）。
 *
 * **为什么单列一组**：有的上游拿 **HTTP 200** 回错误——错误藏在 SSE 的 `data:` 帧里。
 * 改前流式解析只看 `choices[].delta`，`error` 帧不命中任何分支 ⇒ 文本停在空串 ⇒
 * 这一轮"正常"结束、会话里落一条**空 assistant 消息**、页面**白屏无提示**
 * （用户原话：「回复呢」）。根因是本地 codemaker 对不支持的模型回这个形状：
 *   `data: {"error":{"code":"upstream_http_error","message":"{\"error\":{…model is not supported…}}"}}`
 */
describe('LlmClient.completeStream：流内错误帧必须报出来', () => {
  it('★ 200 + `{error:{code,message}}` 帧 ⇒ 抛 LlmStreamError（带上游原话与 code）', async () => {
    const fetchMock = vi.fn(async () => sseResponse([
      { error: { code: 'upstream_http_error', message: 'model is not supported, please check model code in payload' } },
    ])) as unknown as typeof fetch
    const client = new LlmClient(config, fetchMock)
    await expect(client.completeStream([{ role: 'user', content: 'hi' }]))
      .rejects.toThrow(/model is not supported/)
    // 分类：**不重试**（模型不支持这种事实重试无用，别空转）
    const { isRetryableError, LlmStreamError } = await import('../../src/llm/error-classify.ts')
    await client.completeStream([{ role: 'user', content: 'hi' }]).catch((e: unknown) => {
      expect(e).toBeInstanceOf(LlmStreamError)
      expect((e as InstanceType<typeof LlmStreamError>).code).toBe('upstream_http_error')
      expect(isRetryableError(e), '流内错误不重试').toBe(false)
    })
  })

  it('★ 字符串形状的 error 也认（`{error:"…"}`）', async () => {
    const fetchMock = vi.fn(async () => sseResponse([{ error: 'rate limited' }])) as unknown as typeof fetch
    await expect(new LlmClient(config, fetchMock).completeStream([{ role: 'user', content: 'hi' }]))
      .rejects.toThrow(/rate limited/)
  })

  it('★ 兜底：流读完了但一个有效帧都没有 ⇒ 抛错（不许当成「模型什么都没说」）', async () => {
    // 上游给了个我们不认识的形状（没 error、没 choices）——改前会静默产出一条空回复
    const fetchMock = vi.fn(async () => new Response(
      'data: {"detail":"There was an error parsing the body"}\n\ndata: [DONE]\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    )) as unknown as typeof fetch
    await expect(new LlmClient(config, fetchMock).completeStream([{ role: 'user', content: 'hi' }]))
      .rejects.toThrow(/一个有效帧都没收到/)
  })

  it('★ 阴性对照：只有思维链、没有正文 ⇒ **照常返回**（那是合法的，不触发兜底）', async () => {
    const fetchMock = vi.fn(async () => sseResponse([
      reasoningChunk('想了一下'),
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ])) as unknown as typeof fetch
    const r = await new LlmClient(config, fetchMock).completeStream([{ role: 'user', content: 'hi' }])
    expect(r.content).toBe('')
    expect(r.reasoning).toBe('想了一下')
    expect(r.finishReason).toBe('stop')
  })

  it('★ `streamErrorOf` 纯函数：四种形状各归各位', async () => {
    const { streamErrorOf } = await import('../../src/llm/client.ts')
    expect(streamErrorOf({ error: { code: 'c1', message: 'm1' } })).toEqual({ code: 'c1', message: 'm1' })
    expect(streamErrorOf({ error: { type: 't1', message: 'm2' } }), 'type 当 code 用').toEqual({ code: 't1', message: 'm2' })
    expect(streamErrorOf({ error: 'plain' })).toEqual({ code: undefined, message: 'plain' })
    expect(streamErrorOf({ error: { foo: 1 } }), '没 message 就如实 JSON').toEqual({ code: undefined, message: '{"foo":1}' })
    // 阴性：正常分片不许被误判成错误
    expect(streamErrorOf({ choices: [{ delta: { content: 'hi' } }] })).toBeNull()
    expect(streamErrorOf({ error: null })).toBeNull()
    expect(streamErrorOf({ error: undefined })).toBeNull()
    expect(streamErrorOf(null)).toBeNull()
    expect(streamErrorOf('nope')).toBeNull()
  })
})

/**
 * `stream:true` 被忽略 ⇒ 按非流式解析（2026-09-19，被一条既有判据逼出来的）。
 * 有的上游/网关不认 `stream`，照样回 200 + 普通 JSON。改前一律当 SSE 读 ⇒ 一个帧都没有 ⇒ 静默空回复。
 */
describe('LlmClient.completeStream：上游忽略 stream 时退回非流式解析', () => {
  it('★ 200 + application/json（不是 SSE）⇒ 照常拿到正文与思维链，且增量回调照发', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好', reasoning_content: '想了一下' } }],
      usage: { prompt_tokens: 3, completion_tokens: 1 },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
    const deltas: { kind: string; text: string }[] = []
    const r = await new LlmClient(config, fetchMock).completeStream([{ role: 'user', content: 'hi' }], { onDelta: (d) => deltas.push(d) })
    expect(r.content).toBe('好')
    expect(r.reasoning).toBe('想了一下')
    expect(r.finishReason).toBe('stop')
    expect(r.usage?.promptTokens).toBe(3)
    expect(deltas, '增量还是要发（页面靠它渲染）').toEqual([{ kind: 'text', text: '好' }, { kind: 'reasoning', text: '想了一下' }])
  })

  it('★ 非 SSE 且没有 choices ⇒ 抛错（不静默产空回复）', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ detail: 'nope' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch
    await expect(new LlmClient(config, fetchMock).completeStream([{ role: 'user', content: 'hi' }]))
      .rejects.toThrow(/非 SSE/)
  })
})

/**
 * 流式响应的**完成标记**（2026-10-31，上游复盘 wave-agent `2a60e49fd`）。
 *
 * 改前只在「content/reasoning/toolCalls/finishReason/usage 五样全空」时抛错：网关在 SSE 已开流后
 * 干净关流（无错误帧、无 `[DONE]`、无 `finish_reason`）时，半截正文会被当成**正常完成**落进会话——
 * 静默假成功，比报错更坏。这里钉三件事：缺完成标记且已有产出 ⇒ 抛错；`[DONE]` 或 `finish_reason`
 * 任一到场 ⇒ 照常收尾（不误伤合规的上游）；**不**自动重发（G7-33 的计费/副作用顾虑不变）。
 */
describe('LlmClient.completeStream：完成标记缺失 ⇒ 判截断（不静默假成功）', () => {
  /** 只发 data 帧、**不带** `[DONE]` 的 SSE 体。 */
  function sseWithoutDone(chunks: unknown[]): Response {
    return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(''), {
      status: 200, headers: { 'Content-Type': 'text/event-stream' },
    })
  }

  it('★ 有正文但流干净结束、既无 finish_reason 也无 [DONE] ⇒ 抛错（改前按正常完成落库）', async () => {
    const fetchMock = vi.fn(async () => sseWithoutDone([
      contentChunk('半截'),
      contentChunk('回答'),
    ])) as unknown as typeof fetch
    await expect(new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock, 120_000, { maxRetries: 0 })
      .completeStream([{ role: 'user', content: 'hi' }]))
      .rejects.toThrow(/完成标记/)
  })

  it('有 [DONE] 但没有 finish_reason ⇒ 照常收尾（合规上游不许被误伤）', async () => {
    const fetchMock = vi.fn(async () => sseResponse([contentChunk('完整'), contentChunk('回答')])) as unknown as typeof fetch
    const r = await new LlmClient(config, fetchMock).completeStream([{ role: 'user', content: 'hi' }])
    expect(r.content).toBe('完整回答')
    expect(r.finishReason).toBe('')
  })

  it('有 finish_reason 但没有 [DONE] ⇒ 照常收尾（完成标记任一到场即可）', async () => {
    const fetchMock = vi.fn(async () => sseWithoutDone([contentChunk('完整', 'stop')])) as unknown as typeof fetch
    const r = await new LlmClient(config, fetchMock).completeStream([{ role: 'user', content: 'hi' }])
    expect(r.content).toBe('完整')
    expect(r.finishReason).toBe('stop')
  })
})

