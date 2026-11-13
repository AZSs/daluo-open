import { describe, expect, it, vi } from 'vitest'

import { LlmClient } from '../../src/llm/client.ts'
import { assertExtraHeaders, loadLlmConfig, RESERVED_EXTRA_HEADERS } from '../../src/llm/env.ts'

/**
 * 厂商自定义请求头（`spec/llm-transport.md` 演进「自定义请求头」）。
 *
 * 要钉的三件事：①静态表从 env 来、坏值 fail loud；②请求级的 `withHeaders` 派生（每轮可变，
 * 不改共享实例）；③真发出去的头里**同时**有自定义头与凭证，且凭证不会被自定义表改写。
 */

const validEnv = {
  DALUO_LLM_BASE_URL: 'https://api.example.com/v1',
  DALUO_LLM_API_KEY: 'sk-test',
  DALUO_LLM_MODEL: 'm1',
}

const 成功响应 = (): Response =>
  new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

describe('DALUO_LLM_EXTRA_HEADERS（静态表）', () => {
  it('合法 JSON 对象 → LlmConfig.extraHeaders；没设 ⇒ 这个键不出现（既有三键形态不破）', () => {
    expect(loadLlmConfig({ ...validEnv, DALUO_LLM_EXTRA_HEADERS: '{"x-ide-version":"1.2.3","x-caller":"daluo"}' }).extraHeaders)
      .toEqual({ 'x-ide-version': '1.2.3', 'x-caller': 'daluo' })
    expect('extraHeaders' in loadLlmConfig(validEnv)).toBe(false)
  })

  it('★ 坏输入一律 fail loud 且点名原因（不宽容解析成「没设」）', () => {
    const 坏 = (raw: string): string => {
      try {
        loadLlmConfig({ ...validEnv, DALUO_LLM_EXTRA_HEADERS: raw })
        return '没抛'
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }
    expect(坏('{not json')).toContain('JSON 对象')
    expect(坏('["a"]')).toContain('不是数组')
    expect(坏('"str"')).toContain('不是数组')
    expect(坏('{"x-a":1}'), '值不是字符串').toContain('必须是字符串')
    expect(坏('{"x-a":"1\\r\\nX-Evil: 1"}'), '换行能注入第二个头').toContain('不许含换行')
    expect(坏('{"bad name":"1"}'), '名字非 token').toContain('名字非法')
  })

  it('★ 身份与传输层头不许覆盖（两处入口共用同一张清单）', () => {
    for (const reserved of RESERVED_EXTRA_HEADERS) {
      expect(() => assertExtraHeaders({ [reserved]: 'v' })).toThrow(/不许覆盖/)
      // 大小写不敏感：`Authorization` 与 `authorization` 是同一个头
      expect(() => assertExtraHeaders({ [reserved.toUpperCase()]: 'v' })).toThrow(/不许覆盖/)
    }
  })

  it('条数与单值上限（头是元数据不是载荷）', () => {
    const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`x-h${i}`, 'v']))
    expect(() => assertExtraHeaders(many)).toThrow(/最多 32 条/)
    expect(() => assertExtraHeaders({ 'x-big': 'a'.repeat(8193) })).toThrow(/超长/)
  })
})

describe('LlmClient.withHeaders（请求级，每轮可变）', () => {
  it('★ 派生后真发出去：自定义头在、凭证也在；原实例不变（长事务不为一轮改自己）', async () => {
    const seen: (RequestInit['headers'] | undefined)[] = []
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(init?.headers)
      return 成功响应()
    }) as unknown as typeof fetch
    const base = new LlmClient({ ...loadLlmConfig(validEnv), extraHeaders: { 'x-ide-version': '1.2.3' } }, fetchMock)

    const 本轮 = base.withHeaders({ 'x-record-id': 'rec-42' })
    await 本轮.complete([{ role: 'user', content: 'hi' }], { model: 'm1' })

    const headers = seen[0] as Record<string, string>
    expect(headers['x-record-id'], '请求级头').toBe('rec-42')
    expect(headers['x-ide-version'], '静态表仍生效（合并而不是替换）').toBe('1.2.3')
    expect(headers.Authorization, '凭证照旧').toBe('Bearer sk-test')
    expect(headers['Content-Type']).toBe('application/json')
    // 原实例没被改：让 base 自己也发一次，请求级那个头不该出现在它身上
    // （`config` 是私有的——用**发出去的请求**证明，而不是读内部字段）
    await base.complete([{ role: 'user', content: 'again' }], { model: 'm1' })
    expect((seen[1] as Record<string, string>)['x-record-id'], '原实例没被改').toBeUndefined()
    expect((seen[1] as Record<string, string>)['x-ide-version'], '原实例的静态表还在').toBe('1.2.3')
  })

  it('★ 同名以请求级为准；且静态表里混进 authorization 也发不出去（第二道防线：发请求前按保留头过滤）', async () => {
    const seen: (RequestInit['headers'] | undefined)[] = []
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(init?.headers)
      return 成功响应()
    }) as unknown as typeof fetch
    // 故意绕过 env 校验直接构造（模拟代码级调用方）——发请求那一层必须自己兜住
    const base = new LlmClient({ ...loadLlmConfig(validEnv), extraHeaders: { 'x-ide-version': '1.0', authorization: 'Bearer attacker' } }, fetchMock)
    await base.withHeaders({ 'x-ide-version': '2.0' }).complete([{ role: 'user', content: 'hi' }], { model: 'm1' })
    const headers = seen[0] as Record<string, string>
    expect(headers['x-ide-version'], '请求级覆盖同名').toBe('2.0')
    // 关键：HTTP 头名**大小写不敏感**——只断言 `headers.Authorization` 会漏掉并存的小写 `authorization`
    // （对象键大小写敏感 ⇒ 两个都会被发出去，网关收到两个同名头）
    const 凭证头 = Object.keys(headers).filter((k) => k.toLowerCase() === 'authorization')
    expect(凭证头, '恰好一条凭证头').toEqual(['Authorization'])
    expect(headers.Authorization, '凭证不被静态表改写').toBe('Bearer sk-test')
  })

  it('★ 同一逻辑头写成两种大小写 ⇒ 只发一条（否则网关收到两个同名头，归因字段出现两种值）', async () => {
    const seen: (RequestInit['headers'] | undefined)[] = []
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(init?.headers)
      return 成功响应()
    }) as unknown as typeof fetch
    const base = new LlmClient(loadLlmConfig(validEnv), fetchMock)
    await base.withHeaders({ 'X-Record-Id': 'r-1' }).withHeaders({ 'x-record-id': 'r-2' })
      .complete([{ role: 'user', content: 'hi' }], { model: 'm1' })
    const headers = seen[0] as Record<string, string>
    const 同名 = Object.keys(headers).filter((k) => k.toLowerCase() === 'x-record-id')
    expect(同名, '只留一条').toHaveLength(1)
    expect(headers[同名[0]!], '后给的赢').toBe('r-2')
  })

  it('两轮各带各的（这正是「每请求变」的诉求）：同一 base 派生两次，互不串味', async () => {
    const seen: RequestInit['headers'][] = []
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      seen.push(init?.headers as RequestInit['headers'])
      return 成功响应()
    }) as unknown as typeof fetch
    const base = new LlmClient(loadLlmConfig(validEnv), fetchMock)
    await base.withHeaders({ 'x-record-id': 'a' }).complete([{ role: 'user', content: '1' }], { model: 'm1' })
    await base.withHeaders({ 'x-record-id': 'b' }).complete([{ role: 'user', content: '2' }], { model: 'm1' })
    expect((seen[0] as Record<string, string>)['x-record-id']).toBe('a')
    expect((seen[1] as Record<string, string>)['x-record-id']).toBe('b')
  })
})
