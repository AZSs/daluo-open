import { describe, expect, it, vi } from 'vitest'

import { LlmClient } from '../../src/llm/client.ts'
import type { GenerationTelemetry, 遥测Span, 遥测值 } from '../../src/telemetry/types.ts'

/**
 * **[AC-3] LLM 请求的 generation span（`D-26`）**：一次 `complete`/`completeStream` 一个 span；
 * 流式首包记 TTFT；结束带 usage/finishReason/真实模型；失败标 ERROR；派生 client 不丢遥测。
 */
interface 记录 {
  readonly model: string
  readonly provider?: string
  readonly events: string[]
  attrs: Record<string, 遥测值>
  input?: string
  output?: string
  end?: { status?: 'ok' | 'error'; message?: string; attributes?: Readonly<Record<string, 遥测值 | undefined>> }
}

interface 尝试记录 { readonly n: number; status?: 'ok' | 'error' }

function 假遥测(capture = false): { telemetry: GenerationTelemetry; 记录s: 记录[]; 尝试s: 尝试记录[] } {
  const 记录s: 记录[] = []
  const 尝试s: 尝试记录[] = []
  const 空 = (): 遥测Span => ({
    setAttribute: () => undefined, setAttributes: () => undefined, setInput: () => undefined,
    setOutput: () => undefined, markFirstToken: () => undefined, markRetry: () => undefined,
    startAttempt: () => 空(), end: () => undefined,
  })
  const telemetry: GenerationTelemetry = {
    capturesContent: capture,
    startGeneration: (info) => {
      const 记: 记录 = { model: info.model, ...(info.provider === undefined ? {} : { provider: info.provider }), events: [], attrs: {} }
      记录s.push(记)
      const span: 遥测Span = {
        setAttribute: (k, v) => { if (v !== undefined) 记.attrs[k] = v },
        setAttributes: (vals) => { for (const [k, v] of Object.entries(vals)) if (v !== undefined) 记.attrs[k] = v },
        setInput: (text) => { 记.input = text },
        setOutput: (text) => { 记.output = text },
        markFirstToken: () => { 记.events.push('ttft') },
        markRetry: () => { 记.events.push('retry') },
        startAttempt: (n) => {
          const 尝试: 尝试记录 = { n }
          尝试s.push(尝试)
          return { ...空(), end: (info) => { 尝试.status = info?.status ?? 'ok' } }
        },
        end: (info) => { 记.events.push('end'); 记.end = info },
      }
      return span
    },
  }
  return { telemetry, 记录s, 尝试s }
}

const 客户端 = (fetchMock: typeof fetch): LlmClient =>
  new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

const 普通响应 = (content = '好', usage: { prompt_tokens: number; completion_tokens: number } = { prompt_tokens: 3, completion_tokens: 2 }) =>
  new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage,
  }), { status: 200, headers: { 'content-type': 'application/json' } })

describe('[AC-3] LlmClient → generation span', () => {
  it('★ complete：一个 span，结束带 usage/finishReason/真实模型', async () => {
    const { telemetry, 记录s } = 假遥测()
    const llm = 客户端((async () => 普通响应()) as unknown as typeof fetch).withTelemetry(telemetry)
    const r = await llm.complete([{ role: 'user', content: 'hi' }])
    expect(r.content).toBe('好')
    expect(记录s).toHaveLength(1)
    expect(记录s[0]!.model).toBe('m')
    expect(记录s[0]!.end?.status).toBe('ok')
    expect(记录s[0]!.end?.attributes).toMatchObject({
      'gen_ai.usage.input_tokens': 3,
      'gen_ai.usage.output_tokens': 2,
      'gen_ai.response.model': 'm',
      'langfuse.observation.metadata.finish_reason': 'stop',
    })
  })

  it('★ completeStream：首包只标一次 TTFT，结束 ok', async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ].join('')
    const fetchMock = (async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch
    const { telemetry, 记录s } = 假遥测()
    const llm = 客户端(fetchMock).withTelemetry(telemetry)
    const 增量: string[] = []
    const r = await llm.completeStream([{ role: 'user', content: 'hi' }], { onDelta: (d) => { if (d.kind === 'text') 增量.push(d.text) } })
    expect(r.content).toBe('你好')
    expect(增量).toEqual(['你', '好'])
    expect(记录s[0]!.events.filter((e) => e === 'ttft')).toHaveLength(1)
    expect(记录s[0]!.end?.status).toBe('ok')
  })

  it('★ 请求失败 ⇒ span 标 error，异常照旧抛给调用方', async () => {
    const fetchMock = (async () => new Response('bad', { status: 400 })) as unknown as typeof fetch
    const { telemetry, 记录s } = 假遥测()
    const llm = 客户端(fetchMock).withTelemetry(telemetry)
    await expect(llm.complete([{ role: 'user', content: 'hi' }])).rejects.toThrow()
    expect(记录s[0]!.end?.status).toBe('error')
  })

  it('★ 派生 client（withModel）保留遥测，span 用新模型名', async () => {
    const { telemetry, 记录s } = 假遥测()
    const llm = 客户端((async () => 普通响应()) as unknown as typeof fetch).withTelemetry(telemetry).withModel('m2')
    await llm.complete([{ role: 'user', content: 'hi' }])
    expect(记录s[0]!.model).toBe('m2')
    expect(记录s[0]!.end?.attributes).toMatchObject({ 'gen_ai.response.model': 'm2' })
  })

  it('★ 重试计数：500 重试一次成功 ⇒ 生成 span 收到一次 markRetry', async () => {
    let 次 = 0
    const fetchMock = (async () => {
      次 += 1
      if (次 === 1) return new Response('boom', { status: 500 })
      return 普通响应()
    }) as unknown as typeof fetch
    const { telemetry, 记录s, 尝试s } = 假遥测()
    const llm = new LlmClient(
      { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' },
      fetchMock,
      undefined,
      { maxRetries: 2, baseDelayMs: 1 },
    ).withTelemetry(telemetry)
    const r = await llm.complete([{ role: 'user', content: 'hi' }])
    expect(r.content).toBe('好')
    expect(记录s[0]!.events.filter((e) => e === 'retry')).toHaveLength(1)
    expect(记录s[0]!.end?.status).toBe('ok')
    // 每次尝试一个子 span：第 1 次失败、第 2 次成功
    expect(尝试s.map((a) => [a.n, a.status])).toEqual([[1, 'error'], [2, 'ok']])
  })

  it('[AC-7] ★ captureContent=true：generation 带请求 messages 与回复正文', async () => {
    const { telemetry, 记录s } = 假遥测(true)
    const llm = 客户端((async () => 普通响应()) as unknown as typeof fetch).withTelemetry(telemetry)
    await llm.complete([{ role: 'user', content: '把这句话记下来' }])
    expect(记录s[0]!.input).toContain('把这句话记下来')
    expect(记录s[0]!.output).toBe('好')
  })

  it('[AC-7] ★ captureContent=false：不带正文（零开销路径）', async () => {
    const { telemetry, 记录s } = 假遥测(false)
    const llm = 客户端((async () => 普通响应()) as unknown as typeof fetch).withTelemetry(telemetry)
    await llm.complete([{ role: 'user', content: 'secret' }])
    expect(记录s[0]!.input).toBeUndefined()
    expect(记录s[0]!.output).toBeUndefined()
  })

  it('★ 没有遥测：行为完全不变（零开销路径）', async () => {
    const llm = 客户端((async () => 普通响应()) as unknown as typeof fetch)
    const r = await llm.complete([{ role: 'user', content: 'hi' }])
    expect(r.content).toBe('好')
  })
})
