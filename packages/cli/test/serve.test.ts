import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { DEFAULT_SERVE_PORT, parseServePort, serveCompactBudget, serveStartupLines, startServeServer, stopServeServer } from '../src/serve.ts'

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

describe('stopServeServer：优雅关闭', () => {
  it('★ SSE 长连接还开着时 stop 也要能返回（只调 close 会永远等那条连接——第一次 Ctrl+C 进程挂住）', async () => {
    const cwd = await tempDir()
    const { server, url, token } = await startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1' })
    // 换 cookie，然后开一条**不会自己结束**的 SSE 连接（= 浏览器还开着页面的形态）
    const auth = await fetch(`${url}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    })
    expect(auth.status).toBe(200)
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    const res = await fetch(`${url}/events?session=never-created.jsonl`, { headers: { cookie } })
    expect(res.status).toBe(200)
    try {
      // stop 必须在超时内完成：`/events` 是永续长连接，`server.close()` 的回调要等所有连接结束才触发
      await Promise.race([
        stopServeServer(server),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('stop 挂住：close 在等 SSE 长连接（缺 closeAllConnections）')), 3000)),
      ])
    } finally {
      // 失败路径也要把进程收拾干净（destroy 连接 → close 回调随之触发），别让 worker 挂住
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
      await res.body!.cancel().catch(() => undefined)
    }
  })
})

describe('serveCompactBudget：客户声明的上下文窗口接线（spec/compaction.md「窗口改由客户声明」——serve 入口不得直用 128k 兜底）', () => {
  const CRED = {
    DALUO_LLM_BASE_URL: 'https://x/v1',
    DALUO_LLM_API_KEY: 'k',
    DALUO_LLM_MODEL: 'm',
  }

  it('★ 声明窗口 → 预算随窗口缩放；未声明 → 保守兜底 128k', () => {
    expect(serveCompactBudget({ ...CRED, DALUO_LLM_CONTEXT_WINDOW_TOKENS: '1000000' }))
      .toEqual({ contextWindowTokens: 1_000_000, keepMessages: 40 })
    expect(serveCompactBudget(CRED)).toEqual({ contextWindowTokens: 128_000, keepMessages: 40 })
  })

  it('★ DALUO_SESSION_KEEP_MESSAGES 覆盖保留条数（与 run/chat/mcp 同一条 env 约定）', () => {
    expect(serveCompactBudget({ ...CRED, DALUO_LLM_CONTEXT_WINDOW_TOKENS: '1000000', DALUO_SESSION_KEEP_MESSAGES: '12' }))
      .toEqual({ contextWindowTokens: 1_000_000, keepMessages: 12 })
  })
})

/**
 * 计划模式档的接线（2026-09-18 补）：`DALUO_PLAN_MODE` 必须真的到达会话。
 *
 * **为什么单列一条**：此前 serve 只传了 `profile`、没传 `planMode` ⇒ server 落回 `?? 'auto'`，
 * 「五入口同源接线」在 serve 这一口等于没有（env 不认、网页里也没开关 ⇒ 用户选不到这个档）。
 * 判据**不走字符串匹配、也不只测一个纯函数**：真起服务 → 真 POST /chat → 读**会话日志**里有没有
 * `plan/mode {active:true}`。字符串匹配看不见「值传下去但没生效」这类断线（判据全绿、行为是死的）。
 */
describe('DALUO_PLAN_MODE 接线：真跑一轮，日志里必须有 plan/mode{active:true}', () => {
  it('★ always ⇒ 会话日志落 plan/mode 活跃；不设 ⇒ 不落（缺省 auto 不动既有行为）', async () => {
    const cwd = await tempDir()
    // logFile 只能是**会话目录里的文件名**（服务端三道门：basename / 目录内 / 真 .jsonl），
    // 传绝对路径会 400 —— 所以读的时候自己拼 `<cwd>/.daluo/sessions/<名字>`。
    const run = async (env: Record<string, string | undefined>, name: string): Promise<string[]> => {
      const { server, url, token } = await startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1', env })
      try {
        const auth = await fetch(`${url}/auth?token=${token}`, { redirect: 'manual' })
        const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
        const res = await fetch(`${url}/chat`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
          body: JSON.stringify({ prompt: '只回一个字：好', logFile: name }),
        })
        expect(res.status, `POST /chat 应 2xx（得到 ${res.status}）`).toBeLessThan(300)
        await res.text() // 等这条流结束 = 一轮跑完（append 带 fsync，读得到）
        return (await readFile(join(cwd, '.daluo', 'sessions', name), 'utf8')).split('\n').filter((l) => l.trim() !== '')
      } finally {
        await stopServeServer(server)
      }
    }

    const withPlan = await run({ DALUO_PLAN_MODE: 'always' }, 'plan-on.jsonl')
    const types = withPlan.map((l) => JSON.parse(l).type as string)
    expect(types, '自检：真跑出了事件（否则下面的断言是空集上恒真）').toContain('message/user')
    expect(types, 'always ⇒ 进计划模式（plan/mode 落进日志，跨轮/重放一致）').toContain('plan/mode')
    expect(JSON.parse(withPlan[types.indexOf('plan/mode')]!).active, '而且是**活跃**那条').toBe(true)

    // 阳性对照：不设这个 env 时不落 plan/mode（否则上面那条可能只是「每轮都落」的恒真）
    const without = await run({}, 'plan-off.jsonl')
    expect(without.map((l) => JSON.parse(l).type as string), '缺省 auto + 这条琐碎 prompt ⇒ 不进计划模式').not.toContain('plan/mode')
  }, 60_000)

  it('★ 非法值 fail loud（静默兜底会让「我明明设了 off」变成查不出的悬案）', async () => {
    const cwd = await tempDir()
    await expect(startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1', env: { DALUO_PLAN_MODE: 'yes' } }))
      .rejects.toThrow(/DALUO_PLAN_MODE/)
  })
})
