import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { DEFAULT_SERVE_PORT, parseServePort, serveStartupLines, startServeServer } from '../src/serve.ts'

/**
 * `daluo serve`（spec/web-transport.md）：端口/host 解析 + 启动行 + **真起服务的授权往返**。
 *
 * 最要紧的一条：启动行打印的 token 必须就是**真能换 cookie** 的那个——
 * 打印与实际不一致是最容易犯、也最难发现的一类错（用户粘进去得到 401，却不知道错在哪）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-serve-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlm(): LlmClient {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
  }), { status: 200 }))
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

describe('parseServePort', () => {
  it('缺省 3000；DALUO_PORT 覆盖；位置参数优先', () => {
    expect(parseServePort({ env: {} })).toBe(DEFAULT_SERVE_PORT)
    expect(parseServePort({ env: { DALUO_PORT: '8080' } })).toBe(8080)
    expect(parseServePort({ argPort: '9123', env: { DALUO_PORT: '8080' } })).toBe(9123)
    expect(parseServePort({ env: {} , argPort: '0' })).toBe(0) // 0 = 随机端口（测试/临时用）
  })

  it('★ 非法端口 fail loud（不静默回落——回落会让「我明明填了 8080」变成查不出的悬案）', () => {
    for (const bad of ['abc', '1.5', '-1', '70000']) {
      expect(() => parseServePort({ env: { DALUO_PORT: bad } }), bad).toThrow(/端口非法/)
    }
  })
})

describe('serveStartupLines', () => {
  it('第一行给 URL、第二行给可直接粘浏览器的 GET /auth 链接（token 只在进程内）', () => {
    const lines = serveStartupLines({ url: 'http://127.0.0.1:3000', token: 'TOK' })
    expect(lines[0]).toContain('http://127.0.0.1:3000')
    expect(lines[1]).toContain('http://127.0.0.1:3000/auth?token=TOK')
    expect(lines.join('\n')).toContain('loopback')
  })
})

describe('startServeServer：真起服务 + 授权往返', () => {
  it('★ 启动行里的 token 就是真能换 cookie 的那个（浏览器 GET /auth 路径）', async () => {
    const cwd = await tempDir()
    const { server, url, token } = await startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1' })
    try {
      // 未授权 → 401
      expect((await fetch(`${url}/sessions`)).status).toBe(401)
      // 启动行与真实值一致
      const lines = serveStartupLines({ url, token })
      const authUrl = `${url}/auth?token=${token}`
      expect(lines[1]).toContain(authUrl)
      // 浏览器路径：GET /auth?token=… → 302 + 种 cookie
      const auth = await fetch(authUrl, { redirect: 'manual' })
      expect(auth.status).toBe(302)
      expect(auth.headers.get('location')).toBe('/')
      const setCookie = auth.headers.get('set-cookie') ?? ''
      expect(setCookie).toContain('daluo_session=')
      expect(setCookie).toContain('HttpOnly')
      expect(setCookie).toContain('SameSite=Strict')
      expect(setCookie).not.toContain('Secure') // loopback HTTP：加了浏览器不回送
      // 拿 cookie 之后可用
      const cookie = setCookie.split(';')[0]!
      const sessions = await fetch(`${url}/sessions`, { headers: { cookie } })
      expect(sessions.status).toBe(200)
      expect(((await sessions.json()) as { sessions: string[] }).sessions).toEqual([])
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('★ 错 token 的启动链接 → 401 且**不种 cookie**（不能靠错的链接拿到授权）', async () => {
    const cwd = await tempDir()
    const { server, url } = await startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1' })
    try {
      const bad = await fetch(`${url}/auth?token=wrong`, { redirect: 'manual' })
      expect(bad.status).toBe(401)
      expect(bad.headers.get('set-cookie')).toBeNull()
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})
