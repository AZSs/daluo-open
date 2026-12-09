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

  it('★ #152 12 个并发 send 共享一次 token 刷新（single-flight）', async () => {
    let tokenCalls = 0
    let messageCalls = 0
    let 放行token!: () => void
    let 已开始token!: () => void
    const tokenGate = new Promise<void>((r) => { 放行token = r })
    const tokenStarted = new Promise<void>((r) => { 已开始token = r })
    const fetchImpl = (async (url: string | URL | Request) => {
      if (String(url).includes('tenant_access_token')) {
        tokenCalls++
        已开始token()
        await tokenGate
        return new Response(JSON.stringify({ code: 0, tenant_access_token: 't-shared', expire: 7200 }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      messageCalls++
      return new Response(JSON.stringify({ code: 0 }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const 发送 = 创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl, 段间隔Ms: 0 })
    const ps = Array.from({ length: 12 }, (_, i) => 发送.send({ conversationId: 'c', text: `x${String(i)}` }))
    await tokenStarted
    expect(tokenCalls, 'token 响应未返回前，后续发送必须等同一个 in-flight 刷新').toBe(1)
    放行token()
    await Promise.all(ps)
    expect(tokenCalls, '12 条消息只换一次 token').toBe(1)
    expect(messageCalls, '12 条消息都发出去').toBe(12)
  })

  it('★ #152 token 刷新失败不缓存：并发共享一次失败，下一次重试成功', async () => {
    let tokenCalls = 0
    let messageCalls = 0
    const fetchImpl = (async (url: string | URL | Request) => {
      if (String(url).includes('tenant_access_token')) {
        tokenCalls++
        return new Response(JSON.stringify(tokenCalls === 1 ? { code: 99991663, msg: 'rate limited' } : { code: 0, tenant_access_token: 't-ok', expire: 7200 }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      messageCalls++
      return new Response(JSON.stringify({ code: 0 }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const 发送 = 创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl, 段间隔Ms: 0 })
    const rs = await Promise.allSettled([发送.send({ conversationId: 'c', text: 'a' }), 发送.send({ conversationId: 'c', text: 'b' })])
    expect(rs.every((r) => r.status === 'rejected')).toBe(true)
    expect(tokenCalls, '并发失败共享同一次刷新').toBe(1)
    expect(messageCalls).toBe(0)
    await 发送.send({ conversationId: 'c', text: 'c' })
    expect(tokenCalls, '失败不被缓存，下一次重取').toBe(2)
    expect(messageCalls).toBe(1)
  })

  it('★ #152 旧 token 的迟到 99991663 不刷新掉新 token', async () => {
    let now = 0
    let tokenCalls = 0
    let messageCalls = 0
    let 放行首条!: () => void
    let 首条已到!: () => void
    const 首条门 = new Promise<void>((r) => { 放行首条 = r })
    const 首条到达 = new Promise<void>((r) => { 首条已到 = r })
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('tenant_access_token')) {
        tokenCalls++
        return new Response(JSON.stringify({ code: 0, tenant_access_token: `t-${String(tokenCalls)}`, expire: 3600 }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      messageCalls++
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization
      if (auth === 'Bearer t-1') {
        首条已到()
        await 首条门
        return new Response(JSON.stringify({ code: 99991663, msg: 'invalid access token' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ code: 0 }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const 发送 = 创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl, 现在: () => now, 段间隔Ms: 0 })
    const 首条 = 发送.send({ conversationId: 'c', text: 'a' }).catch((e: unknown) => e)
    await 首条到达
    now = 3600 * 1000 // t-1 过期，触发刷新到 t-2
    await 发送.send({ conversationId: 'c', text: 'b' })
    expect(tokenCalls).toBe(2)
    放行首条()
    expect(String(await 首条)).toContain('99991663')
    await 发送.send({ conversationId: 'c', text: 'c' })
    expect(tokenCalls, '旧 token 的迟到失败不得清掉 t-2').toBe(2)
    expect(messageCalls).toBe(3)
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

  it('★ #154 单个字形簇超过单条上限 ⇒ 显式失败，不发出超大段/不取 token', async () => {
    const 巨型簇 = 'a' + '\u0301'.repeat(80_000) // 一个 grapheme，序列化后约 160KB
    expect(() => 切片(巨型簇)).toThrow(飞书发送错误)
    expect(() => 切片(巨型簇)).toThrow(/单个字形簇超长/)
    // 边界簇：请求体约 149463B，已超 149000 但远小于 155000——防「把阈值放宽 6KB」的变异
    const 边界簇 = 'a' + '\u0301'.repeat(74_700)
    expect(() => 切片(边界簇)).toThrow(/单个字形簇超长/)
    // 前面已有长文本时，内嵌巨型簇也必须整段预计算并失败，不能先把前缀发出去
    expect(() => 切片('x'.repeat(160_000) + 巨型簇)).toThrow(/单个字形簇超长/)
    const 假 = 假fetch(() => ({ code: 0, tenant_access_token: 't', expire: 7200 }))
    const 发送 = 创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl: 假.fetchImpl })
    await expect(发送.send({ conversationId: 'c', text: 巨型簇 })).rejects.toBeInstanceOf(飞书发送错误)
    expect(假.记录, '不可安全切分时必须在取 token / 发请求之前失败').toHaveLength(0)
  })

  it('★ #154 按最终 HTTP body 计费：引号/反斜杠密集文本每段都不超上限', async () => {
    const 文本 = '"\\'.repeat(40_000)
    const 片 = 切片(文本, 'oc_123')
    expect(片.length).toBeGreaterThan(1)
    for (const 段 of 片) {
      const body = JSON.stringify({ receive_id: 'oc_123', msg_type: 'text', content: JSON.stringify({ text: 段 }) })
      expect(Buffer.byteLength(body, 'utf8')).toBeLessThanOrEqual(单条上限字节)
    }
    expect(片.join('')).toBe(文本)
    const 假 = 假fetch(() => ({ code: 0, tenant_access_token: 't', expire: 7200 }))
    await 创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl: 假.fetchImpl, 段间隔Ms: 0 })
      .send({ conversationId: 'oc_123', text: 文本 })
    const 消息体 = 假.记录.filter((r) => r.url.includes('/im/v1/messages'))
    expect(消息体.length).toBe(片.length)
    for (const r of 消息体) expect(Buffer.byteLength(String(r.init.body), 'utf8')).toBeLessThanOrEqual(单条上限字节)
  })

  it('★ 多段发送中途失败 ⇒ 错误写明已发 N/M 段（不假装整条成功）', async () => {
    let 消息序号 = 0
    const 文本 = 'ü'.repeat(80_000)
    const 片数 = 切片(文本, 'c').length
    expect(片数).toBeGreaterThan(1)
    const 假 = 假fetch((url) => {
      if (url.includes('tenant_access_token')) return { code: 0, tenant_access_token: 't', expire: 7200 }
      消息序号 += 1
      return 消息序号 === 1 ? { code: 0 } : { code: 230025, msg: 'content too large' }
    })
    await expect(创建飞书发送器({ appId: 'a', appSecret: 's', fetchImpl: 假.fetchImpl, 段间隔Ms: 0 }).send({ conversationId: 'c', text: 文本 }))
      .rejects.toThrow(new RegExp(`已发出 1/${String(片数)} 段`))
  })

  it('★ 超长文本按 UTF-8 字节切、不切坏多字节字符', () => {
    const 长 = 'ü'.repeat(80_000)  // 160000 字节 > 上限
    const 片 = 切片(长)
    expect(片.length).toBeGreaterThan(1)
    for (const 段 of 片) expect(Buffer.byteLength(段, 'utf8')).toBeLessThanOrEqual(单条上限字节)
    expect(片.join('')).toBe(长)
  })
})
