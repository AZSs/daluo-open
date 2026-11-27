import { mkdtemp } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * **[AC-40] `/reminders` 端点（`D-16`）**：真起 server、走真 HTTP。
 * **没有「执行」这个动作** —— 用户定的边界：无人看守时自动跑命令不可接受。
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
  const dir = await mkdtemp(join(tmpdir(), 'daluo-rm-'))
  dirs.push(dir)
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-rm-cfg-'))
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

describe('[AC-40] 提醒端点：加/列/确认/删，形状校验', () => {
  it('★ 加一条未来提醒 ⇒ 列表里有它但 `due` 里没有；真落盘', async () => {
    const s = await start()
    try {
      const 未来 = new Date(Date.now() + 3_600_000).toISOString()
      const 加 = await fetch(`${s.base}/reminders`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'r1', at: 未来, text: '开会' }),
      })
      expect(加.status).toBe(200)
      const 列 = (await (await fetch(`${s.base}/reminders`, { headers: { cookie: s.cookie } })).json()) as {
        reminders: { id: string }[]
        due: { id: string }[]
      }
      expect(列.reminders.map((r) => r.id)).toEqual(['r1'])
      expect(列.due, '★ 未到点不该出现在 due 里').toEqual([])
      expect(existsSync(join(s.cfg, 'reminders.json')), '★ 要落服务端文件').toBe(true)
    } finally {
      await s.close()
    }
  })

  it('★ 过去的提醒 ⇒ 出现在 `due`；确认后不再 due（这就是"只提醒"的收口）', async () => {
    const s = await start()
    try {
      const 过去 = new Date(Date.now() - 60_000).toISOString()
      await fetch(`${s.base}/reminders`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'r2', at: 过去, text: '该喝水了' }),
      })
      const 列1 = (await (await fetch(`${s.base}/reminders`, { headers: { cookie: s.cookie } })).json()) as { due: { id: string }[] }
      expect(列1.due.map((r) => r.id)).toEqual(['r2'])

      const 确认 = await fetch(`${s.base}/reminders/ack`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'r2' }),
      })
      expect(确认.status).toBe(200)
      const 列2 = (await (await fetch(`${s.base}/reminders`, { headers: { cookie: s.cookie } })).json()) as { due: unknown[] }
      expect(列2.due).toEqual([])
    } finally {
      await s.close()
    }
  })

  it('★ 删得掉；坏输入 400 且说清缺什么', async () => {
    const s = await start()
    try {
      const 未来 = new Date(Date.now() + 1000).toISOString()
      await fetch(`${s.base}/reminders`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'r3', at: 未来, text: 'x' }),
      })
      const 删 = await fetch(`${s.base}/reminders?id=r3`, { method: 'DELETE', headers: { cookie: s.cookie } })
      expect(删.status).toBe(200)
      const 列 = (await (await fetch(`${s.base}/reminders`, { headers: { cookie: s.cookie } })).json()) as { reminders: unknown[] }
      expect(列.reminders).toEqual([])

      for (const body of [
        { at: 未来, text: 'x' }, // 缺 id
        { id: 'a', at: '不是时间', text: 'x' }, // 坏时间
        { id: 'a', at: 未来, text: '  ' }, // 空文本
      ]) {
        const r = await fetch(`${s.base}/reminders`, {
          method: 'POST',
          headers: { cookie: s.cookie, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        expect(r.status, JSON.stringify(body)).toBe(400)
      }
      expect((await fetch(`${s.base}/reminders?id=`, { method: 'DELETE', headers: { cookie: s.cookie } })).status).toBe(400)
      expect((await fetch(`${s.base}/reminders/ack`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })).status).toBe(400)
    } finally {
      await s.close()
    }
  })

  it('★ **没有「执行」动作**：POST /reminders/run 之类不存在（404）', async () => {
    const s = await start()
    try {
      for (const p of ['/reminders/run', '/reminders/trigger', '/reminders/fire']) {
        const r = await fetch(`${s.base}${p}`, { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'application/json' }, body: '{}' })
        expect(r.status, p).toBe(404)
      }
    } finally {
      await s.close()
    }
  })
})
