import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog, LlmClient } from '@daluo/core'
import type { Tool } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/** @daluo/server（spec/b3-server.md）：原生 http 最小壳——外部 fetch 真调 agent 会话。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-server-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlm(replies: string[]): { llm: LlmClient; fetchMock: ReturnType<typeof vi.fn> } {
  let callCount = 0
  const fetchMock = vi.fn(async () => {
    const content = replies[Math.min(callCount, replies.length - 1)]!
    callCount += 1
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

/** 起真实 http server（ephemeral 端口）→ 注入回调拿 baseURL → 关闭。 */
async function withServer(
  llm: LlmClient,
  cwd: string,
  fn: (base: string) => Promise<void>,
  extra: { tools?: readonly Tool[]; maxTurns?: number } = {},
): Promise<void> {
  const server = createDaluoServer({ llm, cwd, ...extra })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address() as AddressInfo
  try {
    await fn(`http://127.0.0.1:${addr.port}`)
  } finally {
    await new Promise<void>((r) => server.close(() => r()))
  }
}

describe('server HTTP 壳', () => {
  it('GET /health → 200 ok', async () => {
    const { llm } = mockLlm(['x'])
    await withServer(llm, await tempDir(), async (base) => {
      const res = await fetch(`${base}/health`)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: true })
    })
  })

  it('POST /chat mock llm → 200 {reply, logFile}，会话落盘可重放（created/user/assistant）', async () => {
    const dir = await tempDir()
    const { llm } = mockLlm(['1+1=2'])
    await withServer(llm, dir, async (base) => {
      const res = await fetch(`${base}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '1+1=?', sessionId: 'srv_1' }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { reply: string; logFile: string }
      expect(body.reply).toBe('1+1=2')
      // 会话落 .daluo/sessions（同 CLI 约定）
      expect(body.logFile).toContain(join('.daluo', 'sessions'))
      const log = await EventLog.restore(body.logFile)
      expect(log.state.sessionId).toBe('srv_1')
      expect(log.snapshot().map((e) => e.type)).toEqual(['session/created', 'message/user', 'message/assistant'])
    })
  })

  it('/chat 带 logFile → 续跑（同 session 历史，第二条 user 追加）', async () => {
    const dir = await tempDir()
    const { llm, fetchMock } = mockLlm(['第一次回复', '第二次回复'])
    await withServer(llm, dir, async (base) => {
      // 首跑新建
      const first = await (await fetch(`${base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'hi', sessionId: 'srv_c' }),
      })).json() as { logFile: string }
      // 续跑同一 logFile
      const second = await (await fetch(`${base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '继续', logFile: first.logFile }),
      })).json() as { reply: string }
      expect(second.reply).toBe('第二次回复')
      // 同一 session：两条 user + 两条 assistant
      const log = await EventLog.restore(first.logFile)
      const users = log.snapshot().filter((e) => e.type === 'message/user')
      expect(users.map((u) => u.content)).toEqual(['hi', '继续'])
      // 第二次请求把第一次历史喂给了 LLM
      const secondBody = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string)
      expect(JSON.stringify(secondBody.messages)).toContain('第一次回复')
    })
  })

  it('缺 prompt → 400；body 非 JSON → 400', async () => {
    const { llm } = mockLlm(['x'])
    await withServer(llm, await tempDir(), async (base) => {
      const noPrompt = await fetch(`${base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
      })
      expect(noPrompt.status).toBe(400)
      expect(((await noPrompt.json()) as { error: string }).error).toContain('prompt')
      const bad = await fetch(`${base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'not-json',
      })
      expect(bad.status).toBe(400)
    })
  })

  it('GET /sessions 列会话文件；未知路径 → 404', async () => {
    const dir = await tempDir()
    const { llm } = mockLlm(['ok'])
    await withServer(llm, dir, async (base) => {
      // 先跑一个会话
      await fetch(`${base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'p' }),
      })
      const res = await fetch(`${base}/sessions`)
      const body = (await res.json()) as { sessions: string[] }
      expect(body.sessions.length).toBe(1)
      expect(body.sessions[0]).toMatch(/^s-\d+\.jsonl$/)
      const nf = await fetch(`${base}/nope`)
      expect(nf.status).toBe(404)
    })
  })

  it('★ maxTurns 到点优雅截断（打转的 LLM 不再撞 Scheduler 步数护栏抛 500）', async () => {
    const dir = await tempDir()
    const stub: Tool = {
      name: 'stub_action',
      readOnly: false,
      description: 'stub',
      parameters: { type: 'object', properties: {}, required: [] },
      async run() { return { kind: 'success', output: 'ok' } },
    }
    // 每轮都回同一个 tool_call → 若无预算会一直转到 Scheduler 护栏抛错
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: 'tool_calls',
        message: { role: 'assistant', content: '继续', tool_calls: [{ id: `c${Math.random()}`, type: 'function', function: { name: 'stub_action', arguments: '{}' } }] },
      }],
    }), { status: 200 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    await withServer(llm, dir, async (base) => {
      const res = await fetch(`${base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '一直干', sessionId: 'srv_bt' }),
      })
      expect(res.status).toBe(200) // 不再是 500（抛错）
      const body = (await res.json()) as { reply: string }
      expect(body.reply).toContain('已达运行预算')
      expect(body.reply).toContain('maxTurns=2')
    }, { tools: [stub], maxTurns: 2 })
  }, 60_000)
})
