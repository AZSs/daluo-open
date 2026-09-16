import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 中断正在跑的 run（`spec/web-ui.md` 决策 13）：网页上的「停止」。
 *
 * **为什么用闸门而不是 sleep**：要断言"停在跑着的那一刻"，就得让 run 真的卡在 LLM 调用里
 * （`queue.test.ts` 的 3b 同款做法——靠 sleep 抢时序的判据在负载下会抖）。
 *
 * 探针先查实的两件事（决定了实现与断言）：**abort 不会抛**——`runner.run` 正常返回、`reply` 为空；
 * 因此服务端**必须自己标注** `interrupted: true`，否则页面只会看到一个空回复。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-interrupt-'))
  dirs.push(dir)
  return dir
}

interface Harness {
  base: string
  cookie: string
  close: () => Promise<void>
  /** LLM 被调用时 resolve（测试据此知道"run 真的在跑"） */
  started: Promise<void>
  release: () => void
}

async function startServer(cwd: string): Promise<Harness> {
  let markStarted: () => void = () => {}
  let release: () => void = () => {}
  const started = new Promise<void>((r) => { markStarted = r })
  const gate = new Promise<void>((r) => { release = r })
  const impl = (async (_url: string, init?: { signal?: AbortSignal }) => {
    markStarted()
    // 卡在"模型正在生成"里；被 abort 时按真实语义抛 AbortError（与 node fetch 一致）
    await new Promise<void>((_res, rej) => {
      gate.then(() => _res())
      init?.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')))
    })
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好了' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl)
  const server = createDaluoServer({ llm, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, started, release, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

describe('POST /interrupt', () => {
  it('★ 跑着的时候中断：/chat 立刻回来并标注 interrupted（不是空回复、也不是 500）', async () => {
    const root = await tempDir()
    const h = await startServer(root)
    try {
      const chatP = fetch(`${h.base}/chat`, {
        method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: '慢慢来', logFile: 'inter.jsonl', sessionId: 's1', stream: true }),
      })
      await h.started // run 真的进到 LLM 调用里了
      const stopped = await fetch(`${h.base}/interrupt`, {
        method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ session: 'inter.jsonl' }),
      })
      expect(stopped.status).toBe(200)
      expect(await stopped.json()).toEqual({ ok: true })
      const body = (await (await chatP).json()) as { reply?: string; interrupted?: boolean }
      expect(body.interrupted, '被中断要**标注出来**（探针：abort 不抛，run 正常返回空 reply）').toBe(true)
      expect(body.reply ?? '').toBe('')
      // run 结束后控制器**下架**：再点一次「停止」应当拿到 409（拿到 200 说明表里还留着旧控制器，
      // 而它已经 aborted——那种"成功"是假的，用户会以为停住了另一个东西）
      const again = await fetch(`${h.base}/interrupt`, {
        method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ session: 'inter.jsonl' }),
      })
      expect(again.status).toBe(409)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('没在跑 → 409 并说明（不静默成功：那会让人以为停下了）', async () => {
    const root = await tempDir()
    const h = await startServer(root)
    try {
      const res = await fetch(`${h.base}/interrupt`, {
        method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ session: 'nobody.jsonl' }),
      })
      expect(res.status).toBe(409)
      expect(String(((await res.json()) as { error: string }).error)).toContain('没在跑')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('门与错误如实：缺 session / 越界路径 / 未认证', async () => {
    const root = await tempDir()
    const h = await startServer(root)
    try {
      const post = (body: unknown, withCookie = true) =>
        fetch(`${h.base}/interrupt`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(withCookie ? { cookie: h.cookie } : {}) },
          body: JSON.stringify(body),
        })
      expect((await post({})).status).toBe(400)
      expect((await post({ session: '../escape.jsonl' })).status).toBe(400) // 同 /events 的路径门
      expect((await post({ session: 'x.jsonl' }, false)).status).toBe(401)
    } finally {
      await h.close()
    }
  }, 60_000)
})
