import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '@daluo/server'

import { 取会话cookie, 造远程Host, 换cookie, 等就绪, 隧道参数 } from '../src/remote-host.ts'

/**
 * **[AC-46] 远程 host（`D-19`）**：远端跑完整 server，本地只是客户端。
 *
 * 这里**不真连 ssh**（环境里没有远端）：用一个**本地 daluo server** 当"隧道对面"，
 * 真走 `/auth` 换 cookie、真带 cookie 发请求 —— 这一半（认证链）是 D 最容易坏的地方；
 * ssh 的那一半（argv 形状）由纯函数判据钉住。
 */
describe('[AC-46] 远程 host：ssh 参数与认证链', () => {
  it('★ ssh 参数：`-N` + `ExitOnForwardFailure` + **只绑回环**（否则同网段都能连）', () => {
    const 参 = 隧道参数({ 目标: 'me@box', 远端端口: 3901, 令牌: 't', 本地端口: 5099 })
    expect(参[0]).toBe('-N')
    expect(参).toContain('ExitOnForwardFailure=yes')
    const L = 参[参.indexOf('-L') + 1]
    expect(L, '★ 必须 127.0.0.1 前缀（不能绑 0.0.0.0）').toBe('127.0.0.1:5099:127.0.0.1:3901')
    expect(参[参.length - 1]).toBe('me@box')
  })

  it('★ 额外参数（`-i` / `-p`）排在目标之前', () => {
    const 参 = 隧道参数({ 目标: 'me@box', 远端端口: 3901, 令牌: 't', 本地端口: 5099, 额外参数: ['-i', '/k', '-p', '2222'] })
    expect(参.indexOf('-i')).toBeLessThan(参.indexOf('me@box'))
  })

  it('★ cookie 取第一段（`name=value`，丢掉属性）', () => {
    expect(取会话cookie('daluo_session=abc123; Path=/; HttpOnly')).toBe('daluo_session=abc123')
    expect(取会话cookie(null)).toBeNull()
    expect(取会话cookie('  ')).toBeNull()
  })

  it('★ 真跑：对**真 server** 换 cookie 并带 cookie 取到 `/workspaces`（错误 token ⇒ 明说）', async () => {
    const h = createDaluoServer({ llm: new LlmClient({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', model: 'm' }), cwd: process.cwd() })
    await new Promise<void>((r) => h.listen(0, '127.0.0.1', r))
    const 端口 = (h.address() as AddressInfo).port
    const 假隧道 = { kill: () => true } as unknown as ChildProcess
    try {
      // 「隧道对面」就是这个真 server：等就绪/换 cookie 都走默认实现（不注入）
      const 远端 = await 造远程Host({
        配置: { 目标: 'me@box', 远端端口: 端口, 令牌: h.launchToken, 本地端口: 端口 },
        起进程: () => 假隧道,
      })
      const r = await 远端.fetch(new Request('http://127.0.0.1/workspaces'))
      expect(r.status, '★ 带 cookie 的请求必须通过认证（不是 401）').toBe(200)
      const 体 = (await r.json()) as { active?: string }
      expect(体.active, '★ 读到的必须是远端那份工作区根').toBe(process.cwd())
      await 远端.dispose()

      // 错 token ⇒ fail loud，且把隧道收掉（不能留一个挂着不用的 ssh）
      await expect(造远程Host({
        配置: { 目标: 'me@box', 远端端口: 端口, 令牌: '错的token', 本地端口: 端口 },
        起进程: () => 假隧道,
      })).rejects.toThrow(/token/u)
    } finally {
      await new Promise<void>((r) => { h.close(() => { r() }) })
    }
  })
})

/**
 * **[AC-51] 本地端口必须是我们自己挑的确定值（`U-19` 自查）**：
 * `-L 127.0.0.1:0:...` 由 ssh 挑端口，但**ssh 不回报它挑了哪个** ⇒ 客户端会去连一个不存在的地址。
 */
describe('[AC-51] 隧道端口：自己挑，不交给 ssh', () => {
  it('★ `挑本地端口` 给出一个真实可绑的端口（>0，且不是 0）', async () => {
    const { 挑本地端口 } = await import('../src/remote-host.ts')
    const 端口 = await 挑本地端口()
    expect(端口).toBeGreaterThan(1024)
    expect(端口).toBeLessThan(65536)
  })

  it('★ 不给本地端口 ⇒ `造远程Host` 自己挑（隧道参数里不是 `:0:`）', async () => {
    const { 造远程Host } = await import('../src/remote-host.ts')
    const 收到: string[][] = []
    let 端口 = 0
    // 「隧道对面」用一个真 server，省掉真 ssh
    const { createDaluoServer } = await import('@daluo/server')
    const { LlmClient } = await import('@daluo/core')
    const h = createDaluoServer({ llm: new LlmClient({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', model: 'm' }), cwd: process.cwd() })
    await new Promise<void>((r) => h.listen(0, '127.0.0.1', r))
    const 远端端口 = ((h.address() as { port: number }).port)
    try {
      await 造远程Host({
        配置: { 目标: 'me@box', 远端端口, 令牌: h.launchToken },
        起进程: (_cmd, args) => { 收到.push([...args]); return { kill: () => true } as never },
        // 端口由被测函数自己挑，但隧道对面得是真 server ⇒ 这里把「挑出来的端口」接回真 server
        等就绪: async (本地源) => { 端口 = Number(new URL(本地源).port); await fetch(`http://127.0.0.1:${String(远端端口)}/health`) },
        换cookie: async () => 'stub=1',
      })
      const L = 收到[0]?.[收到[0].indexOf('-L') + 1] ?? ''
      expect(L).not.toContain(':0:')
      expect(端口).toBeGreaterThan(0)
    } finally {
      await new Promise<void>((r) => { h.close(() => { r() }) })
    }
  })
})

/**
 * `V-09` AC-6：**远端 host 转发请求体必须按字节**。
 *
 * 缺陷对象（对抗审查 P2）：原实现用 `request.text()` 读体再转发，图片/octet-stream 会被当 UTF-8 文本
 * 解码（非法字节变 U+FFFD）⇒ 字节损坏。V-09 让远端拖入都走上传后，上传成了主路径。
 */
describe('[AC-6] 远端 host：二进制上传按字节转发', () => {
  it('★ 图片/octet-stream 的 body 字节与 content-type 原样到达远端', async () => {
    const 原始 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10, 0x80, 0xc3, 0x28])
    let 收到: { 字节: Uint8Array; contentType: string | null; cookie: string | null } | undefined
    const 转发fetch = (async (input: string | URL | Request): Promise<Response> => {
      const 请求 = input as Request
      收到 = {
        字节: new Uint8Array(await 请求.arrayBuffer()),
        contentType: 请求.headers.get('content-type'),
        cookie: 请求.headers.get('cookie'),
      }
      return new Response('ok')
    }) as typeof fetch

    const 远端 = await 造远程Host({
      配置: { 目标: 'me@box', 远端端口: 3901, 令牌: 't', 本地端口: 5099 },
      起进程: () => ({ kill: () => true }) as unknown as ChildProcess,
      等就绪: async () => undefined,
      换cookie: async () => 'daluo_session=x',
      转发fetch,
    })
    try {
      const r = await 远端.fetch(new Request('http://127.0.0.1/upload', {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: 原始,
      }))
      expect(r.status).toBe(200)
      expect(收到!.contentType, 'content-type 原样保留').toBe('application/octet-stream')
      expect(收到!.cookie, '认证 cookie 仍带上').toBe('daluo_session=x')
      expect([...收到!.字节], '字节逐一相同（不是文本解码后的替换字符）').toEqual([...原始])
    } finally {
      await 远端.dispose()
    }
  })
})


describe('[AC-46] 就绪探测必须尊重总截止时间（GitHub #121）', () => {
  it('★ /health 接受连接但永不响应 ⇒ 短预算内失败，且 SIGKILL 隧道子进程', async () => {
    const server = createServer((_request, _response) => {
      // 故意不响应：模拟半开隧道（TCP 通、HTTP 永不回）
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as AddressInfo).port
    let killed: NodeJS.Signals | undefined
    const 起点 = Date.now()
    try {
      const 挂起 = 造远程Host({
        配置: { 目标: 'fake-ssh', 远端端口: 1, 本地端口: port, 令牌: 'test' },
        起进程: () => ({ kill: (signal?: NodeJS.Signals) => { killed = signal; return true } }) as unknown as ChildProcess,
        就绪超时ms: 300,
      })
      await expect(Promise.race([
        挂起,
        new Promise<string>((resolve) => setTimeout(() => resolve('still-pending'), 2_000)),
      ])).rejects.toThrow(/没起来/u)
      expect(Date.now() - 起点, '总截止时间必须生效（不能等挂起 fetch 自己结束）').toBeLessThan(800)
      expect(killed, '失败路径必须收掉 ssh 隧道').toBe('SIGKILL')
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('★ 单次探测有界：即便是裸 等就绪()，也不会被挂起 fetch 拖过总预算', async () => {
    const server = createServer((_request, _response) => { /* 永不响应 */ })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as AddressInfo).port
    const 起点 = Date.now()
    try {
      await expect(等就绪(`http://127.0.0.1:${String(port)}`, 250)).rejects.toThrow(/没起来/u)
      expect(Date.now() - 起点, '单次探测必须尊重剩余预算，不能固定等满 1s').toBeLessThan(800)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})


describe('[AC-46] 认证阶段与错误响应也必须收口（GitHub #121 复审）', () => {
  it('★ /health 通过但 /auth 永不响应 ⇒ 同一总预算内失败并 SIGKILL', async () => {
    const server = createServer((request, response) => {
      if (request.url === '/health') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end('{"ok":true}')
        return
      }
      // /auth 故意不响应：半开隧道熬过 /health 后在认证阶段卡死
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as AddressInfo).port
    let killed: NodeJS.Signals | undefined
    const 起点 = Date.now()
    try {
      await expect(Promise.race([
        造远程Host({
          配置: { 目标: 'fake-ssh', 远端端口: 1, 本地端口: port, 令牌: 'test' },
          起进程: () => ({ kill: (signal?: NodeJS.Signals) => { killed = signal; return true } }) as unknown as ChildProcess,
          就绪超时ms: 300,
        }),
        new Promise<string>((resolve) => setTimeout(() => resolve('still-pending'), 2_000)),
      ])).rejects.toThrow(/auth|没响应/u)
      expect(Date.now() - 起点).toBeLessThan(800)
      expect(killed).toBe('SIGKILL')
      expect((await 换cookie(`http://127.0.0.1:${String(port)}`, 'test', 100).catch((error: Error) => error.message))).toMatch(/auth|没响应/u)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('★ 2xx 响应体也不留未消费流（/health 与 /auth 都 cancel）', async () => {
    const 原fetch = globalThis.fetch
    let cancelled = 0
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input)
      const stream = new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array([1])) },
        cancel() { cancelled += 1 },
      })
      return url.endsWith('/health')
        ? new Response(stream, { status: 200 })
        : new Response(stream, { status: 200, headers: { 'set-cookie': 'daluo_session=x; Path=/' } })
    }) as typeof fetch
    try {
      await expect(等就绪('http://127.0.0.1:1', 250)).resolves.toBeUndefined()
      await expect(换cookie('http://127.0.0.1:1', 't', 250)).resolves.toBe('daluo_session=x')
      expect(cancelled, '/health 与 /auth 的 2xx body 都应 cancel').toBe(2)
    } finally {
      globalThis.fetch = 原fetch
    }
  })

  it('★ 非 2xx 探测会取消响应体（失败轮询不积累半开连接）', async () => {
    const 原fetch = globalThis.fetch
    let cancelled = 0
    globalThis.fetch = (async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])) },
      cancel() { cancelled += 1 },
    }), { status: 503 })) as typeof fetch
    try {
      await expect(等就绪('http://127.0.0.1:1', 250)).rejects.toThrow(/没起来/u)
      expect(cancelled, '每个非 2xx 响应体都应被 cancel').toBeGreaterThan(0)
    } finally {
      globalThis.fetch = 原fetch
    }
  })
})
