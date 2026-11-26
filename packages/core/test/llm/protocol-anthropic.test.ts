import { describe, expect, it } from 'vitest'

import { LlmClient, type ChatMessage, type LlmToolDef } from '../../src/llm/client.ts'
import type { LlmConfig } from '../../src/llm/env.ts'
import {
  ANTHROPIC_DEFAULT_MAX_TOKENS,
  ANTHROPIC_VERSION,
  anthropicMaxTokens,
  anthropicRequest,
  createAnthropicStreamReader,
  finishReasonOf,
  parseAnthropicResponse,
  parseAnthropicUsage,
  toAnthropicMessages,
  toAnthropicTools,
} from '../../src/llm/protocol-anthropic.ts'

/**
 * **Anthropic Messages 协议适配**（`X-02`，`spec/llm-protocols.md`）。
 *
 * 判据钉的是**七处形状差异**（spec 的「量」那张表）——它们恰恰是「兼容面够不到」的原因，
 * 也恰恰是最容易写错、而错法都表现为上游 400/401 的地方。
 */
describe('请求形状（AC-1）', () => {
  const 基 = { baseUrl: 'https://api.example.com/v1/', apiKey: 'sk-ant', model: 'claude-x', stream: false }

  it('[AC-1] ★ 端点 `/messages` + `x-api-key` + `anthropic-version`（不是 Bearer）', () => {
    const r = anthropicRequest({ ...基, messages: [{ role: 'user', content: 'hi' }] })
    expect(r.url).toBe('https://api.example.com/v1/messages')
    expect(r.headers['x-api-key']).toBe('sk-ant')
    expect(r.headers['anthropic-version']).toBe(ANTHROPIC_VERSION)
    expect(r.headers.Authorization, 'Anthropic 用 x-api-key，不是 Bearer').toBeUndefined()
  })

  it('[AC-1] ★ `max_tokens` **必填**（不给就取缺省，而不是漏掉）', () => {
    const 无 = anthropicRequest({ ...基, messages: [{ role: 'user', content: 'hi' }] })
    expect(无.body.max_tokens).toBe(ANTHROPIC_DEFAULT_MAX_TOKENS)
    const 有 = anthropicRequest({ ...基, messages: [{ role: 'user', content: 'hi' }], maxTokens: 123 })
    expect(有.body.max_tokens).toBe(123)
  })

  it('[AC-1] ★ system 进**顶层** `body.system`（不进 messages）', () => {
    const r = anthropicRequest({
      ...基,
      messages: [{ role: 'system', content: '你是助手' }, { role: 'user', content: 'hi' }],
    })
    expect(r.body.system).toBe('你是助手')
    expect(JSON.stringify(r.body.messages), 'system 不许留在 messages 里').not.toContain('你是助手')
  })

  it('[AC-1] ★ `temperature: 0` 要发出去（不能被真值判断吞掉）', () => {
    const r = anthropicRequest({ ...基, messages: [{ role: 'user', content: 'hi' }], temperature: 0 })
    expect(r.body.temperature).toBe(0)
    const 没设 = anthropicRequest({ ...基, messages: [{ role: 'user', content: 'hi' }] })
    expect('temperature' in 没设.body).toBe(false)
  })

  it('[AC-1] ★ 自定义头在前、协议头在后（自定义头不许改写鉴权）', () => {
    const r = anthropicRequest({
      ...基, messages: [{ role: 'user', content: 'hi' }],
      extraHeaders: { 'x-ide': '1.0', 'x-api-key': '伪造' },
    })
    expect(r.headers['x-ide']).toBe('1.0')
    expect(r.headers['x-api-key'], '自定义头不许覆盖真凭证').toBe('sk-ant')
  })
})

describe('max_tokens 夹紧（第二轮审查 P1）', () => {
  it('★ 不知道窗口 ⇒ 用缺省 4096；知道小窗口 ⇒ 夹到窗口的一成（不夹就是开箱 400）', () => {
    expect(anthropicMaxTokens({})).toBe(ANTHROPIC_DEFAULT_MAX_TOKENS)
    expect(anthropicMaxTokens({ wanted: 1234 })).toBe(1234)
    // 窗口 8000 ⇒ 输出上限 800
    expect(anthropicMaxTokens({ contextWindowTokens: 8000 })).toBe(800)
    // 显式值也要被夹（用户写 8192、窗口 8000 ⇒ 仍是 800）
    expect(anthropicMaxTokens({ wanted: 8192, contextWindowTokens: 8000 })).toBe(800)
    // 大窗口不夹（显式值原样）
    expect(anthropicMaxTokens({ wanted: 4096, contextWindowTokens: 200_000 })).toBe(4096)
  })

  it('★ 请求体里真的是夹过的值（不是常量）', () => {
    const r = anthropicRequest({
      baseUrl: 'https://x/v1', apiKey: 'k', model: 'm', stream: false,
      messages: [{ role: 'user', content: 'hi' }], contextWindowTokens: 8000,
    })
    expect(r.body.max_tokens).toBe(800)
  })
})

describe('非 2xx 与工具选择（审查 P0 / P1）', () => {
  it('★ anthropic 的 429 ⇒ `LlmHttpError`（**同一段非 2xx 处置**，不因协议分叉被绕过）', async () => {
    const fetchMock = (async () => new Response('rate limited', {
      status: 429,
      headers: { 'retry-after-ms': '1', 'x-request-id': 'req-1' },
    })) as unknown as typeof fetch
    const c = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm', protocol: 'anthropic', maxRetries: 0 }, fetchMock)
    await expect(c.complete([{ role: 'user', content: 'hi' }])).rejects.toMatchObject({ status: 429 })
  })

  it('★ `toolChoice` 真的翻译（`none → {type:none}`、`required → {type:any}`）', () => {
    const 基 = { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm', stream: false, messages: [{ role: 'user', content: 'hi' }] as const }
    expect(anthropicRequest({ ...基, toolChoice: 'none' }).body.tool_choice).toEqual({ type: 'none' })
    expect(anthropicRequest({ ...基, toolChoice: 'auto' }).body.tool_choice).toEqual({ type: 'auto' })
    // Anthropic 的「必须调一个」叫 any（不是 required）——写错就是静默失效
    expect(anthropicRequest({ ...基, toolChoice: 'required' }).body.tool_choice).toEqual({ type: 'any' })
    expect('tool_choice' in anthropicRequest(基).body).toBe(false)
  })
})

describe('消息翻译（AC-2）', () => {
  it('[AC-2] ★ system 抽到顶层；多条 system 用空行拼', () => {
    const { system, messages } = toAnthropicMessages([
      { role: 'system', content: 'A' },
      { role: 'system', content: 'B' },
      { role: 'user', content: 'hi' },
    ])
    expect(system).toBe('A\n\nB')
    expect(messages).toHaveLength(1)
    expect(messages[0]!.role).toBe('user')
  })

  it('[AC-2] ★ assistant 的 `tool_calls` → `tool_use` 块（arguments 是 JSON 字符串 → input 对象）', () => {
    const { messages } = toAnthropicMessages([
      { role: 'user', content: 'run' },
      {
        role: 'assistant', content: null,
        tool_calls: [{ id: 't1', type: 'function', function: { name: 'bash', arguments: '{"command":"ls"}' } }],
      },
    ])
    const 块 = (messages[1]!.content as { type: string; id?: string; input?: unknown }[])
    expect(块[0]).toEqual({ type: 'tool_use', id: 't1', name: 'bash', input: { command: 'ls' } })
  })

  it('[AC-2] ★ `role:"tool"` → **user 轮**上的 `tool_result` 块（Anthropic 没有 tool 角色）', () => {
    const { messages } = toAnthropicMessages([
      { role: 'user', content: 'run' },
      { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'bash', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 't1', content: '输出' },
    ])
    const 末 = messages[messages.length - 1]!
    expect(末.role, '工具结果必须挂 user 轮').toBe('user')
    expect((末.content as { type: string; tool_use_id?: string }[])[0]).toEqual({
      type: 'tool_result', tool_use_id: 't1', content: '输出',
    })
  })

  it('[AC-2] ★ 连续同角色**合并**（Anthropic 要求 user/assistant 交替）', () => {
    const { messages } = toAnthropicMessages([
      { role: 'user', content: '一' },
      { role: 'user', content: '二' },
      { role: 'assistant', content: '好' },
      { role: 'assistant', content: '继续' },
    ])
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect((messages[0]!.content as unknown[]).length).toBe(2)
    expect((messages[1]!.content as unknown[]).length).toBe(2)
  })

  it('[AC-2] ★ 工具参数不是合法 JSON ⇒ 塞 `{__raw: 原文}`（不伪造结构）', () => {
    const { messages } = toAnthropicMessages([
      // 首条是 assistant 时会补一个 `(继续)` 的 user 轮（Anthropic 要求 user 开头）⇒ 助手轮在 [1]
      { role: 'assistant', content: null, tool_calls: [{ id: 't', type: 'function', function: { name: 'x', arguments: '{"a":' } }] },
    ])
    expect((messages[1]!.content as { input?: unknown }[])[0]!.input).toEqual({ __raw: '{"a":' })
  })

  it('★ **首条必须是 user**：以助手摘要开头（压缩投影就是这样）⇒ 补一个最小 user 轮', () => {
    const { messages } = toAnthropicMessages([
      { role: 'assistant', content: '[摘要] 前面聊了 A' },
      { role: 'user', content: '继续' },
    ])
    expect(messages[0]!.role, 'Anthropic 要求首条是 user').toBe('user')
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
  })

  it('[AC-2] ★ 图片：`data:` URI 拆成 base64 源；普通 URL 用 url 源', () => {
    const 消息: ChatMessage[] = [{
      role: 'user',
      content: [
        { type: 'text', text: '看图' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
        { type: 'image_url', image_url: { url: 'https://x/y.png' } },
      ],
    }]
    const 块 = toAnthropicMessages(消息).messages[0]!.content as { type: string; source?: unknown }[]
    expect(块[1]!.source).toEqual({ type: 'base64', media_type: 'image/png', data: 'QUJD' })
    expect(块[2]!.source).toEqual({ type: 'url', url: 'https://x/y.png' })
  })

  it('★ 空 text 块**丢掉**（只发图时 `to-llm` 会产出空 text 分片，别把它发上去）', () => {
    const { messages } = toAnthropicMessages([{
      role: 'user',
      content: [
        { type: 'text', text: '' },
        { type: 'image_url', image_url: { url: 'https://x/y.png' } },
      ],
    }])
    const 块 = messages[0]!.content as { type: string }[]
    expect(块.map((b) => b.type)).toEqual(['image'])
  })

  it('[AC-2] ★ 工具声明：`parameters` → `input_schema`', () => {
    const 工具: LlmToolDef[] = [{
      type: 'function',
      function: { name: 'bash', description: '跑命令', parameters: { type: 'object', properties: {} } },
    }]
    expect(toAnthropicTools(工具)?.[0]).toEqual({
      name: 'bash', description: '跑命令', input_schema: { type: 'object', properties: {} },
    })
    expect(toAnthropicTools([])).toBeUndefined()
  })
})

describe('响应解析（AC-3）', () => {
  it('[AC-3] ★ 文本 + tool_use 块 → content / tool_calls；stop_reason → finishReason', () => {
    const r = parseAnthropicResponse({
      content: [
        { type: 'text', text: '好的' },
        { type: 'tool_use', id: 'tu1', name: 'bash', input: { command: 'ls' } },
      ],
      stop_reason: 'tool_use',
      usage: { input_tokens: 12, output_tokens: 7 },
    })
    expect(r.content).toBe('好的')
    expect(r.tool_calls).toEqual([{ id: 'tu1', type: 'function', name: 'bash', arguments: '{"command":"ls"}' }])
    expect(r.finishReason).toBe('tool_calls')
    expect(r.usage).toEqual({ promptTokens: 12, completionTokens: 7 })
  })

  it('[AC-3] ★ `end_turn → stop`、`max_tokens → length`（上层按 OpenAI 的值判）', () => {
    expect(finishReasonOf('end_turn')).toBe('stop')
    expect(finishReasonOf('max_tokens')).toBe('length')
    expect(finishReasonOf('weird')).toBe('weird')
    expect(finishReasonOf(undefined)).toBe('')
  })

  it('[AC-3] ★ 形状不对 / 200 里带 error ⇒ **抛**（不静默空回复）', () => {
    expect(() => parseAnthropicResponse({})).toThrow(/缺 content/)
    expect(() => parseAnthropicResponse(null)).toThrow()
    expect(() => parseAnthropicResponse({ content: [], error: { message: '模型不存在' } })).toThrow(/模型不存在/)
  })

  it('[AC-3] ★ usage 缺项不伪造 0；缓存读入映射到 cachedTokens', () => {
    expect(parseAnthropicUsage({})).toBeUndefined()
    expect(parseAnthropicUsage({ input_tokens: 5 })).toEqual({ promptTokens: 5, completionTokens: 0 })
    expect(parseAnthropicUsage({ input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 9 }))
      .toEqual({ promptTokens: 5, completionTokens: 2, cachedTokens: 9 })
  })
})

describe('流式翻译（AC-4）', () => {
  it('[AC-4] ★ text_delta 累积 + message_stop 收尾 + usage 两处合', () => {
    const 读 = createAnthropicStreamReader()
    读.吃({ type: 'message_start', message: { usage: { input_tokens: 11 } } })
    expect(读.吃({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你' } })).toEqual({ text: '你' })
    读.吃({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '好' } })
    读.吃({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } })
    const 停止 = 读.吃({ type: 'message_stop' })
    expect(停止.done).toBe(true)
    const r = 读.结果()
    expect(r.content).toBe('你好')
    expect(r.finishReason).toBe('stop')
    expect(r.usage).toEqual({ promptTokens: 11, completionTokens: 3 })
  })

  it('[AC-4] ★ tool_use：start 给 id/name，`input_json_delta` 跨块拼成 arguments', () => {
    const 读 = createAnthropicStreamReader()
    读.吃({ type: 'message_start', message: { usage: { input_tokens: 1 } } })
    const 首 = 读.吃({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu9', name: 'bash' } })
    expect(首.toolCallDelta).toEqual({ index: 1, id: 'tu9', name: 'bash' })
    读.吃({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"comm' } })
    读.吃({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'and":"ls"}' } })
    读.吃({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 4 } })
    const r = 读.结果()
    expect(r.tool_calls).toEqual([{ id: 'tu9', type: 'function', name: 'bash', arguments: '{"command":"ls"}' }])
    expect(r.finishReason).toBe('tool_calls')
  })

  it('[AC-4] ★ 流内 error 帧 ⇒ 返回 error（上层抛，不静默空回复）', () => {
    const 读 = createAnthropicStreamReader()
    expect(读.吃({ type: 'error', error: { type: 'overloaded_error', message: '过载' } }))
      .toEqual({ error: { message: '过载', code: 'overloaded_error' } })
  })
})

describe('LlmClient 接线（AC-5）', () => {
  const 配置 = (protocol: 'openai' | 'anthropic'): LlmConfig => ({
    baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'm', protocol,
  })

  it('[AC-5] ★ anthropic：真发到 `/messages`，请求头与体都是 Anthropic 形状', async () => {
    let 见到: { url: string; 头: Record<string, string>; 体: string } | undefined
    const fetchMock = (async (url: string, init: RequestInit) => {
      见到 = { url, 头: init.headers as Record<string, string>, 体: String(init.body) }
      return new Response(JSON.stringify({
        content: [{ type: 'text', text: '回来了' }], stop_reason: 'end_turn', usage: { input_tokens: 2, output_tokens: 1 },
      }), { status: 200 })
    }) as unknown as typeof fetch
    const r = await new LlmClient(配置('anthropic'), fetchMock).complete([{ role: 'user', content: 'hi' }])
    expect(见到?.url).toBe('https://api.example.com/v1/messages')
    expect(见到?.头['x-api-key']).toBe('k')
    const 体 = JSON.parse(见到!.体) as { max_tokens?: number; messages?: unknown }
    expect(体.max_tokens).toBeGreaterThan(0)
    expect(r.content).toBe('回来了')
    expect(r.finishReason).toBe('stop')
  })

  it('[AC-5] ★ anthropic 流式：SSE 事件真的被翻译（与 complete 同形）', async () => {
    const 事件 = [
      { type: 'message_start', message: { usage: { input_tokens: 4 } } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '流' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '式' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ]
    const 体 = 事件.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')
    const fetchMock = (async () => new Response(体, { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch
    const 增量: string[] = []
    const r = await new LlmClient(配置('anthropic'), fetchMock).completeStream(
      [{ role: 'user', content: 'hi' }],
      { onDelta: (d) => 增量.push(d.text) },
    )
    expect(增量.join('')).toBe('流式')
    expect(r.content).toBe('流式')
    expect(r.finishReason).toBe('stop')
    expect(r.usage).toEqual({ promptTokens: 4, completionTokens: 2 })
  })

  it('★ anthropic 流式 **tool_use 接线**（生产路径：`client.ts` 的聚合器，不是读头的 `结果()`）', async () => {
    const 事件 = [
      { type: 'message_start', message: { usage: { input_tokens: 3 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu1', name: 'bash' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"command":' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"ls"}' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ]
    const 体 = 事件.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')
    const fetchMock = (async () => new Response(体, { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch
    const r = await new LlmClient(配置('anthropic'), fetchMock).completeStream([{ role: 'user', content: 'ls' }])
    expect(r.tool_calls, '流式也要聚合出 tool_calls（否则 finish_reason=tool_calls 但没东西可派）').toEqual([
      { id: 'tu1', type: 'function', name: 'bash', arguments: '{"command":"ls"}' },
    ])
    expect(r.finishReason).toBe('tool_calls')
  })

  it('★ anthropic 上游不认 stream（回 200 + 整条 JSON）⇒ **按非流式解析**，不静默空回复', async () => {
    const fetchMock = (async () => new Response(JSON.stringify({
      content: [{ type: 'text', text: '一次性' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 },
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
    const 增量: string[] = []
    const r = await new LlmClient(配置('anthropic'), fetchMock).completeStream(
      [{ role: 'user', content: 'hi' }], { onDelta: (d) => 增量.push(d.text) },
    )
    expect(r.content).toBe('一次性')
    expect(增量.join('')).toBe('一次性')
  })

  it('[AC-5] ★ `listModels()` 在 anthropic 下**如实拒绝**（不是撞 404 再报网络错）', async () => {
    const fetchMock = (async () => { throw new Error('不该发请求') }) as unknown as typeof fetch
    await expect(new LlmClient(配置('anthropic'), fetchMock).listModels()).rejects.toThrow(/anthropic/)
  })

  it('★ `Authorization`/`Cookie` 这类头**不许**被配置面塞进 anthropic 请求（第二道防线）', () => {
    const r = anthropicRequest({
      baseUrl: 'https://x/v1', apiKey: 'k', model: 'm', stream: false,
      messages: [{ role: 'user', content: 'hi' }],
      // 调用方传的是**已过滤**的（`sendableExtraHeaders` 的产物）；这里直接验协议层也不改写协议头
      extraHeaders: { 'x-ide': '1' },
    })
    expect(r.headers['x-ide']).toBe('1')
    expect(r.headers.Authorization).toBeUndefined()
  })

  it('[AC-5] ★ 结构化输出档在 anthropic 下 **fail loud**（不静默降级成「没要 JSON」）', async () => {
    const fetchMock = (async () => { throw new Error('不该发请求') }) as unknown as typeof fetch
    const c = new LlmClient({
      baseUrl: 'https://x/v1', apiKey: 'k', model: 'm', protocol: 'anthropic', responseFormatMode: 'always',
    }, fetchMock)
    await expect(c.complete([{ role: 'user', content: '给 JSON' }])).rejects.toThrow(/response_format/)
  })

  it('[AC-5] ★ 缺省（不设 protocol）仍走 OpenAI 面 —— 零回归', async () => {
    let url = ''
    const fetchMock = (async (u: string) => {
      url = u
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { status: 200 })
    }) as unknown as typeof fetch
    const r = await new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock).complete([{ role: 'user', content: 'hi' }])
    expect(url).toBe('https://x/v1/chat/completions')
    expect(r.content).toBe('ok')
  })
})
