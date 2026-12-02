import type { AddressInfo } from 'node:net'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '@daluo/server'

import { 取会话cookie, 造远程Host, 隧道参数 } from '../src/remote-host.ts'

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
