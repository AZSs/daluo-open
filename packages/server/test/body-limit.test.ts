import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { DEFAULT_MAX_BODY_BYTES, createRouteTable, resolveMaxBodyBytes } from '../src/routes.ts'
import { createDaluoServer, createDaluoFetch, type DaluoServerOptions } from '../src/server.ts'

/**
 * 请求体上限可配（R4；spec/web-transport.md §7）。
 *
 * 清单原话：「图片上传 5MB、归档 zip」；改前是**全局硬编码** `MAX_BODY_BYTES = 1 MiB`，
 * 四个处理器各查各的 + 适配器读 body 前再卡一刀。这里钉三件事：优先级、**适配器也认路由级**、
 * **处理器与适配器用同一个数**（载体无关 seam）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function 起服务(extra: Partial<DaluoServerOptions> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-body-'))
  dirs.push(dir)
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'OK' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch)
  const opts = { llm, cwd: dir, configHome: join(dir, 'cfg'), guardian: false, ...extra }
  const server = createDaluoServer(opts)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

/**
 * 纯 seam（不过 node:http 适配器）：**它有自己的 launch token**（每个 handle 一枚），
 * 所以 cookie 要向它自己换——不能借另一个 server 的（第一版就这么写错，回 401）。
 */
async function 起seam(extra: Partial<DaluoServerOptions> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-seam-'))
  dirs.push(dir)
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch)
  const handle = createDaluoFetch({ llm, cwd: dir, configHome: join(dir, 'cfg'), guardian: false, ...extra })
  const H = { host: '127.0.0.1' }
  const auth = await handle.fetch(new Request('http://127.0.0.1/auth', {
    method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ token: handle.launchToken }),
  }))
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { handle, H, cookie, close: () => handle.close() }
}

describe('请求体上限：纯函数（R4）', () => {
  it('★ 优先级：路由 > 全局 > 内建缺省（1 MiB，与改动前逐字相同）', () => {
    expect(DEFAULT_MAX_BODY_BYTES).toBe(1024 * 1024)
    expect(resolveMaxBodyBytes(undefined, undefined)).toBe(1024 * 1024)
    expect(resolveMaxBodyBytes(undefined, 2048)).toBe(2048)
    expect(resolveMaxBodyBytes(5 * 1024 * 1024, 2048)).toBe(5 * 1024 * 1024)
    expect(resolveMaxBodyBytes(10, undefined)).toBe(10)
  })

  it('★ 配置错误**装配期就炸**（0 / 负数 / 小数 / NaN / Infinity 都不是"正整数"）', () => {
    for (const 坏 of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => resolveMaxBodyBytes(坏, undefined), `路由级 ${坏}`).toThrow(/正整数/)
      expect(() => resolveMaxBodyBytes(undefined, 坏), `全局级 ${坏}`).toThrow(/正整数/)
    }
  })

  it('★ 路由级的坏值在**建表时**就炸（不等到第一个请求）', () => {
    expect(() => createRouteTable([{ method: 'POST', path: '/x', auth: 'any', maxBodyBytes: 0, run: () => new Response('') }]))
      .toThrow(/maxBodyBytes/)
    // 合法值不抛
    expect(() => createRouteTable([{ method: 'POST', path: '/x', auth: 'any', maxBodyBytes: 5 * 1024 * 1024, run: () => new Response('') }])).not.toThrow()
  })
})

describe('请求体上限：真 HTTP 与 seam（R4）', () => {
  const 发 = (h: { base: string; cookie: string }, path: string, body: string, init: RequestInit = {}) =>
    fetch(`${h.base}${path}`, {
      method: 'POST',
      ...init,
      headers: { 'content-type': 'application/json', cookie: h.cookie, ...(init.headers ?? {}) },
      body,
    })

  it('★ 全局可配：调小到 2 KiB 之后，`/chat` 在**适配器那层**就回 413', async () => {
    const h = await 起服务({ maxBodyBytes: 2048 })
    try {
      expect((await 发(h, '/chat', 'x'.repeat(3000))).status, '超了新上限').toBe(413)
      const 小 = await 发(h, '/chat', JSON.stringify({ prompt: 'hi' }))
      expect(小.status, '没超就正常跑').toBe(200)
    } finally {
      await h.close()
    }
  })

  it('★ 路由级覆盖：注入路由声明 4 MiB ⇒ 2 MiB 的 body **真的到得了处理器**（基座路由仍在 1 MiB 被掐）', async () => {
    let 见到的字节 = -1
    const h = await 起服务({
      routes: [
        {
          method: 'POST',
          path: '/records/:id/upload',
          auth: 'any',
          maxBodyBytes: 4 * 1024 * 1024,
          run: async (request, ctx) => {
            见到的字节 = (await request.arrayBuffer()).byteLength
            return new Response(JSON.stringify({ got: 见到的字节, limit: ctx.maxBodyBytes }), { headers: { 'content-type': 'application/json' } })
          },
        },
      ],
    })
    try {
      const 两兆 = 'y'.repeat(2 * 1024 * 1024)
      // **带上 query**：适配器问上限时用的必须是 pathname（不是 `req.url` 原文）——否则一带参数的请求
      // 就匹配不上路由、退回兜底值（这条是变异⑧逼出来的：第一版判据没带 query，于是漏了）
      const 上传 = await 发(h, '/records/42/upload?name=z.bin', 两兆)
      expect(上传.status, '路由级放大真的生效（适配器不再拿 1 MiB 掐它）').toBe(200)
      expect((await 上传.json()) as { got: number; limit: number }).toEqual({ got: 2 * 1024 * 1024, limit: 4 * 1024 * 1024 })
      expect(见到的字节, 'body 是完整的，不是被截断的').toBe(2 * 1024 * 1024)

      // 同一个服务里，**没声明**的基座路由仍在 1 MiB 被掐
      expect((await 发(h, '/chat', 'z'.repeat(1024 * 1024 + 10))).status).toBe(413)
    } finally {
      await h.close()
    }
  })

  it('★ 适配器与处理器**同一份上限**：seam 直调（不过适配器）也按全局那个数拦', async () => {
    const s = await 起seam({ maxBodyBytes: 2048 })
    try {
      const 请求 = new Request('http://127.0.0.1/chat', {
        method: 'POST',
        headers: { ...s.H, 'content-type': 'application/json', cookie: s.cookie },
        body: JSON.stringify({ prompt: 'x'.repeat(3000) }),
      })
      const 响应 = await s.handle.fetch(请求)
      expect(响应.status, '处理器侧用的是同一个解析出来的上限（不是各写常量）').toBe(413)
      expect(((await 响应.json()) as { code: string }).code).toBe('payload-too-large')
      // 对照：`maxBodyBytesFor` 报的就是这个数（同一条链）
      expect(s.handle.maxBodyBytesFor('POST', '/chat')).toBe(2048)
    } finally {
      await s.close()
    }
  })

  it('★ 全局坏值在**装配期**就炸（不是等第一个请求；变异⑨逼出来的）', async () => {
    await expect(起seam({ maxBodyBytes: 0 })).rejects.toThrow(/正整数/)
    await expect(起seam({ maxBodyBytes: -5 })).rejects.toThrow(/正整数/)
  })
})
