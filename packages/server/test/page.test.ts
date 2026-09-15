/**
 * `GET /page` 只读分页（spec/web-transport.md §6，M1-4）。
 *
 * 判据是 §6 的原文：**翻页不重不漏**（半开窗口 + seq 单调 ⇒ 链式游标拼接 = 整份日志）、
 * **缺省形态 = 末尾 limit 条**（UI 打开会话的入口页一次一跳）、
 * **页事件与 fold 逐字一致**（页与 SSE 发的是同一份事件真值——「流式内容与 fold 一致」的精确化）。
 *
 * 走真 http + 真 /auth 换 cookie（与 server.test.ts 同一条路，不引入关认证的后门开关）；
 * 会话日志直接用 appendEvents 造（本用例不跑 LLM——分页是纯读侧）。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, LlmClient, foldSession } from '@daluo/core'
import { appendEvents } from '@daluo/core/internal'
import { createDaluoServer } from '@daluo/server'
import type { SessionEvent } from '@daluo/core'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-page-'))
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

/** 造一份大会话：seq 1..n，奇数 user / 偶数 assistant（够 fold 出 messages 即可）。 */
async function seedBigSession(dir: string, name: string, n: number): Promise<string> {
  const events: SessionEvent[] = Array.from({ length: n }, (_, i): SessionEvent =>
    i % 2 === 0
      ? { sessionId: 's-page', seq: i + 1, ts: '2026-09-15T00:00:00.000Z', type: 'message/user', content: `u${i + 1}` }
      : { sessionId: 's-page', seq: i + 1, ts: '2026-09-15T00:00:00.000Z', type: 'message/assistant', content: [{ type: 'text', text: `a${i + 1}` }] })
  const file = join(dir, '.daluo', 'sessions', name)
  await appendEvents(file, events)
  return file
}

interface PageResponse {
  session: string
  events: SessionEvent[]
  firstSeq: number | null
  lastSeq: number | null
  total: number
  prevFrom: number | null
  nextFrom: number | null
}

describe('GET /page：只读分页（spec/web-transport.md §6）', () => {
  it('★ 翻页不重不漏：nextFrom 链与 prevFrom 链拼接都等于全量事件（任意 limit）', async () => {
    const dir = await tempDir()
    await seedBigSession(dir, 's-big.jsonl', 257)
    await withServer(dir, async (af) => {
      for (const limit of [1, 7, 100, 1000]) {
        // 向前链：from=1 起步，跟着 nextFrom 走到 null
        const forward: SessionEvent[] = []
        let from: number | null = 1
        while (from !== null) {
          const res = await af(`/page?session=s-big.jsonl&limit=${limit}&from=${from}`)
          expect(res.status).toBe(200)
          const page = (await res.json()) as PageResponse
          forward.push(...page.events)
          from = page.nextFrom
        }
        expect(forward.map((e) => e.seq)).toEqual(Array.from({ length: 257 }, (_, i) => i + 1))

        // 向后链：缺省（末页）起步，跟着 prevBefore 链（prevFrom = 上一页的 before 值）走到 null
        const backward: SessionEvent[] = []
        const first = (await (await af(`/page?session=s-big.jsonl&limit=${limit}`)).json()) as PageResponse
        backward.unshift(...first.events)
        let prev: number | null = first.prevFrom
        while (prev !== null) {
          const res = await af(`/page?session=s-big.jsonl&limit=${limit}&before=${prev}`)
          const page = (await res.json()) as PageResponse
          backward.unshift(...page.events)
          prev = page.prevFrom
        }
        expect(backward.map((e) => e.seq)).toEqual(Array.from({ length: 257 }, (_, i) => i + 1))
      }
    })
  }, 30_000)

  it('★ 缺省形态 = 末尾 limit 条（入口页一次一跳）；prevFrom/nextFrom 如实', async () => {
    const dir = await tempDir()
    await seedBigSession(dir, 's-tail.jsonl', 50)
    await withServer(dir, async (af) => {
      const res = await af('/page?session=s-tail.jsonl') // 缺省 limit=100 > 50 → 全量
      const page = (await res.json()) as PageResponse
      expect(page.events).toHaveLength(50)
      expect(page.firstSeq).toBe(1)
      expect(page.lastSeq).toBe(50)
      expect(page.total).toBe(50)
      expect(page.prevFrom).toBeNull()
      expect(page.nextFrom).toBeNull()

      const res2 = await af('/page?session=s-tail.jsonl&limit=20')
      const tail = (await res2.json()) as PageResponse
      expect(tail.events.map((e) => e.seq)).toEqual([31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50])
      expect(tail.firstSeq).toBe(31)
      expect(tail.prevFrom).toBe(31) // 上一页的 before 值 = 本页首条 seq（排他终点语义）
      expect(tail.nextFrom).toBeNull()

      // 上一页：before=31、limit=20 → [11, 31)（排他终点，钳位也不重叠）
      const earlier = (await (await af('/page?session=s-tail.jsonl&limit=20&before=31')).json()) as PageResponse
      expect(earlier.events.map((e) => e.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 11))
      expect(earlier.prevFrom).toBe(11)
      // 首页：before=11、limit=20 → [1, 11)（窗口起点钳 1，自然变短不重叠）
      const head = (await (await af('/page?session=s-tail.jsonl&limit=20&before=11')).json()) as PageResponse
      expect(head.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
      expect(head.prevFrom).toBeNull()
    })
  })

  it('★ 页事件 fold 与 EventLog.restore 态逐字一致（页与 SSE 是同一份事件真值）', async () => {
    const dir = await tempDir()
    await seedBigSession(dir, 's-fold.jsonl', 123)
    await withServer(dir, async (af) => {
      const all: SessionEvent[] = []
      let from: number | null = 1
      while (from !== null) {
        const page = (await (await af(`/page?session=s-fold.jsonl&limit=10&from=${from}`)).json()) as PageResponse
        all.push(...page.events)
        from = page.nextFrom
      }
      const log = await EventLog.restore(join(dir, '.daluo', 'sessions', 's-fold.jsonl'), { onTruncated: () => undefined })
      expect(foldSession(all)).toEqual(log.state) // messages + 全部投影字段逐字一致
    })
  })

  it('★ 参数门：limit/from 非法、session 越界 → 400（不静默回落）', async () => {
    const dir = await tempDir()
    await seedBigSession(dir, 's-gate.jsonl', 5)
    await withServer(dir, async (af) => {
      for (const q of ['limit=0', 'limit=-3', 'limit=abc', 'limit=1001', 'from=0', 'from=-1', 'from=1.5', 'before=0', 'before=-2']) {
        const res = await af(`/page?session=s-gate.jsonl&${q}`)
        expect(res.status, q).toBe(400)
      }
      const both = await af('/page?session=s-gate.jsonl&from=1&before=10')
      expect(both.status).toBe(400) // 两个方向的游标同传 = 二义性，fail loud
      const evil = await af('/page?session=..%2Fconfig.json')
      expect(evil.status).toBe(400)
    })
  })

  it('空会话 / from 越界：空页但 total 如实（客户端可算回窗口）', async () => {
    const dir = await tempDir()
    await seedBigSession(dir, 's-gate2.jsonl', 3) // 只有 3 条：from 越界 → 空页
    await withServer(dir, async (af) => {
      // s-empty.jsonl 不存在：/events 语义是等待；分页是读侧 → 空页 + total 0（与 ls 的空目录语义一致）
      const res = await af('/page?session=s-empty.jsonl')
      expect(res.status).toBe(200)
      const page = (await res.json()) as PageResponse
      expect(page.events).toEqual([])
      expect(page.total).toBe(0)
      expect(page.nextFrom).toBeNull()
      expect(page.prevFrom).toBeNull()

      const beyond = (await (await af('/page?session=s-gate2.jsonl&from=999&limit=5')).json()) as PageResponse
      expect(beyond).toMatchObject({ events: [], total: 3, firstSeq: null, nextFrom: null })
    })
  })
})
