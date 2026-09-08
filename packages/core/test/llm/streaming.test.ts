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
})
