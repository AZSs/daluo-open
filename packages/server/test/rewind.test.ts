import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 会话回退的 HTTP 面（P1-73 Web 侧 Rewind，`spec/workspace-rewind.md`）：
 * `GET /revert`（只读锚点）、`POST /revert {plan:true}`（只读计划）、`POST /revert`（真回退 → 新会话）。
 *
 * 判据：真跑一轮 `/chat` 产出会话 → 锚点可列 / 计划是 boundary / 真回退产出**新**会话且源日志一字节不动。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map(async (d) => {
    try {
      await rm(d, { recursive: true, force: true })
    } catch {
      /* 尽力而为 */
    }
  }))
  dirs.length = 0
})

async function 起服务(): Promise<{ base: string; cookie: string; dir: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-rewind-'))
  dirs.push(dir)
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-rewind-cfg-'))
  dirs.push(cfg)
  const fetchMock = async (): Promise<Response> => new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const h = createDaluoServer({
    llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch),
    cwd: dir,
    configHome: cfg,
  })
  await new Promise<void>((resolve) => h.listen(0, '127.0.0.1', resolve))
  const port = (h.address() as AddressInfo).port
  const auth = await fetch(`http://127.0.0.1:${port}/auth`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: h.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base: `http://127.0.0.1:${port}`, cookie, dir, close: async () => { await new Promise<void>((r) => h.close(() => r())) } }
}

async function post(s: { base: string; cookie: string }, path: string, body: unknown): Promise<Response> {
  return fetch(`${s.base}${path}`, { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

describe('会话回退（Rewind）HTTP 面', () => {
  it('★ 锚点可列 → 计划 boundary → 真回退产出新会话；源日志一字节不动', async () => {
    const s = await 起服务()
    try {
      const 聊 = await post(s, '/chat', { prompt: '你好' })
      expect(聊.status).toBe(200)
      const { logFile } = (await 聊.json()) as { logFile: string }
      const 源路径 = join(s.dir, '.daluo', 'sessions', logFile)
      const 源前 = await stat(源路径)

      const 锚点 = await fetch(`${s.base}/revert?session=${encodeURIComponent(logFile)}`, { headers: { cookie: s.cookie } })
      expect(锚点.status).toBe(200)
      const 锚点数据 = (await 锚点.json()) as { session: string; plans: { toSeq: number; strategy: string; detail: string }[]; total: number }
      expect(锚点数据.session).toBe(logFile)
      expect(锚点数据.total).toBeGreaterThanOrEqual(2)
      expect(锚点数据.plans.length).toBeGreaterThanOrEqual(1)
      const to = 锚点数据.plans[0]!.toSeq

      const 计划 = await post(s, '/revert', { session: logFile, to, plan: true })
      expect(计划.status).toBe(200)
      const 计划数据 = (await 计划.json()) as { plan: { status: string; detail: string }; applied: boolean }
      expect(计划数据.applied).toBe(false)
      expect(计划数据.plan.status).toBe('boundary')

      const 真回 = await post(s, '/revert', { session: logFile, to })
      expect(真回.status).toBe(200)
      const 真数据 = (await 真回.json()) as { applied: boolean; logFile: string; toSeq: number }
      expect(真数据.applied).toBe(true)
      expect(真数据.toSeq).toBe(to)
      expect(真数据.logFile).not.toBe(logFile)

      const 新原文 = await readFile(join(s.dir, '.daluo', 'sessions', 真数据.logFile), 'utf8')
      expect(新原文.trim().split('\n').length).toBeGreaterThan(1)
      const 源后 = await stat(源路径)
      expect(源后.size).toBe(源前.size) // 源会话只读
    } finally {
      await s.close()
    }
  })

  it('参数/路径门：不存在的会话 404、不给 to 400、坏 body 400', async () => {
    const s = await 起服务()
    try {
      const 不存在 = await fetch(`${s.base}/revert?session=${encodeURIComponent('s-nope.jsonl')}`, { headers: { cookie: s.cookie } })
      expect(不存在.status).toBe(404)
      const 缺to = await post(s, '/revert', { session: 's-x.jsonl' })
      expect(缺to.status).toBe(400)
      const 坏 = await fetch(`${s.base}/revert`, { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'application/json' }, body: 'nope' })
      expect(坏.status).toBe(400)
      const 越界 = await post(s, '/revert', { session: '../x.jsonl', to: 1 })
      expect(越界.status).toBe(400)
    } finally {
      await s.close()
    }
  })
})
