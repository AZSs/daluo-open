import { describe, expect, it } from 'vitest'

import { POPO_MAX_CHARS, PopoApi, PopoApiError, splitByCodePoints } from '../src/popo-api.ts'

/**
 * POPO REST 客户端（token / onceToken / send-msg 三件）：
 * ① token 缓存（同一轮不重复取）；② 发消息带 `Open-Access-Token`、超长按码点切片；
 * ③ token 过期错误码 ⇒ 作废缓存 + 强制刷新一次再重试。
 *
 * fetch 是注入的假实现——判据不连真 POPO。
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

const CONFIG = { appKey: 'ak', appSecret: 'as', apiBaseUrl: 'https://popo.test' }

describe('token 与 onceToken', () => {
  it('token 缓存：两次发送只取一次 token；header 带 accessToken', async () => {
    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.url.endsWith('/open-apis/robots/v1/token')) return json({ errcode: 0, data: { accessToken: 'tok-1', expiresIn: 7200 } })
      if (call.url.endsWith('/open-apis/robots/v1/im/send-msg')) return json({ errcode: 0 })
      return undefined
    })
    const api = new PopoApi(CONFIG, { fetchImpl, now: () => 1_000 })
    await api.sendText({ receiver: 'u1', content: 'hi' })
    await api.sendText({ receiver: 'u1', content: 'again' })
    expect(calls.filter((call) => call.url.endsWith('/token'))).toHaveLength(1)
    const sends = calls.filter((call) => call.url.endsWith('/send-msg'))
    expect(sends).toHaveLength(2)
    expect((sends[0]!.init?.headers as Record<string, string>)['Open-Access-Token']).toBe('tok-1')
  })

  it('onceToken：返回 onceToken + robotUid；缺字段则抛 PopoApiError', async () => {
    const { fetchImpl } = fakeFetch((call) => {
      if (call.url.endsWith('/token')) return json({ errcode: 0, data: { accessToken: 'tok' } })
      if (call.url.endsWith('/onceToken/get')) return json({ errcode: 0, data: { onceToken: 'once', robotUid: 'r-1' } })
      return undefined
    })
    const api = new PopoApi(CONFIG, { fetchImpl, now: () => 0 })
    expect(await api.getOnceToken()).toEqual({ onceToken: 'once', robotUid: 'r-1' })

    const { fetchImpl: 空 } = fakeFetch((call) => {
      if (call.url.endsWith('/token')) return json({ errcode: 0, data: { accessToken: 'tok' } })
      return json({ errcode: 0, data: {} })
    })
    await expect(new PopoApi(CONFIG, { fetchImpl: 空, now: () => 0 }).getOnceToken()).rejects.toThrow(PopoApiError)
  })

  it('token 过期错误码 ⇒ 作废缓存并强制刷新后重试（第二次成功）', async () => {
    let token = 0
    let send = 0
    const { fetchImpl, calls } = fakeFetch((call) => {
      if (call.url.endsWith('/token')) {
        token += 1
        return json({ errcode: 0, data: { accessToken: `tok-${String(token)}` } })
      }
      if (call.url.endsWith('/send-msg')) {
        send += 1
        return send === 1 ? json({ errcode: 40003, errmsg: 'token 过期' }) : json({ errcode: 0 })
      }
      return undefined
    })
    const api = new PopoApi(CONFIG, { fetchImpl, now: () => 0 })
    await api.sendText({ receiver: 'u1', content: 'hi' })
    expect(token).toBe(2)
    const sends = calls.filter((call) => call.url.endsWith('/send-msg'))
    expect((sends[1]!.init?.headers as Record<string, string>)['Open-Access-Token']).toBe('tok-2')
  })
})

describe('发送', () => {
  it('超长按码点切片（每片 ≤ POPO_MAX_CHARS；emoji 不被切成两半）', () => {
    expect(POPO_MAX_CHARS).toBe(3000)
    expect(splitByCodePoints('abcd', 2)).toEqual(['ab', 'cd'])
    const 表情 = '😀😀😀'
    expect(splitByCodePoints(表情, 2)).toEqual(['😀😀', '😀'])
    expect(splitByCodePoints('', 2)).toEqual([])
  })

  it('未配置凭据：直接抛（不发请求）；缺 receiver 也抛', async () => {
    const api = new PopoApi({ appKey: '', appSecret: '', apiBaseUrl: 'https://popo.test' }, { fetchImpl: fetch })
    await expect(api.getAccessToken()).rejects.toThrow(/未配置/)
    await expect(api.sendText({ receiver: '', content: 'x' })).rejects.toThrow(/receiver/)
  })
})
