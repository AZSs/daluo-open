import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 侧文件并发（GitHub #132 / #131 / #130）：`/settings`、`/reminders`、`/read-position`
 * 都是「读整份 JSON → 改一块 → 原子替换整份」。原子写只防半截，不防丢更新；
 * 这里用真 HTTP 并发证明**成功的更新必须全部保留**。
 */
const dirs: string[] = []
afterEach(async () => {
  const { rm } = await import('node:fs/promises')
  await Promise.all(dirs.map(async (d) => {
    try {
      await rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    } catch {
      /* 并发写者还在里面写：放弃清理 */
    }
  }))
  dirs.length = 0
})

async function start(): Promise<{ base: string; cookie: string; cfg: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-side-'))
  dirs.push(dir)
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-side-cfg-'))
  dirs.push(cfg)
  const h = createDaluoServer({ llm: new LlmClient({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', model: 'm' }), cwd: dir, configHome: cfg })
  await new Promise<void>((resolve) => h.listen(0, '127.0.0.1', resolve))
  const port = (h.address() as AddressInfo).port
  const auth = await fetch(`http://127.0.0.1:${port}/auth`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: h.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base: `http://127.0.0.1:${port}`, cookie, cfg, close: async () => { await new Promise<void>((r) => { h.close(() => { r() }) }) } }
}

describe('侧文件并发读改写不丢更新', () => {
  it('★ #132 并发 POST /settings 改不同键：所有成功更新都保留', async () => {
    const s = await start()
    try {
      const post = (body: Record<string, unknown>): Promise<Response> => fetch(`${s.base}/settings`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const patches = [
        { theme: 'dark' },
        { fontSize: 18 },
        { scale: 1.5 },
        { sendWhileBusy: 'steering' },
        { processDisplay: 'expand' },
        { goalMode: 'on' },
      ]
      const rs = await Promise.all(patches.map(post))
      expect(rs.map((r) => r.status), '每个局部更新都成功').toEqual(patches.map(() => 200))
      const raw = JSON.parse(await readFile(join(s.cfg, 'settings.json'), 'utf8')) as { values: Record<string, unknown> }
      expect(raw.values['ui.theme']).toBe('dark')
      expect(raw.values['ui.fontSize']).toBe(18)
      expect(raw.values['ui.scale']).toBe(1.5)
      expect(raw.values['ui.sendWhileBusy']).toBe('steering')
      expect(raw.values['ui.processDisplay']).toBe('expand')
      expect(raw.values['ui.goalMode']).toBe('on')
    } finally {
      await s.close()
    }
  })

  it('★ #132 原样最小场景 ×5：theme 与 fontSize 两键并发，每轮都两键俱在', async () => {
    const s = await start()
    try {
      const post = (body: Record<string, unknown>): Promise<Response> => fetch(`${s.base}/settings`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const 设置文件 = join(s.cfg, 'settings.json')
      for (let round = 0; round < 5; round += 1) {
        // 每轮从空设置开始：否则第一轮写入后，后续轮即使丢更新也会“看起来两键都在”。
        const { rm } = await import('node:fs/promises')
        await rm(设置文件, { force: true })
        const rs = await Promise.all([post({ theme: 'dark' }), post({ fontSize: 22 })])
        expect(rs.map((r) => r.status), `第 ${round + 1} 轮两个 patch 都应 200`).toEqual([200, 200])
        const raw = JSON.parse(await readFile(设置文件, 'utf8')) as { values: Record<string, unknown> }
        expect(raw.values['ui.theme'], `第 ${round + 1} 轮 theme 必须保留`).toBe('dark')
        expect(raw.values['ui.fontSize'], `第 ${round + 1} 轮 fontSize 必须按范围规则归一为 18`).toBe(18)
      }
    } finally {
      await s.close()
    }
  })

  it('★ #132 同源写者：/sessions/order 与 /settings 并发也不能抹掉设置键', async () => {
    const s = await start()
    try {
      const settingsPatches = [
        { theme: 'dark' },
        { fontSize: 18 },
        { scale: 1.5 },
        { sendWhileBusy: 'steering' },
        { processDisplay: 'expand' },
        { goalMode: 'on' },
      ]
      const settingsRs = settingsPatches.map((body) => fetch(`${s.base}/settings`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }))
      const orderRs = Array.from({ length: 6 }, (_, i) => fetch(`${s.base}/sessions/order`, {
        method: 'PUT',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ names: [`${i}.jsonl`] }),
      }))
      const rs = await Promise.all([...settingsRs, ...orderRs])
      expect(rs.map((r) => r.status), '所有写请求都成功').toEqual(rs.map(() => 200))
      const raw = JSON.parse(await readFile(join(s.cfg, 'settings.json'), 'utf8')) as { values: Record<string, unknown> }
      expect(raw.values['ui.theme']).toBe('dark')
      expect(raw.values['ui.fontSize']).toBe(18)
      expect(raw.values['ui.scale']).toBe(1.5)
      expect(raw.values['ui.sendWhileBusy']).toBe('steering')
      expect(raw.values['ui.processDisplay']).toBe('expand')
      expect(raw.values['ui.goalMode']).toBe('on')
      expect(raw.values['ui.sessionOrder'], '同源写者的键也要在').toBeDefined()
      const 顺序 = raw.values['ui.sessionOrder'] as Record<string, string[]>
      const 排好 = Object.values(顺序)[0]!
      expect(Array.isArray(排好)).toBe(true)
      expect(排好).toHaveLength(1)
      expect(Array.from({ length: 6 }, (_, i) => `${i}.jsonl`)).toContain(排好[0])
    } finally {
      await s.close()
    }
  })

  it('★ #131 并发 POST /reminders 新增不同 id：两条都保留', async () => {
    const s = await start()
    try {
      const 未来 = new Date(Date.now() + 3_600_000).toISOString()
      const ids = Array.from({ length: 6 }, (_, i) => `r${i}`)
      const rs = await Promise.all(ids.map((id) => fetch(`${s.base}/reminders`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ id, at: 未来, text: id }),
      })))
      expect(rs.map((r) => r.status), '每个新增都成功').toEqual(ids.map(() => 200))
      const raw = JSON.parse(await readFile(join(s.cfg, 'reminders.json'), 'utf8')) as { reminders: { id: string }[] }
      expect(raw.reminders.map((r) => r.id).sort()).toEqual([...ids].sort())
    } finally {
      await s.close()
    }
  })

  it('★ #131 原样最小场景 ×5：两个 id 并发新增，每轮两条都保留', async () => {
    const s = await start()
    try {
      const 提醒文件 = join(s.cfg, 'reminders.json')
      const { rm } = await import('node:fs/promises')
      for (let round = 0; round < 5; round += 1) {
        await rm(提醒文件, { force: true })
        const 未来 = new Date(Date.now() + 3_600_000).toISOString()
        const rs = await Promise.all(['a', 'b'].map((id) => fetch(`${s.base}/reminders`, {
          method: 'POST',
          headers: { cookie: s.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ id, at: 未来, text: id }),
        })))
        expect(rs.map((r) => r.status), `第 ${round + 1} 轮两个新增都应 200`).toEqual([200, 200])
        const raw = JSON.parse(await readFile(提醒文件, 'utf8')) as { reminders: { id: string }[] }
        expect(raw.reminders.map((r) => r.id).sort(), `第 ${round + 1} 轮 a/b 都必须保留`).toEqual(['a', 'b'])
      }
    } finally {
      await s.close()
    }
  })

  it('★ #131 并发 DELETE 与 ack：已删除的删掉、已确认的留下 firedAt，互不覆盖', async () => {
    const s = await start()
    try {
      const 未来 = new Date(Date.now() + 3_600_000).toISOString()
      const ids = Array.from({ length: 6 }, (_, i) => `x${i}`)
      for (const id of ids) {
        const r = await fetch(`${s.base}/reminders`, {
          method: 'POST',
          headers: { cookie: s.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ id, at: 未来, text: id }),
        })
        expect(r.status).toBe(200)
      }
      const 删 = ids.slice(0, 3).map((id) => fetch(`${s.base}/reminders?id=${id}`, { method: 'DELETE', headers: { cookie: s.cookie } }))
      const 确认 = ids.slice(3).map((id) => fetch(`${s.base}/reminders/ack`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      }))
      const rs = await Promise.all([...删, ...确认])
      expect(rs.map((r) => r.status)).toEqual(rs.map(() => 200))
      const raw = JSON.parse(await readFile(join(s.cfg, 'reminders.json'), 'utf8')) as { reminders: { id: string; firedAt?: string }[] }
      expect(raw.reminders.map((r) => r.id).sort()).toEqual(ids.slice(3).sort())
      expect(raw.reminders.every((r) => typeof r.firedAt === 'string'), 'ack 的 firedAt 没被删请求覆盖').toBe(true)
    } finally {
      await s.close()
    }
  })

  it('★ #130 原样最小场景 ×5：a/b 两个会话并发，每轮读位都保留', async () => {
    const s = await start()
    try {
      const 读位文件 = join(s.cfg, 'read-positions.json')
      const { rm } = await import('node:fs/promises')
      for (let round = 0; round < 5; round += 1) {
        await rm(读位文件, { force: true })
        const rs = await Promise.all(['a.jsonl', 'b.jsonl'].map((session) => fetch(`${s.base}/read-position`, {
          method: 'POST',
          headers: { cookie: s.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ session, seq: 1, visible: 1 }),
        })))
        expect(rs.map((r) => r.status), `第 ${round + 1} 轮两个更新都应 200`).toEqual([200, 200])
        const raw = JSON.parse(await readFile(读位文件, 'utf8')) as { sessions: Record<string, unknown> }
        expect(Object.keys(raw.sessions).sort(), `第 ${round + 1} 轮 a/b 读位都必须保留`).toEqual(['a.jsonl', 'b.jsonl'])
      }
    } finally {
      await s.close()
    }
  })

  it('★ #130 并发 POST /read-position 记不同会话：所有读位都保留', async () => {
    const s = await start()
    try {
      const sessions = Array.from({ length: 6 }, (_, i) => `s${i}.jsonl`)
      const rs = await Promise.all(sessions.map((session) => fetch(`${s.base}/read-position`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ session, seq: 1, visible: 1 }),
      })))
      expect(rs.map((r) => r.status), '每个读位更新都成功').toEqual(sessions.map(() => 200))
      const raw = JSON.parse(await readFile(join(s.cfg, 'read-positions.json'), 'utf8')) as { sessions: Record<string, unknown> }
      expect(Object.keys(raw.sessions).sort()).toEqual([...sessions].sort())
    } finally {
      await s.close()
    }
  })
})
