import { describe, expect, it, vi } from 'vitest'

import { LlmClient } from '../../src/llm/client.ts'
import { 是回环地址, loadLlmConfig } from '../../src/llm/env.ts'
import { anthropicRequest } from '../../src/llm/protocol-anthropic.ts'

/**
 * `V-03`：**本机无密钥端点**（spec/llm-protocols.md 演进「本机无密钥端点与兼容面接入」）。
 *
 * 事实：Ollama / 本地 vLLM 这类 loopback 端点根本没有 key；而 `DALUO_LLM_API_KEY` 曾是必填 ⇒
 * 被挡在配置校验之外。放宽边界只有「hostname ∈ localhost / 127.0.0.1 / ::1」；其它 host 仍 fail loud。
 */

const 回环端点s = [
  'http://127.0.0.1:11434/v1',
  'http://localhost:11434/v1',
  'http://[::1]:11434/v1',
  'HTTP://LocalHost:11434/v1', // URL hostname 大小写不敏感
] as const

function 假fetch(): typeof fetch {
  return vi.fn(async () =>
    new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  ) as unknown as typeof fetch
}

function 请求头(fetchMock: typeof fetch): Record<string, string> {
  const 调用 = (fetchMock as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!
  return (调用[1].headers ?? {}) as Record<string, string>
}

describe('[AC-7] loopback 端点无 key：配置通过且请求没有 Authorization', () => {
  it('★ 三个回环字面（含大小写/端口/路径）允许缺 key；空串也按缺', () => {
    for (const baseUrl of 回环端点s) {
      const cfg = loadLlmConfig({ DALUO_LLM_BASE_URL: baseUrl, DALUO_LLM_MODEL: 'llama3.1' })
      expect(cfg.apiKey, baseUrl).toBe('')
    }
    // 显式空串 / 纯空白也按「缺」处理（不是发一个空格 Bearer）
    expect(loadLlmConfig({ DALUO_LLM_BASE_URL: 'http://localhost:11434/v1', DALUO_LLM_API_KEY: '', DALUO_LLM_MODEL: 'm' }).apiKey).toBe('')
    expect(loadLlmConfig({ DALUO_LLM_BASE_URL: 'http://localhost:11434/v1', DALUO_LLM_API_KEY: '   ', DALUO_LLM_MODEL: 'm' }).apiKey).toBe('')

    // 纯判定的字面覆盖：只认这三个；`0.0.0.0` 与「像 localhost 的域名」都不算
    expect(是回环地址('HTTP://LOCALHOST:11434/v1')).toBe(true)
    expect(是回环地址('http://127.0.0.1:1/v1')).toBe(true)
    expect(是回环地址('http://[::1]:1/v1')).toBe(true)
    for (const 非 of [
      'http://0.0.0.0:11434/v1',
      'http://127.0.0.2:11434/v1',
      'https://api.example.com/v1',
      'http://localhost.example.com/v1',
      'http://127.0.0.1.evil.com/v1',
      'http://localhost@evil.com/v1', // userinfo 叫 localhost，host 其实是 evil.com
      'http://[::2]:11434/v1',
      'http://[2001:db8::1]:11434/v1',
    ]) {
      expect(是回环地址(非), 非).toBe(false)
    }
  })

  it('★ OpenAI 兼容请求头：Authorization 键**不出现**（不是空 Bearer）；anthropic 同样不发空 x-api-key', async () => {
    for (const baseUrl of 回环端点s) {
      const fetchMock = 假fetch()
      const client = new LlmClient({ baseUrl, apiKey: '', model: 'llama3.1' }, fetchMock)
      await client.complete([{ role: 'user', content: 'hi' }])
      const headers = 请求头(fetchMock)
      expect(Object.keys(headers).map((k) => k.toLowerCase()), baseUrl).not.toContain('authorization')
    }
    // `listModels`（GET /models）同样不许发空 Bearer（本轮真改过这一行；对抗审查点名的存活变异）
    const listMock = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ id: 'm' }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
    ) as unknown as typeof fetch
    const listClient = new LlmClient({ baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', model: 'm' }, listMock)
    await listClient.listModels()
    const listHeaders = 请求头(listMock)
    expect(Object.keys(listHeaders).map((k) => k.toLowerCase()), 'listModels 也不发空凭证').not.toContain('authorization')

    // 同一「不发空凭证」原则覆盖 anthropic 头（协议翻译不变，只是空值不出现）
    const 请求 = anthropicRequest({
      baseUrl: 'http://[::1]:1/v1', apiKey: '', model: 'claude', messages: [{ role: 'user', content: 'hi' }], stream: false,
    })
    expect('x-api-key' in 请求.headers).toBe(false)
  })
})

describe('[AC-8] 非 loopback 端点缺 key：fail loud 并点名 DALUO_LLM_API_KEY', () => {
  it('★ 缺 / 空串 / 纯空白 都抛，错误原文点名「缺 DALUO_LLM_API_KEY」', () => {
    for (const baseUrl of ['https://api.example.com/v1', 'http://0.0.0.0:11434/v1']) {
      for (const key of [undefined, '', '   ']) {
        let 错误: unknown
        try {
          loadLlmConfig({
            DALUO_LLM_BASE_URL: baseUrl,
            DALUO_LLM_MODEL: 'm',
            ...(key === undefined ? {} : { DALUO_LLM_API_KEY: key }),
          })
        } catch (error) {
          错误 = error
        }
        expect(错误, `${baseUrl} / key=${JSON.stringify(key)}`).toBeDefined()
        const 文本 = String((错误 as Error).message)
        expect(文本).toContain('DALUO_LLM_API_KEY')
        expect(文本).toContain('缺 DALUO_LLM_API_KEY')
      }
    }
  })
})

describe('[AC-9] loopback + key：放宽不等于禁用', () => {
  it('★ 给了 key 仍带 Authorization: Bearer <key>；anthropic 仍带 x-api-key', async () => {
    const fetchMock = 假fetch()
    const client = new LlmClient({ baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'sk-local', model: 'llama3.1' }, fetchMock)
    await client.complete([{ role: 'user', content: 'hi' }])
    expect(请求头(fetchMock).Authorization).toBe('Bearer sk-local')

    const 请求 = anthropicRequest({
      baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'sk-ant', model: 'claude', messages: [{ role: 'user', content: 'hi' }], stream: false,
    })
    expect(请求.headers['x-api-key']).toBe('sk-ant')
  })
})
