import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { SessionEvent } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * `GET /tokens`（spec/token-meter.md，`G7-20` 合并片：含 `G1-50` / `P1-28`）：读侧 token 计量快照的 HTTP 面。
 *
 * 与 `/trajectory` 同族（读侧派生 + 快照读 404 口径 + `auth: 'any'`）。判据钉三件事：
 * ①两态（有 provider 实测锚点 ⇒ `baseline.kind === 'usage'`；无 ⇒ `estimated`，且含静态开销）；
 * ②会话不存在 ⇒ 404；③无 cookie ⇒ 401。事件**走 zod 造**（形态与线上日志一致）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Handle { base: string; cookie: string; close: () => Promise<void> }

async function startServer(cwd: string, configHome: string): Promise<Handle> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false, configHome })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

const 基 = { sessionId: 's1', ts: '2026-09-29T00:00:00.000Z' }
const system事件 = (seq: number, content: string): SessionEvent => SessionEvent.parse({ ...基, seq, type: 'prompt/system', content })
const user事件 = (seq: number, content: string): SessionEvent => SessionEvent.parse({ ...基, seq, type: 'message/user', content })
const 轮事件 = (seq: number, text: string, usage?: { promptTokens: number; completionTokens: number }): SessionEvent =>
  SessionEvent.parse({ ...基, seq, type: 'message/assistant', content: [{ type: 'text', text }], ...(usage === undefined ? {} : { usage }) })

async function 写会话(cwd: string, name: string, events: readonly SessionEvent[]): Promise<void> {
  const dir = join(cwd, '.daluo', 'sessions')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, name), events.map((e) => JSON.stringify(e)).join('\n') + '\n')
}

async function setup(): Promise<{ cwd: string; configHome: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-tokens-'))
  dirs.push(dir)
  const cwd = join(dir, 'proj')
  const configHome = join(dir, 'home')
  await mkdir(cwd, { recursive: true })
  await mkdir(configHome, { recursive: true })
  return { cwd, configHome }
}

interface 快照体 {
  logRevision: number
  baseline: { kind: string; tokens: number }
  surfaceDeltaTokens: number
  totalTokens: number
  surfaceTokens: number
}

describe('GET /tokens（token 计量快照）', () => {
  it('★ 无 provider 实测 ⇒ baseline.kind === estimated、delta 0，且含静态 system 开销', async () => {
    const { cwd, configHome } = await setup()
    await 写会话(cwd, 's-1.jsonl', [system事件(1, 'S'.repeat(400)), user事件(2, 'x')])
    const h = await startServer(cwd, configHome)
    try {
      const res = await fetch(`${h.base}/tokens?session=s-1.jsonl`, { headers: { cookie: h.cookie } })
      expect(res.status).toBe(200)
      const body = (await res.json()) as 快照体
      expect(body.logRevision).toBe(2)
      expect(body.baseline.kind).toBe('estimated')
      expect(body.surfaceTokens).toBe(1) // slice(1) = 'x' 那 1 字符 ⇒ ceil(1/4) = 1 tok
      expect(body.totalTokens).toBe(1 + 100) // + 静态 system 400 字符 = 100 tok
      expect(body.surfaceDeltaTokens).toBe(0)
    } finally {
      await h.close()
    }
  })

  it('★ 有 provider 实测锚点 ⇒ baseline.kind === usage，totalTokens 用实测值（不是把全量重估一遍）', async () => {
    const { cwd, configHome } = await setup()
    await 写会话(cwd, 's-2.jsonl', [
      system事件(1, 'S'.repeat(400)),
      user事件(2, 'x'),
      轮事件(3, 'y'.repeat(200), { promptTokens: 10_000, completionTokens: 7 }),
    ])
    const h = await startServer(cwd, configHome)
    try {
      const res = await fetch(`${h.base}/tokens?session=s-2.jsonl`, { headers: { cookie: h.cookie } })
      const body = (await res.json()) as 快照体
      expect(body.baseline.kind).toBe('usage')
      expect(body.baseline.tokens, '锚点面价 = 实测 − 开销').toBe(9_900)
      expect(body.totalTokens, '实测锚点 + 增量（10_000 − 100 + 50 + 100）').toBe(10_050)
      expect(body.surfaceTokens).toBe(Math.ceil(201 / 4))
    } finally {
      await h.close()
    }
  })

  it('★ 会话不存在 ⇒ 404（与 /trajectory 同的快照读口径）', async () => {
    const { cwd, configHome } = await setup()
    const h = await startServer(cwd, configHome)
    try {
      const res = await fetch(`${h.base}/tokens?session=s-不存在.jsonl`, { headers: { cookie: h.cookie } })
      expect(res.status).toBe(404)
    } finally {
      await h.close()
    }
  })

  it('★ 无 cookie ⇒ 401（auth: any 不等于免认证）', async () => {
    const { cwd, configHome } = await setup()
    const h = await startServer(cwd, configHome)
    try {
      const res = await fetch(`${h.base}/tokens?session=s-1.jsonl`)
      expect(res.status).toBe(401)
    } finally {
      await h.close()
    }
  })
})
