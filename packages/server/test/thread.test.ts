/**
 * `GET /thread`：会话页的呈现投影（spec/web-ui.md 模块 5）。
 *
 * 判据：①真日志 → 回合（user / assistant / 工具调用状态）与 fold 元数据一起吐出来；
 * ②未知会话 404（不把它渲染成空会话）；③越界/非 .jsonl 400（路径门与 /page 同源）。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient, type SessionEvent } from '@daluo/core'
import { appendEvents } from '@daluo/core/internal'
import { createDaluoServer } from '@daluo/server'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-thread-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlm(): LlmClient {
  const fetchMock = async (): Promise<Response> =>
    new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
    }), { status: 200 })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

async function withServer(
  cwd: string,
  fn: (af: (path: string, init?: RequestInit) => Promise<Response>) => Promise<void>,
): Promise<void> {
  const server: Server & { launchToken: string } = createDaluoServer({ llm: mockLlm(), cwd })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const { port } = server.address() as AddressInfo
  const base = `http://127.0.0.1:${port}`
  try {
    const auth = await fetch(`${base}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: server.launchToken }),
    })
    if (auth.status !== 200) throw new Error(`测试前置失败：/auth → ${auth.status}`)
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    const af = (path: string, init: RequestInit = {}): Promise<Response> =>
      fetch(`${base}${path}`, { ...init, headers: { ...((init.headers as Record<string, string> | undefined) ?? {}), cookie } })
    await fn(af)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
}

async function seed(): Promise<{ dir: string; name: string }> {
  const dir = await tempDir()
  const events: SessionEvent[] = [
    { sessionId: 's-thread', seq: 1, ts: '2026-11-03T10:00:00.000Z', type: 'message/user', content: '把 check 跑绿' },
    {
      sessionId: 's-thread', seq: 2, ts: '2026-11-03T10:00:01.000Z', type: 'message/assistant',
      content: [
        { type: 'reasoning', text: '先看清单' },
        { type: 'text', text: '好，我先跑一遍。' },
        { type: 'tool-call', toolCallId: 't1', toolName: 'bash', input: { command: 'npm run check' } },
      ],
    } as unknown as SessionEvent,
    { sessionId: 's-thread', seq: 3, ts: '2026-11-03T10:00:09.000Z', type: 'tool/result', toolCallId: 't1', output: { ok: true, output: 'all green' } } as unknown as SessionEvent,
  ]
  await appendEvents(join(dir, '.daluo', 'sessions', 's-thread.jsonl'), events)
  return { dir, name: 's-thread.jsonl' }
}

describe('GET /thread：会话页呈现投影', () => {
  it('真日志 → 回合 + 工具状态 + fold 元数据（不重算 fold）', async () => {
    const { dir, name } = await seed()
    await withServer(dir, async (af) => {
      const res = await af(`/thread?session=${name}`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        turns: { role: string; text: string; reasoning: string; toolCalls: { toolName: string; state: string }[] }[]
        total: number
      }
      expect(body.turns).toHaveLength(2)
      expect(body.turns[0]).toMatchObject({ role: 'user', text: '把 check 跑绿' })
      expect(body.turns[1]).toMatchObject({ role: 'assistant', text: '好，我先跑一遍。', reasoning: '先看清单' })
      expect(body.turns[1]?.toolCalls[0]).toMatchObject({ toolName: 'bash', state: 'done' })
      expect(body.total).toBe(3)
    })
  })

  it('★ 未知会话 404（不把拼错的会话名渲染成空会话）', async () => {
    const { dir } = await seed()
    await withServer(dir, async (af) => {
      const res = await af('/thread?session=s-missing.jsonl')
      expect(res.status).toBe(404)
    })
  })

  it('★ 路径门：非 .jsonl / 带路径分隔符 → 400', async () => {
    const { dir } = await seed()
    await withServer(dir, async (af) => {
      expect((await af('/thread?session=../evil.jsonl')).status).toBe(400)
      expect((await af('/thread?session=s-thread.txt')).status).toBe(400)
    })
  })
})
