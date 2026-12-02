import { describe, expect, it } from 'vitest'

import { 大罗调用错误, 大罗客户端 } from '../src/daluo-client.ts'

/** `/chat` 客户端：形状取自 chat-routes 的响应（reply / logFile / interrupted / deniedWithoutChannel）。 */

const 假fetch = (response: { status?: number; body: string }): { fetchImpl: typeof fetch; 收到: { url: string; init: RequestInit }[] } => {
  const 收到: { url: string; init: RequestInit }[] = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    收到.push({ url: String(url), init: init ?? {} })
    const status = response.status ?? 200
    return new Response(response.body, { status, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetchImpl, 收到 }
}

describe('大罗 /chat 客户端', () => {
  it('正常回合：带上 prompt 与 logFile，解析出 reply / logFile / 审批计数', async () => {
    const 假 = 假fetch({ body: JSON.stringify({ reply: '好了', logFile: 's-1.jsonl', deniedWithoutChannel: 2 }) })
    const 客户端 = new 大罗客户端({ baseUrl: 'http://127.0.0.1:3000/', token: 't', fetchImpl: 假.fetchImpl })
    const r = await 客户端.跑一轮('跑 check', 's-0.jsonl')
    expect(r).toEqual({ reply: '好了', logFile: 's-1.jsonl', deniedWithoutChannel: 2, interrupted: false })
    expect(假.收到[0]!.url).toBe('http://127.0.0.1:3000/chat')
    expect((假.收到[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer t')
    expect(JSON.parse(String(假.收到[0]!.init.body))).toEqual({
      prompt: '跑 check',
      logFile: 's-0.jsonl',
      // IM 渠道没有审批 UI：必须带这个标记，否则服务端会挂 5 分钟等一个不会来的回答
      noApprovalChannel: true,
    })
  })

  it('没有 deniedWithoutChannel 字段 ⇒ 0（缺省不出现 = 零行为变化）', async () => {
    const 假 = 假fetch({ body: JSON.stringify({ reply: 'x', logFile: 's.jsonl' }) })
    const r = await new 大罗客户端({ baseUrl: 'http://h', fetchImpl: 假.fetchImpl }).跑一轮('x')
    expect(r.deniedWithoutChannel).toBe(0)
  })

  it('非 2xx ⇒ 抛大罗调用错误并带上服务端 error 文案', async () => {
    const 假 = 假fetch({ status: 409, body: JSON.stringify({ error: '写者忙' }) })
    const 客户端 = new 大罗客户端({ baseUrl: 'http://h', fetchImpl: 假.fetchImpl })
    await expect(客户端.跑一轮('x')).rejects.toThrow(/写者忙/)
    await expect(客户端.跑一轮('x')).rejects.toBeInstanceOf(大罗调用错误)
  })

  it('缺 logFile ⇒ 抛（续跑会断，不能假装成功）', async () => {
    const 假 = 假fetch({ body: JSON.stringify({ reply: 'x' }) })
    await expect(new 大罗客户端({ baseUrl: 'http://h', fetchImpl: 假.fetchImpl }).跑一轮('x')).rejects.toThrow(/logFile/)
  })

  it('空 prompt / 连不上 ⇒ 明确错误', async () => {
    const 假 = 假fetch({ body: '{}' })
    await expect(new 大罗客户端({ baseUrl: 'http://h', fetchImpl: 假.fetchImpl }).跑一轮('  ')).rejects.toThrow(/prompt/)
    const 断网 = (async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch
    await expect(new 大罗客户端({ baseUrl: 'http://h', fetchImpl: 断网 }).跑一轮('x')).rejects.toThrow(/连不上大罗服务/)
  })
})
