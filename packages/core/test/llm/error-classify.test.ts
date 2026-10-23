import { describe, expect, it, vi } from 'vitest'

import {
  classifyLlmError, isCapacityError, isContextOverflowError, isLlmError, isRetryableError, isRetryableStatus,
  LlmHttpError, LlmStreamError, LlmTimeoutError, LlmToolArgsError,
} from '../../src/llm/error-classify.ts'
import { LlmClient } from '../../src/llm/client.ts'
import type { LlmConfig } from '../../src/llm/env.ts'

/**
 * LLM 错误分类（spec/llm-errors.md）：类型化类别 + 上下文溢出多形态识别 + 判定溢出则不重试。
 * 判据落在**真 `LlmHttpError` 实例**与**真 `LlmClient` + fetchMock 计次**上（不手写事件、不绕过路径）。
 */

const config: LlmConfig = { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }

function http(status: number, body = '', retryAfterMs?: number): LlmHttpError {
  return new LlmHttpError(status, retryAfterMs, `LLM request failed: HTTP ${status} ${body}`)
}

describe('isRetryableStatus（按状态查表的投影——既有 6 档边界逐条不变）', () => {
  it('408/409/429/529/>=500 retryable；其余 4xx 硬错否', () => {
    for (const s of [408, 409, 429, 500, 503, 529]) expect(isRetryableStatus(s)).toBe(true)
    for (const s of [400, 401, 403, 404, 422]) expect(isRetryableStatus(s)).toBe(false)
  })

  it('status 0 + body 带 overloaded_error ⇒ 可重试（流式 529 常丢 status，既有口径保留）', () => {
    expect(isRetryableStatus(0, '{"error":"overloaded_error"}')).toBe(true)
    expect(isRetryableStatus(0, '{"error":"whatever"}')).toBe(false)
  })
})

/**
 * 19 条措辞逐字抄 opencode `packages/llm/src/provider-error.ts:5-23`。
 * 先红实测（2026-09-28，改前）：19 条里 **8 条漏判**——它们会落到上抛分支，run 直接崩，
 * 而不是走「压缩后重试」的自愈路径。
 */
const OVERFLOW_WORDINGS: readonly string[] = [
  'prompt is too long',
  'input is too long for requested model',
  'exceeds the context window',
  'input token count 130000 exceeds the maximum 128000',
  'maximum prompt length is 65536',
  'reduce the length of the messages',
  'maximum context length is 65536 tokens',
  'exceeds the limit of 128000',
  'exceeds the available context size',
  'greater than the context length',
  'context window exceeds limit',
  'exceeded model token limit',
  'context_length_exceeded',
  'request entity too large',
  'context length is only 8192 tokens',
  'input length 90000 exceeds context length 64000',
  'prompt too long; exceeded max context length',
  'too large for model with 32768 maximum context length',
  'model_context_window_exceeded',
]

describe('★ 溢出多形态：19 条真实措辞逐条命中', () => {
  it('19 条措辞每条都判溢出（400 门内）', () => {
    const 漏判 = OVERFLOW_WORDINGS.filter((w) => !isContextOverflowError(http(400, w)))
    expect(漏判, `以下措辞漏判为溢出：${漏判.join(' | ')}`).toEqual([])
  })

  it('413 + 同款措辞也判溢出（不只 400）', () => {
    expect(isContextOverflowError(http(413, 'request entity too large'))).toBe(true)
  })

  it('★ 400/413 + 空 body 特例：判溢出（网关对超长体常连 JSON 都不给）', () => {
    expect(isContextOverflowError(http(400))).toBe(true)
    expect(isContextOverflowError(http(413))).toBe(true)
  })

  it('否例：400 + 非空 body 且非溢出措辞 → false（不误伤参数/auth 错）', () => {
    expect(isContextOverflowError(http(400, '{"error":{"message":"invalid temperature"}}'))).toBe(false)
    expect(isContextOverflowError(http(413, '{"error":{"message":"image too large"}}'))).toBe(false)
    // 既有判据（2026-09-24 起）的词面在这一条里保留：auth 文案不得被判溢出
    expect(isContextOverflowError(new LlmHttpError(400, undefined, 'LLM request failed: HTTP 400 invalid api key'))).toBe(false)
  })

  it('否例：非 400/413 上的同文 → false（不吞 retryable/capacity/auth）', () => {
    expect(isContextOverflowError(http(429, 'prompt is too long'))).toBe(false)
    expect(isContextOverflowError(http(503, 'context length exceeded'))).toBe(false)
    expect(isContextOverflowError(http(401, 'prompt is too long'))).toBe(false)
  })

  it('否例：非 LlmHttpError（普通 Error 带同文）→ false', () => {
    expect(isContextOverflowError(new Error('maximum context length'))).toBe(false)
  })

  it('★ 判定溢出 ⇒ 不重试：真 client 只发 1 次请求（对照：5xx 会重发）', async () => {
    const 溢出Fetch = vi.fn(async () =>
      new Response('{"error":{"message":"prompt is too long"}}', { status: 400, headers: { 'Content-Type': 'application/json' } }))
    const 溢出Client = new LlmClient(config, 溢出Fetch as unknown as typeof fetch, 120_000, { maxRetries: 3, baseDelayMs: 1 })
    await expect(溢出Client.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(LlmHttpError)
    expect(溢出Fetch, '溢出不重试：只该发 1 次').toHaveBeenCalledTimes(1)

    const 五零Fetch = vi.fn(async () =>
      new Response('{"error":"boom"}', { status: 500, headers: { 'Content-Type': 'application/json' } }))
    const 五零Client = new LlmClient(config, 五零Fetch as unknown as typeof fetch, 120_000, { maxRetries: 3, baseDelayMs: 1 })
    await expect(五零Client.complete([{ role: 'user', content: 'x' }])).rejects.toThrow(LlmHttpError)
    expect(五零Fetch, '对照：5xx 必须重发，否则上一条断言证明不了「不重试」').toHaveBeenCalledTimes(4)
  })
})

describe('classifyLlmError：类别 + 三个消费方要的位', () => {
  it('429 → rate-limit（可重试 + 可换模型），Retry-After 原样带出', () => {
    const v = classifyLlmError(http(429, 'slow down', 7_000))
    expect(v.category).toBe('rate-limit')
    expect(v.retryable).toBe(true)
    expect(v.capacity).toBe(true)
    expect(v.retryAfterMs).toBe(7_000)
  })

  it('529 → server-overloaded + capacity；503 → server-overloaded 但**不是** capacity（不动既有 fallback 边界）', () => {
    expect(classifyLlmError(http(529))).toMatchObject({ category: 'server-overloaded', retryable: true, capacity: true })
    expect(classifyLlmError(http(503))).toMatchObject({ category: 'server-overloaded', retryable: true, capacity: false })
  })

  it('500/502/408/409 → server-error（可重试、不换模型）', () => {
    for (const s of [500, 502, 408, 409]) {
      expect(classifyLlmError(http(s)), `HTTP ${s}`).toMatchObject({ category: 'server-error', retryable: true, capacity: false })
    }
  })

  it('401/403 → auth（不可重试）；404/422 → fatal（不可重试）', () => {
    for (const s of [401, 403]) expect(classifyLlmError(http(s)).category).toBe('auth')
    for (const s of [404, 422]) expect(classifyLlmError(http(s)).category).toBe('fatal')
    expect(classifyLlmError(http(401)).retryable).toBe(false)
  })

  it('溢出 → context-overflow（不可重试、不换模型）', () => {
    expect(classifyLlmError(http(400, 'prompt is too long'))).toMatchObject({
      category: 'context-overflow', retryable: false, capacity: false,
    })
  })

  it('LlmTimeoutError → timeout；LlmStreamError → stream-error；AbortError → aborted（三者皆不可重试）', () => {
    expect(classifyLlmError(new LlmTimeoutError('t'))).toMatchObject({ category: 'timeout', retryable: false })
    expect(classifyLlmError(new LlmStreamError('s', 'upstream_http_error'))).toMatchObject({ category: 'stream-error', retryable: false })
    const aborted = new Error('This operation was aborted')
    aborted.name = 'AbortError'
    expect(classifyLlmError(aborted)).toMatchObject({ category: 'aborted', retryable: false })
  })

  it('其余（fetch 的网络错）→ network（可重试）——传输层内的既有口径', () => {
    expect(classifyLlmError(new TypeError('fetch failed'))).toMatchObject({ category: 'network', retryable: true })
  })

  it('isRetryableError / isCapacityError 是同一张表的投影（不是第二套判定）', () => {
    expect(isRetryableError(http(500))).toBe(classifyLlmError(http(500)).retryable)
    expect(isCapacityError(http(429))).toBe(true)
    expect(isCapacityError(http(503))).toBe(false)
    expect(isCapacityError(new TypeError('fetch failed'))).toBe(false)
  })
})

describe('isLlmError：外部调用方（CLI）的先问门', () => {
  it('本仓传输层三类 + AbortError ⇒ true', () => {
    expect(isLlmError(http(500))).toBe(true)
    expect(isLlmError(new LlmTimeoutError('t'))).toBe(true)
    expect(isLlmError(new LlmStreamError('s'))).toBe(true)
  })

  it('★ 传输层之外的任意错误 ⇒ false（否则兜底类别会把 fs/zod/业务错误判成网络错）', () => {
    expect(isLlmError(new Error('ENOENT: no such file or directory'))).toBe(false)
    expect(isLlmError('plain string')).toBe(false)
    expect(isLlmError({ kind: 'zod-issue' })).toBe(false)
  })
})

describe('LlmToolArgsError：模型吐非法工具参数（GitHub issue #5）', () => {
  it('★ 归到 model-output + 可重试 + 不触发换模型链', () => {
    const 判决 = classifyLlmError(new LlmToolArgsError('tool_calls arguments 非 JSON', 'ask_answer'))
    expect(判决.category, '期望值取自 issue #5 的诉求：这是一类已知失败，不是 unknown').toBe('model-output')
    expect(判决.retryable, '重新采样一次大概率就好').toBe(true)
    expect(判决.capacity, '不是「这台模型装不下」，换模型解决不了采样抖动').toBe(false)
  })

  it('阴性对照：普通 Error 仍走 network 兜底（别把这条类型化扩成万能兜底）', () => {
    expect(classifyLlmError(new Error('boom')).category).toBe('network')
  })

  it('isLlmError 认它（外部调用方先问这道门再信 category）', () => {
    expect(isLlmError(new LlmToolArgsError('x'))).toBe(true)
  })

  /**
   * **`finish_reason=length` 分叉**（GitHub issue #9）：同样的症状（坏 tool 参数），
   * 处置相反 —— 截断是「这轮输出上限不够」，同配置重采样还会在同一个位置断掉。
   * 两条并排写是刻意的：判据要证明**只差这一个字段**，结论就分叉。
   */
  it('★ finish_reason=length ⇒ truncated / 不可重试 / 不换模型（重采样还会断）', () => {
    const 判决 = classifyLlmError(new LlmToolArgsError('tool_calls arguments 非 JSON', 'bash', 'length'))
    expect(判决.category, 'issue #9：截断要独立成档，不能混进 model-output').toBe('truncated')
    expect(判决.retryable, '同配置重跑还会在同一位置截断 ⇒ 重试是空转').toBe(false)
    expect(判决.capacity, '要改的是输出上限（maxTokens），不是换模型').toBe(false)
  })

  it('★ 阴性对照：finish_reason 是 tool_calls / stop / 缺省 ⇒ 仍走 model-output + 可重试', () => {
    for (const finish of ['tool_calls', 'stop', undefined]) {
      const 判决 = classifyLlmError(new LlmToolArgsError('x', 'bash', finish))
      expect(判决.category, `finish=${String(finish)} 不该被当成截断`).toBe('model-output')
      expect(判决.retryable).toBe(true)
    }
  })
})
