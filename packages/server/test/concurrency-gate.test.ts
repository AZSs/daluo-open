import { mkdtemp, readdir, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer, resolvePublicTrust } from '../src/server.ts'
import { concurrencyVerdict, createRunAdmission, DEFAULT_MAX_CONCURRENT_RUNS_EXTERNAL, parseMaxConcurrentRuns } from '../src/concurrency.ts'

/**
 * **会话级并发闸**（`spec/web-concurrency.md`，2026-12-02，下游审查清单 #5）：`POST /chat` 的准入上限。
 * 判据全部**真起服务 + 真发请求**：闸的价值在「满了会拒、拒了不留痕、没满照常」，纯函数断言证明不了。
 */

const TOKEN = 't'.repeat(40)
const dirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 可控闸门：所有 model 请求都等这次 `release()`（制造「长跑中的 run」）。 */
function 闸门Llm(): { llm: LlmClient; release: () => void; calls: () => number } {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  let n = 0
  const fetchMock = vi.fn(async () => {
    n += 1
    await gate
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch), release, calls: () => n }
}

interface Handle { base: string; cwd: string; runs: { list: (f?: { status?: string }) => unknown[] }; release: () => void; close: () => Promise<void> }
async function 起(env: Record<string, string>, 对外 = false): Promise<Handle> {
  const cwd = await mkdtemp(join(tmpdir(), 'daluo-conc-'))
  dirs.push(cwd)
  const { llm, release } = 闸门Llm()
  const server = createDaluoServer({
    llm, cwd, guardian: false, configHome: join(cwd, 'cfg'), launchToken: TOKEN, env,
    ...(对外 ? { trust: resolvePublicTrust({ origin: 'https://qtp-sandbox-1.demo.corp' })! } : {}),
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    cwd,
    runs: server.runs as unknown as Handle['runs'],
    release,
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) },
  }
}

const 发 = (h: Handle, body: Record<string, unknown>): Promise<Response> =>
  fetch(`${h.base}/chat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) })

/**
 * 发起但**不等待**（这些用例只关心「它进去了」）。收尾 `closeAllConnections()` 会让未完成的 fetch reject——
 * 不接就是未处理 rejection（全量里会记成 Errors 并让闸变红）。所以这里统一吞掉。
 */
const 发起 = (h: Handle, body: Record<string, unknown>): void => { void 发(h, body).catch(() => undefined) }

/** 等到活跃 run 数达到 n（闸读的就是这个）。 */
async function 等到活跃(h: Handle, n: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (h.runs.list({ status: 'running' }).length >= n) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`等不到 ${n} 条活跃 run`)
}

describe('会话级并发闸（spec/web-concurrency.md）', () => {
  it('[AC-1b] ★ 两个 /chat 同时到达、上限 1：恰好一个进入，另一个 429（原子占位）', async () => {
    const h = await 起({ DALUO_SERVE_MAX_CONCURRENT_RUNS: '1' })
    try {
      const 两个 = Promise.all([
        发(h, { prompt: 'A', logFile: 'a.jsonl' }),
        发(h, { prompt: 'B', logFile: 'b.jsonl' }),
      ])
      await 等到活跃(h, 1)
      // 给第二个请求足够时间走完准入；错误的“先数后注册”会让它也进来。
      await new Promise((r) => setTimeout(r, 100))
      expect(h.runs.list({ status: 'running' }), '上限 1 时 running 不能变成 2').toHaveLength(1)
      h.release()
      const [甲, 乙] = await 两个
      expect([甲.status, 乙.status].sort()).toEqual([200, 429])
      const 被拒 = 甲.status === 429 ? 甲 : 乙
      expect((await 被拒.json() as { code?: string }).code).toBe('too-many-requests')
      const 会话目录 = join(h.cwd, '.daluo', 'sessions')
      const 文件 = (await readdir(会话目录).catch(() => [] as string[])).filter((f) => f.endsWith('.jsonl'))
      expect(文件, '被拒请求不建会话').toHaveLength(1)
    } finally {
      h.release()
      await h.close()
    }
  })

  it('[AC-1c] ★ 准入预留位在 400 早退后释放：坏请求不能永久占槽', async () => {
    const h = await 起({ DALUO_SERVE_MAX_CONCURRENT_RUNS: '1' })
    try {
      const 坏 = await fetch(`${h.base}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
        body: '{bad json',
      })
      expect(坏.status).toBe(400)
      发起(h, { prompt: 'A', logFile: 'a.jsonl' })
      await 等到活跃(h, 1)
      h.release()
    } finally {
      h.release()
      await h.close()
    }
  })

  it('[AC-1] ★ 上限 1 且已有一条在跑 ⇒ 第二条 429 + code + Retry-After + retryAfterSeconds；先那条不受影响', async () => {
    const h = await 起({ DALUO_SERVE_MAX_CONCURRENT_RUNS: '1' })
    try {
      发起(h, { prompt: 'A', logFile: 'a.jsonl' })
      await 等到活跃(h, 1)
      const 第二条 = await 发(h, { prompt: 'B' })
      expect(第二条.status).toBe(429)
      const body = (await 第二条.json()) as { code?: string; retryAfterSeconds?: number; error?: string }
      expect(body.code).toBe('too-many-requests')
      expect(body.retryAfterSeconds).toBeGreaterThan(0)
      expect(第二条.headers.get('retry-after')).toBe(String(body.retryAfterSeconds))
      expect(body.error).toContain('并发上限 1')
      expect(body.error, '要指出另一条正路').toContain('/queue')
      // 先那条照常跑完（429 没有影响它）
      // 第一条仍在跑（429 没有影响它）；收尾直接关服务（它会被 cancel）
      await new Promise((r) => setTimeout(r, 50))
      expect(h.runs.list({ status: 'running' }).length).toBe(1)
    } finally {
      await h.close()
    }
  })

  it('[AC-2] ★ 被拒的请求不留痕：不为它建会话、不占 run 记录', async () => {
    const h = await 起({ DALUO_SERVE_MAX_CONCURRENT_RUNS: '1' })
    try {
      发起(h, { prompt: 'A', logFile: 'a.jsonl' })
      await 等到活跃(h, 1)
      expect((await 发(h, { prompt: 'B', logFile: 'b.jsonl' })).status).toBe(429)
      const 会话目录 = join(h.cwd, '.daluo', 'sessions')
      const 文件 = (await readdir(会话目录).catch(() => [] as string[])).filter((f) => f.endsWith('.jsonl'))
      expect(文件, 'b.jsonl 不该出现（拒绝在读 body 之前）').not.toContain('b.jsonl')
      expect(h.runs.list({ status: 'running' })).toHaveLength(1)
    } finally {
      await h.close()
    }
  })

  it('[AC-3] ★ 上限 2 且只有一条在跑 ⇒ 第二条照常（闸只拦超出上限那条）', async () => {
    const h = await 起({ DALUO_SERVE_MAX_CONCURRENT_RUNS: '2' })
    try {
      发起(h, { prompt: 'A', logFile: 'a.jsonl' })
      await 等到活跃(h, 1)
      发起(h, { prompt: 'B', logFile: 'b.jsonl' })
      await 等到活跃(h, 2) // 第二条真的进去了
      expect(h.runs.list({ status: 'running' })).toHaveLength(2)
    } finally {
      await h.close()
    }
  })

  it('[AC-4] ★ 本机缺省不限：两条慢 run 同时都进得去（行为与改动前逐字相同）', async () => {
    const h = await 起({})
    try {
      发起(h, { prompt: 'A', logFile: 'a.jsonl' })
      发起(h, { prompt: 'B', logFile: 'b.jsonl' })
      await 等到活跃(h, 2)
      expect(h.runs.list({ status: 'running' })).toHaveLength(2)
    } finally {
      await h.close()
    }
  })

  it('[AC-5] ★ 对外模式缺省 4：第 5 条 429', async () => {
    const h = await 起({}, true)
    try {
      for (const i of [1, 2, 3, 4]) 发起(h, { prompt: `P${String(i)}`, logFile: `s${String(i)}.jsonl` })
      await 等到活跃(h, 4)
      const 第五 = await 发(h, { prompt: 'P5' })
      expect(第五.status).toBe(429)
      expect((await 第五.json() as { code?: string }).code).toBe('too-many-requests')
    } finally {
      await h.close()
    }
  })

  it('[AC-6] ★ `0` = 显式不限：三条并发都执行', async () => {
    const h = await 起({ DALUO_SERVE_MAX_CONCURRENT_RUNS: '0' })
    try {
      for (const i of [1, 2, 3]) 发起(h, { prompt: `P${String(i)}`, logFile: `s${String(i)}.jsonl` })
      await 等到活跃(h, 3)
      expect(h.runs.list({ status: 'running' })).toHaveLength(3)
    } finally {
      await h.close()
    }
  })

  it('[AC-7] ★ 非法值装配期抛（装配服务即炸，不是第一次 /chat 才 500）；纯函数同口径', async () => {
    for (const bad of ['-1', 'abc', '1.5', '1e2', ' 2x']) {
      expect(() => parseMaxConcurrentRuns({ DALUO_SERVE_MAX_CONCURRENT_RUNS: bad }, undefined), bad)
        .toThrow(/DALUO_SERVE_MAX_CONCURRENT_RUNS/)
    }
    // 缺省：本机 0（不限）/ 对外 4
    expect(parseMaxConcurrentRuns({}, undefined)).toBe(0)
    expect(parseMaxConcurrentRuns({}, resolvePublicTrust({ origin: 'https://a.example.com' }))).toBe(DEFAULT_MAX_CONCURRENT_RUNS_EXTERNAL)
    expect(parseMaxConcurrentRuns({ DALUO_SERVE_MAX_CONCURRENT_RUNS: ' 2 ' }, undefined)).toBe(2)
    // 装配期：createDaluoServer 里就抛
    expect(() => createDaluoServer({
      llm: 闸门Llm().llm, cwd: dirs[0] ?? tmpdir(), guardian: false, configHome: join(tmpdir(), 'daluo-conc-cfg'),
      env: { DALUO_SERVE_MAX_CONCURRENT_RUNS: 'abc' },
    })).toThrow(/DALUO_SERVE_MAX_CONCURRENT_RUNS/)
  })

  it('[AC-8] ★ `/runs` 带 limit { maxConcurrent, active }；0 表示不限', async () => {
    const h = await 起({ DALUO_SERVE_MAX_CONCURRENT_RUNS: '3' })
    try {
      发起(h, { prompt: 'A', logFile: 'a.jsonl' })
      await 等到活跃(h, 1)
      const res = await fetch(`${h.base}/runs`, { headers: { authorization: `Bearer ${TOKEN}` } })
      const body = (await res.json()) as { limit?: { maxConcurrent: number; active: number }; running?: number }
      expect(body.limit).toEqual({ maxConcurrent: 3, active: 1 })
      expect(body.running).toBe(1)
    } finally {
      await h.close()
    }
  })

  it('[AC-9] ★ 满载时闸先拦：同一会话的重复请求也回 429（闸先于任何会话级判定）', async () => {
    const h = await 起({ DALUO_SERVE_MAX_CONCURRENT_RUNS: '1' })
    try {
      发起(h, { prompt: 'A', logFile: 'same.jsonl' })
      await 等到活跃(h, 1)
      const 同会话 = await 发(h, { prompt: 'A2', logFile: 'same.jsonl' })
      expect(同会话.status, '满载 ⇒ 闸先拦，不论是不是同一会话').toBe(429)
      expect((await 同会话.json() as { code?: string }).code).toBe('too-many-requests')
    } finally {
      await h.close()
    }
  })

  it('[AC-10] ★ 槽位会释放：上限 1，第一条跑完后第二条能进', async () => {
    const { llm, release } = 闸门Llm()
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-conc-rel-'))
    dirs.push(cwd)
    const server = createDaluoServer({ llm, cwd, guardian: false, configHome: join(cwd, 'cfg'), launchToken: TOKEN, env: { DALUO_SERVE_MAX_CONCURRENT_RUNS: '1' } })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const 发到 = (body: unknown): Promise<Response> => fetch(`${base}/chat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) })
    try {
      const 第一条 = 发到({ prompt: 'A', logFile: 'a.jsonl' })
      while (server.runs.list({ status: 'running' }).length < 1) await new Promise((r) => setTimeout(r, 20))
      expect((await 发到({ prompt: 'B' })).status).toBe(429)
      release() // 放行第一条
      const 首 = await 第一条
      expect(首.status).toBe(200)
      // 第一条收尾后槽位释放 ⇒ 第二条能进
      while (server.runs.list({ status: 'running' }).length > 0) await new Promise((r) => setTimeout(r, 20))
      const 第二条 = await 发到({ prompt: 'C', logFile: 'c.jsonl' })
      expect(第二条.status, '槽位没有泄漏').toBe(200)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('★ 纯函数：createRunAdmission 同步占位、满了拒绝、release 后可再占', () => {
    const 闸 = createRunAdmission(() => 0, 1)
    const 甲 = 闸.tryAcquire()
    expect(甲).toMatchObject({ ok: true, active: 0 })
    const 乙 = 闸.tryAcquire()
    expect(乙).toMatchObject({ ok: false, active: 1 })
    if (甲.ok) 甲.release()
    const 丙 = 闸.tryAcquire()
    expect(丙).toMatchObject({ ok: true, active: 0 })
    if (丙.ok) 丙.release()
  })

  it('★ 纯函数：concurrencyVerdict 的三态（未满 / 满了 / 不限）', () => {
    expect(concurrencyVerdict(0, 999)).toEqual({ ok: true })
    expect(concurrencyVerdict(2, 1)).toEqual({ ok: true })
    expect(concurrencyVerdict(2, 2)).toMatchObject({ ok: false })
    expect(concurrencyVerdict(2, 2)).toMatchObject({ retryAfterSeconds: expect.any(Number) })
  })
})
