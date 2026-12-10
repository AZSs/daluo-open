import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { seatLogFileIn } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 模块 19：子智能体对话（`GET /team/member` / `POST /team/message` / `POST /team/wake`）。
 *
 * 只写事件、不另存真相：成员子会话路径由 core 的 `peerLogFileIn` / `seatLogFileIn` 给出；
 * 消息走 `TeamService.sendMessage`（`team/message/queued`）；空闲父会话没有 TeamService ⇒ 唤醒如实 409。
 */
const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

interface Handle {
  readonly base: string
  readonly cookie: string
  readonly dir: string
  readonly close: () => Promise<void>
}

function 行(event: Record<string, unknown>): string {
  return JSON.stringify(event)
}

async function startServer(opts: {
  profile?: 'read-only' | 'workspace' | 'danger-full'
  fetchImpl?: typeof fetch
  askTimeoutMs?: number
} = {}): Promise<Handle> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-team-chat-'))
  dirs.push(dir)
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  await mkdir(join(dir, '.daluo', 'sessions'), { recursive: true })
  // 父会话：一个 seat 成员（子会话在项目 .daluo/seats/，可读）+ 一个 temp 成员（peers 在 tmpdir，本测试不造 ⇒ 读不到）
  await writeFile(
    join(dir, '.daluo', 'sessions', 's-chat.jsonl'),
    [
      行({ $daluoFormat: 1 }),
      行({ sessionId: 's-chat', seq: 1, ts: '2026-11-05T00:00:00.000Z', type: 'session/created' }),
      行({
        sessionId: 's-chat', seq: 2, ts: '2026-11-05T00:00:01.000Z', type: 'team/member',
        teamId: 's-chat',
        member: { id: 'mem-1', name: 'worker', description: '审查模块 19', context: 'fresh', kind: 'seat', phase: 'provisioning' },
      }),
      行({
        sessionId: 's-chat', seq: 3, ts: '2026-11-05T00:00:02.000Z', type: 'team/member',
        teamId: 's-chat',
        member: { id: 'mem-1', name: 'worker', description: '审查模块 19', context: 'fresh', kind: 'seat', phase: 'active' },
      }),
      行({
        sessionId: 's-chat', seq: 4, ts: '2026-11-05T00:00:03.000Z', type: 'team/member',
        teamId: 's-chat',
        member: { id: 'mem-2', name: 'ghost', description: '临时成员（会话在 tmpdir）', context: 'fresh', kind: 'temp', phase: 'provisioning' },
      }),
      行({
        sessionId: 's-chat', seq: 5, ts: '2026-11-05T00:00:04.000Z', type: 'team/member',
        teamId: 's-chat',
        member: { id: 'mem-2', name: 'ghost', description: '临时成员（会话在 tmpdir）', context: 'fresh', kind: 'temp', phase: 'active' },
      }),
    ].join('\n') + '\n',
  )
  // 成员子会话（seat 路径确定）：thread 真读得出来
  const child = seatLogFileIn(dir, 'worker')
  await mkdir(join(dir, '.daluo', 'seats'), { recursive: true })
  await writeFile(
    child,
    [
      行({ $daluoFormat: 1 }),
      行({ sessionId: 'seat-worker', seq: 1, ts: '2026-11-05T00:00:00.000Z', type: 'session/created' }),
      行({ sessionId: 'seat-worker', seq: 2, ts: '2026-11-05T00:00:01.000Z', type: 'message/user', content: '审查一下模块 19 的抽屉' }),
      行({ sessionId: 'seat-worker', seq: 3, ts: '2026-11-05T00:00:02.000Z', type: 'message/assistant', content: [{ type: 'text', text: '看完了：投递状态要如实。' }] }),
    ].join('\n') + '\n',
  )
  const fetchImpl = opts.fetchImpl ?? (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://team.test/v1', apiKey: 'k', model: 'm' }, fetchImpl)
  const server = createDaluoServer({
    llm, cwd: dir, configHome: dir, guardian: false,
    ...(opts.profile === undefined ? {} : { profile: opts.profile }),
    ...(opts.askTimeoutMs === undefined ? {} : { askTimeoutMs: opts.askTimeoutMs }),
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base,
    cookie,
    dir,
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) },
  }
}

async function get(h: Handle, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie } })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

async function post(h: Handle, path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('GET /team/member（成员 + 子会话）', () => {
  it('★ seat 成员：子会话真读出来（buildThread）；temp 成员无文件 ⇒ readable=false 如实', async () => {
    const h = await startServer()
    try {
      const seat = await get(h, '/team/member?session=s-chat.jsonl&name=worker')
      expect(seat.status).toBe(200)
      const member = seat.body.member as { name: string; kind: string }
      expect(member).toMatchObject({ name: 'worker', kind: 'seat' })
      const child = seat.body.child as { readable: boolean; session?: string; thread?: { turns: unknown[] } }
      expect(child.readable).toBe(true)
      expect(child.thread?.turns.length).toBe(2)
      expect(child.session).toBe('worker.jsonl')

      const ghost = await get(h, '/team/member?session=s-chat.jsonl&name=ghost')
      expect(ghost.status).toBe(200)
      expect((ghost.body.child as { readable: boolean }).readable).toBe(false) // 读不到不画假 thread
      expect(ghost.body.canWake).toBe(false) // 父会话空闲 ⇒ 不可唤醒

      expect((await get(h, '/team/member?session=s-chat.jsonl&name=nope')).status).toBe(404)
    } finally {
      await h.close()
    }
  }, 30_000)
})

describe('POST /team/message + /team/wake（投递与唤醒的如实语义）', () => {
  it('★ 投递：send_message 落 team/message/queued，GET member 里 pending；空闲父会话唤醒 = 409 原话', async () => {
    const h = await startServer()
    try {
      const sent = await post(h, '/team/message', { session: 's-chat.jsonl', to: 'worker', content: '先看 goal-ops 的 paused 语义' })
      expect(sent.status).toBe(200)
      expect(sent.body).toMatchObject({ ok: true, status: 'queued' })
      const after = await get(h, '/team/member?session=s-chat.jsonl&name=worker')
      const messages = after.body.messages as { content: string; delivered: boolean }[]
      expect(messages.at(-1)).toMatchObject({ content: '先看 goal-ops 的 paused 语义', delivered: false })

      const wake = await post(h, '/team/wake', { session: 's-chat.jsonl', to: 'worker', prompt: '继续' })
      expect(wake.status).toBe(409)
      expect(String(wake.body.error)).toContain('父会话没在跑')
    } finally {
      await h.close()
    }
  }, 30_000)

  it('★ 失败不写半截：空 content / 未知成员 / 空 prompt', async () => {
    const h = await startServer()
    try {
      expect((await post(h, '/team/message', { session: 's-chat.jsonl', to: 'worker', content: '   ' })).status).toBe(400)
      expect((await post(h, '/team/message', { session: 's-chat.jsonl', to: 'nope', content: 'x' })).status).toBe(404)
      expect((await post(h, '/team/wake', { session: 's-chat.jsonl', to: 'worker', prompt: ' ' })).status).toBe(400)
      const after = await get(h, '/team/member?session=s-chat.jsonl&name=worker')
      expect((after.body.messages as unknown[]).length).toBe(0) // 失败一条都没落
    } finally {
      await h.close()
    }
  }, 30_000)
})


describe('POST /team/wake 的会话权限档（GitHub #123 复审）', () => {
  it('★ 真 HTTP：会话降为 read-only 后唤醒成员不能写；会话全权时同一路径必须能写', async () => {
    const 跑一臂 = async (会话档: 'read-only' | 'danger-full', proof: string): Promise<boolean> => {
      let parentReached = false
      let releaseParent!: () => void
      const parentGate = new Promise<void>((resolve) => { releaseParent = resolve })
      const fakeFetch = (async (_url: string, init: RequestInit) => {
        const payload = JSON.parse(init.body as string) as { messages: { role: string; content?: unknown }[] }
        const texts = payload.messages.map((m) => String(m.content ?? ''))
        const sawTool = payload.messages.some((m) => m.role === 'tool')
        if (texts.some((text) => text.includes('hold-parent')) && !sawTool) {
          parentReached = true
          await parentGate
          return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'parent ok' } }] }), { status: 200 })
        }
        if (texts.some((text) => text.includes('wake-write')) && !sawTool) {
          return new Response(JSON.stringify({
            choices: [{
              index: 0, finish_reason: 'tool_calls',
              message: {
                role: 'assistant', content: null,
                tool_calls: [{ id: `wake-${proof}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: `touch ${proof}` }) } }],
              },
            }],
          }), { status: 200 })
        }
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }), { status: 200 })
      }) as unknown as typeof fetch

      const h = await startServer({ profile: 'danger-full', fetchImpl: fakeFetch, askTimeoutMs: 100 })
      let parent: Promise<{ status: number; body: Record<string, unknown> }> | undefined
      try {
        expect((await post(h, '/session-profile', { session: 's-chat.jsonl', profile: 会话档 })).status).toBe(200)
        parent = post(h, '/chat', { prompt: 'hold-parent', logFile: 's-chat.jsonl' })
        await vi.waitFor(() => expect(parentReached).toBe(true), { timeout: 5000 })
        const wake = await post(h, '/team/wake', { session: 's-chat.jsonl', to: 'worker', prompt: 'wake-write' })
        expect(wake.status).toBe(200)
        const child = seatLogFileIn(h.dir, 'worker')
        await vi.waitFor(async () => {
          const text = await readFile(child, 'utf8')
          expect(text).toContain('tool/result')
        }, { timeout: 8000 })
        return (await readFile(proof, 'utf8').then(() => true, () => false))
      } finally {
        releaseParent()
        if (parent !== undefined) await parent.catch(() => undefined)
        await h.close()
      }
    }

    const home = await mkdtemp(join(tmpdir(), 'daluo-team-wake-profile-'))
    dirs.push(home)
    const [只读写, 全权写] = await Promise.all([
      跑一臂('read-only', join(home, 'proof-readonly')),
      跑一臂('danger-full', join(home, 'proof-full')),
    ])
    expect(只读写, '唤醒出来的成员必须继承会话 read-only 档').toBe(false)
    expect(全权写, '全权会话的唤醒必须真的能写（正向对照）').toBe(true)
  }, 30_000)
})
