import { describe, expect, it } from 'vitest'

import { 创建飞书发送器, 单条上限字节, 切片, 飞书发送错误 } from '../src/sender.ts'

/** 发送面：租户 token 缓存 + 发消息（全用注入 fetch，不碰网络）。 */

const 假fetch = (处理: (url: string, init: RequestInit) => unknown) => {
  const 记录: { url: string; init: RequestInit }[] = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    记录.push({ url: String(url), init: init ?? {} })
    const 体 = 处理(String(url), init ?? {})
    return new Response(JSON.stringify(体), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { fetchImpl, 记录 }
}

describe('飞书发送器', () => {
  it('★ token 只换一次（缓存复用），两次发送共 3 次请求', async () => {
    let tokenCalls = 0
    const 假 = 假fetch((url) => {
      if (url.includes('tenant_access_token')) {
        tokenCalls++
        return { code: 0, tenant_access_token: 't-1', expire: 7200 }
      }
      return { code: 0 }
    })
    const 发送 = 创建飞书发送器({ appId: 'cli_x', appSecret: 's', fetchImpl: 假.fetchImpl, 现在: () => 1000 })
    await 发送.send({ conversationId: 'oc_1', text: '一' })
    await 发送.send({ conversationId: 'oc_1', text: '二' })
    expect(tokenCalls).toBe(1)
    expect(假.记录).toHaveLength(3)
    // 协议四要素：method / token 请求体 / 消息 URL 查询参数
    expect(假.记录[0]!.init.method).toBe('POST')
    expect(JSON.parse(String(假.记录[0]!.init.body))).toEqual({ app_id: 'cli_x', app_secret: 's' })
    expect(假.记录[1]!.url).toContain('receive_id_type=chat_id')
    expect(假.记录[1]!.init.method).toBe('POST')
    const 发消息 = 假.记录.filter((r) => r.url.includes('/im/v1/messages'))
    expect(发消息).toHaveLength(2)
    expect((发消息[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer t-1')
    expect(JSON.parse(String(发消息[0]!.init.body))).toEqual({ receive_id: 'oc_1', msg_type: 'text', content: JSON.stringify({ text: '一' }) })
  })

  it('★ token 过期后重取', async () => {
    let now = 0
    let n = 0
    const 假 = 假fetch((url) => {
      if (url.includes('tenant_access_token')) return { code: 0, tenant_access_token: `t-${String(++n)}`, expire: 3600 }
      return { code: 0 }
    })
    const 发送 = 创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl: 假.fetchImpl, 现在: () => now })
    await 发送.send({ conversationId: 'c', text: 'x' })
    now = 3600 * 1000     // 跨过过期点
    await 发送.send({ conversationId: 'c', text: 'y' })
    expect(假.记录.filter((r) => r.url.includes('tenant_access_token'))).toHaveLength(2)
  })

  it('★ 发消息报 token 失效（99991663）⇒ 抛错且下一次发送重新换 token', async () => {
    let n = 0
    let 首次消息 = true
    const 假 = 假fetch((url) => {
      if (url.includes('tenant_access_token')) return { code: 0, tenant_access_token: `t-${String(++n)}`, expire: 7200 }
      if (首次消息) {
        首次消息 = false
        return { code: 99991663, msg: 'invalid access token' }
      }
      return { code: 0 }
    })
    const 发送 = 创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl: 假.fetchImpl, 段间隔Ms: 0 })
    await expect(发送.send({ conversationId: 'c', text: 'x' })).rejects.toThrow(/99991663/)
    await 发送.send({ conversationId: 'c', text: 'y' })
    // 第二次发送重新换了一次 token（共 2 次），且用的是新 token
    const token请求 = 假.记录.filter((r) => r.url.includes('tenant_access_token'))
    expect(token请求).toHaveLength(2)
    const 第二条 = 假.记录.filter((r) => r.url.includes('/im/v1/messages'))[1]!
    expect((第二条.init.headers as Record<string, string>).authorization).toBe('Bearer t-2')
  })

  it('空文本不发（空串不占一次投递）；错误码带 msg 抛出', async () => {
    const 假 = 假fetch(() => ({ code: 0, tenant_access_token: 't', expire: 7200 }))
    const 发送 = 创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl: 假.fetchImpl })
    await expect(发送.send({ conversationId: 'c', text: '' })).rejects.toThrow(/空/)
    const 坏 = 假fetch((url) => (url.includes('token') ? { code: 0, tenant_access_token: 't', expire: 7200 } : { code: 230025, msg: 'content too large' }))
    await expect(创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl: 坏.fetchImpl }).send({ conversationId: 'c', text: 'x' })).rejects.toThrow(/230025/)
    await expect(创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl: 坏.fetchImpl }).send({ conversationId: 'c', text: 'x' })).rejects.toBeInstanceOf(飞书发送错误)
  })

  it('非 2xx（HTTP 层失败）也抛，且带状态码', async () => {
    const 假 = (async (url: string | URL | Request) =>
      String(url).includes('tenant_access_token')
        ? new Response(JSON.stringify({ code: 0, tenant_access_token: 't', expire: 7200 }), { status: 200 })
        : new Response('boom', { status: 500 })) as unknown as typeof fetch
    await expect(创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl: 假 }).send({ conversationId: 'c', text: 'x' })).rejects.toThrow(/500/)
  })

  it('★ 超长文本按 UTF-8 字节切、不切坏多字节字符', () => {
    const 长 = 'ü'.repeat(80_000)  // 160000 字节 > 上限
    const 片 = 切片(长)
    expect(片.length).toBeGreaterThan(1)
    for (const 段 of 片) expect(Buffer.byteLength(段, 'utf8')).toBeLessThanOrEqual(单条上限字节)
    expect(片.join('')).toBe(长)
  })
})
