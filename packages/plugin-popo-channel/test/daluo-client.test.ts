import { describe, expect, it } from 'vitest'

import { DaluoChatError, DaluoClient } from '../src/daluo-client.ts'

/**
 * 大罗 `/chat` 客户端（进程外桥的出口）：
 * ① 第一次不带 `logFile`、之后原样传回（会话续跑）；② 配了 token 才带 `Authorization: Bearer`；
 * ③ 非 2xx / 缺 `logFile` / 网络失败都抛**带原因**的 `DaluoChatError`（桥要把它回给用户）。
 */

interface Call {
  url: string
  init: RequestInit | undefined
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function fakeFetch(route: (call: Call) => Response | undefined): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const call = { url: String(input), init }
    calls.push(call)
    const response = route(call)
    if (response === undefined) throw new Error(`未预期的请求：${call.url}`)
    return response
  }) as typeof fetch
  return { fetchImpl, calls }
}

describe('chat', () => {
  it('首次不带 logFile；返回 reply + logFile；第二次把 logFile 传回', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ reply: '第一轮', logFile: 's-1.jsonl' }))
    const client = new DaluoClient({ baseUrl: 'http://127.0.0.1:3000/', fetchImpl })
    const first = await client.chat('你好')
    expect(first).toEqual({ reply: '第一轮', logFile: 's-1.jsonl' })
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ prompt: '你好' })
    expect(calls[0]!.url).toBe('http://127.0.0.1:3000/chat')

    await client.chat('继续', 's-1.jsonl')
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({ prompt: '继续', logFile: 's-1.jsonl' })
  })

  it('token 非空才带 Bearer；本机免 token 模式不带 Authorization', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ reply: '', logFile: 's.jsonl' }))
    await new DaluoClient({ baseUrl: 'http://x', fetchImpl, token: 't-1' }).chat('a')
    await new DaluoClient({ baseUrl: 'http://x', fetchImpl }).chat('a')
    const h1 = calls[0]!.init?.headers as Record<string, string>
    const h2 = calls[1]!.init?.headers as Record<string, string>
    expect(h1.authorization).toBe('Bearer t-1')
    expect(h2.authorization).toBeUndefined()
  })

  it('非 2xx / 缺 logFile / 网络失败都抛带原因的 DaluoChatError', async () => {
    const 拒绝 = fakeFetch(() => json({ error: '服务端拒了' }, 500))
    await expect(new DaluoClient({ baseUrl: 'http://x', fetchImpl: 拒绝.fetchImpl }).chat('a')).rejects.toThrow(/服务端拒了/)

    const 缺文件 = fakeFetch(() => json({ reply: 'hi' }))
    await expect(new DaluoClient({ baseUrl: 'http://x', fetchImpl: 缺文件.fetchImpl }).chat('a')).rejects.toThrow(/logFile/)

    const 断网 = (async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    const error = await new DaluoClient({ baseUrl: 'http://x', fetchImpl: 断网 }).chat('a').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DaluoChatError)
    expect(String(error)).toContain('连不上大罗服务')
    expect(String(error)).toContain('ECONNREFUSED')
  })
})
