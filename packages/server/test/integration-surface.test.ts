import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 集成面（`G9-10`，见 `spec/b3-server.md`「演进（2026-10-08）：作为主集成面」）。
 *
 * 钉住的**性质**：脚本 / CI / IDE / SDK 拿 `Authorization: Bearer <launchToken>` 能**走通真业务端点、
 * 拿到真数据**——不只是「认得出凭证」。
 *
 * 为什么单独立文件：既有判据里「Bearer 认」只由两处覆盖 —— **miss 分支**（`server.test.ts`：有效 Bearer +
 * 未知路径 ⇒ 404）与**声明式假路由**（`auth.test.ts`：`/only-bearer` 那种临时端点）。**没有一条**让
 * Bearer 走通一条真端点拿到真数据，而那一格正是完成判据「能被脚本 / CI / IDE / SDK 稳定消费」的依据。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
afterEach(async () => {
  process.env.HOME = savedHome
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-integrator-'))
  dirs.push(dir)
  return dir
}

/**
 * 断言 HOME 隔离**真的生效**（照 `server.test.ts` 的手法，两个讲究都必须带上）：
 * ① 比的是产品真正读的 `os.homedir()`（Windows 上它读 USERPROFILE，不是 HOME）；
 * ② 两侧都过 `realpath()` —— macOS 上 `/var` 解成 `/private/var`，只解一边恒假红。
 */
async function assertIsolatedHome(期望: string): Promise<void> {
  const 实到 = await realpath(homedir()).catch(() => homedir())
  const 应到 = await realpath(期望).catch(() => 期望)
  if (实到 !== 应到) throw new Error(`HOME 未隔离：homedir()=${实到}，期望 ${应到}（否则会写到真实配置）`)
}

function mockLlm(): LlmClient {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '干完了。' } }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

interface 集成方 {
  base: string
  token: string
  /** **不带任何凭据**的裸请求 —— 用来立阴性对照。 */
  裸: (path: string, init?: RequestInit) => Promise<Response>
  /** 带 `Authorization: Bearer <launchToken>` 的请求 —— 脚本集成方走的就是这条通道。 */
  以Bearer: (path: string, init?: RequestInit) => Promise<Response>
}

async function withServer(fn: (h: 集成方) => Promise<void>): Promise<void> {
  const dir = await tempDir()
  const home = join(dir, 'home')
  await mkdir(home, { recursive: true })
  process.env.HOME = home
  // Windows 上 `os.homedir()` 读 USERPROFILE（不读 HOME）—— 只设 HOME 等于没隔离（同 project.test 的注释）
  if (process.platform === 'win32') process.env.USERPROFILE = home
  await assertIsolatedHome(home)
  const cwd = join(dir, 'ws')
  await mkdir(cwd, { recursive: true })

  const server = createDaluoServer({ llm: mockLlm(), cwd })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address() as AddressInfo
  const base = `http://127.0.0.1:${addr.port}`
  const token = server.launchToken
  const 裸 = (path: string, init: RequestInit = {}): Promise<Response> => fetch(`${base}${path}`, init)
  const 以Bearer = (path: string, init: RequestInit = {}): Promise<Response> =>
    fetch(`${base}${path}`, {
      ...init,
      headers: { ...((init.headers as Record<string, string> | undefined) ?? {}), authorization: `Bearer ${token}` },
    })
  try {
    await fn({ base, token, 裸, 以Bearer })
  } finally {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
}

describe('集成面：脚本经 Bearer 消费 HTTP API', () => {
  it('★ 有效 Bearer 走通真业务端点 ⇒ 200 拿真数据（不是 miss 分支，也不是假路由）', async () => {
    await withServer(async ({ 以Bearer }) => {
      const sessions = await 以Bearer('/sessions')
      expect(sessions.status, '有效 Bearer 必须走通真端点').toBe(200)
      expect((await sessions.json()) as object, '真数据（会话列表）').toHaveProperty('sessions')

      const models = await 以Bearer('/models')
      expect(models.status, '第二条真端点同样走通').toBe(200)
      expect((await models.json()) as object, '真数据（模型目录）').toHaveProperty('models')
    })
  })

  it('★ Bearer 不只能读：能驱动 `/chat` 跑完一次会话，且两条通道看到同一份真相', async () => {
    await withServer(async ({ base, token, 以Bearer }) => {
      const chat = await 以Bearer('/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: '你好' }),
      })
      expect(chat.status, 'Bearer 必须能驱动 /chat（写侧）').toBe(200)
      const { logFile } = (await chat.json()) as { logFile: string }

      const 走Bearer = (await (await 以Bearer('/sessions')).json()) as { sessions: unknown[] }
      // cookie 通道（浏览器那条）：走一次真 /auth 换签名 cookie
      const auth = await fetch(`${base}/auth`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      expect(auth.status).toBe(200)
      const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
      const 走Cookie = (await (await fetch(`${base}/sessions`, { headers: { cookie } })).json()) as { sessions: unknown[] }

      expect(走Bearer, '两条通道必须看到同一份真相').toEqual(走Cookie)
      // 与字段名解耦：`sessions` 每条是**会话摘要对象**（不止文件名），所以按整份 JSON 找那个会话
      expect(JSON.stringify(走Bearer), '刚用 Bearer 建的会话必须出现在列表里').toContain(logFile)
    })
  })

  it('★ 无凭据 / 无效 Bearer ⇒ 401 且带类型化 `code`（错误语义面向集成方，不是裸文本）', async () => {
    await withServer(async ({ 裸 }) => {
      const 无 = await 裸('/sessions')
      expect(无.status).toBe(401)
      expect(((await 无.json()) as { code?: string }).code, '401 必须带 code').toBe('unauthorized')

      const 假 = await 裸('/sessions', { headers: { authorization: 'Bearer not-the-token' } })
      expect(假.status).toBe(401)
      expect(((await 假.json()) as { code?: string }).code, '错 token 同样是 401 + code').toBe('unauthorized')
    })
  })

  it('★ 401 的响应体自己指路 Bearer —— 集成方不必先读文档就知道第二条通道存在', async () => {
    await withServer(async ({ 裸 }) => {
      const res = await 裸('/sessions')
      const { error } = (await res.json()) as { error?: string }
      expect(error ?? '', '401 文案必须提到 Bearer 这条通道').toMatch(/Bearer/)
    })
  })

  it('★ `/health` 是 `public`：不带任何凭据也 200；同一次调用打 `any` 档 ⇒ 401（差别是真的）', async () => {
    await withServer(async ({ 裸 }) => {
      const health = await 裸('/health')
      expect(health.status, '存活探针免认证').toBe(200)
      expect(await health.json()).toEqual({ ok: true })
      expect((await 裸('/sessions')).status, '对照：`any` 档没凭据 ⇒ 401').toBe(401)
    })
  })

  it('★ Bearer 打真端点但缺必填参数 ⇒ 400 且带 `code`（参数错误也类型化，不糊成 500）', async () => {
    await withServer(async ({ 以Bearer }) => {
      const res = await 以Bearer('/events')
      expect(res.status, '缺 session ⇒ 400（不是 500，也不是 401）').toBe(400)
      expect(((await res.json()) as { code?: string }).code).toBe('bad-request')
    })
  })

  it('★ Bearer 订阅 `/events` 能建成 SSE 流（事件流端点组对集成方可用）', async () => {
    await withServer(async ({ 以Bearer }) => {
      const chat = await 以Bearer('/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: '你好' }),
      })
      const { logFile } = (await chat.json()) as { logFile: string }
      const res = await 以Bearer(`/events?session=${encodeURIComponent(logFile)}`)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type') ?? '', 'SSE 的 content-type').toContain('text/event-stream')
      const reader = res.body?.getReader()
      expect(reader, '响应必须带可读流').toBeDefined()
      const chunk = await reader!.read()
      expect(chunk.value?.byteLength ?? 0, 'SSE 首块必须有内容（先按 seq 重放已有事件）').toBeGreaterThan(0)
      await reader!.cancel()
    })
  })
})
