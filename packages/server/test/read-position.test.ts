import { mkdtemp, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * **[AC-37] 会话读位端点（`D-17`）**：真起 server、走真 HTTP。
 * 判据只钉服务端那一半（存哪、形状、覆盖）—— 前端接线由 web 侧判据管。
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
  const dir = await mkdtemp(join(tmpdir(), 'daluo-rp-'))
  dirs.push(dir)
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-rp-cfg-'))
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

describe('[AC-37] 读位端点：存服务端、可覆盖、形状校验', () => {
  it('★ 没记过 ⇒ `position: null`（不是 404，也不是空对象）', async () => {
    const s = await start()
    try {
      const r = await fetch(`${s.base}/read-position?session=s1.jsonl`, { headers: { cookie: s.cookie } })
      expect(r.status).toBe(200)
      expect((await r.json()) as unknown).toEqual({ position: null })
    } finally {
      await s.close()
    }
  })

  it('★ 记一次再读回：值对得上，且**真落了盘**（服务端，不是浏览器本地）', async () => {
    const s = await start()
    try {
      const 写 = await fetch(`${s.base}/read-position`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ session: 's1.jsonl', seq: 42, visible: 3 }),
      })
      expect(写.status).toBe(200)
      const 回 = (await (await fetch(`${s.base}/read-position?session=s1.jsonl`, { headers: { cookie: s.cookie } })).json()) as {
        position: { seq: number; visible: number } | null
      }
      expect(回.position).toMatchObject({ seq: 42, visible: 3 })

      const 文件 = join(s.cfg, 'read-positions.json')
      expect(existsSync(文件), '★ 读位要落服务端文件（换机器才跟着走）').toBe(true)
      expect(await readFile(文件, 'utf8')).toContain('s1.jsonl')
    } finally {
      await s.close()
    }
  })

  it('★ 同一条会话再记 ⇒ **覆盖**（滚动一直在变，不许越存越多）', async () => {
    const s = await start()
    try {
      const post = async (seq: number): Promise<void> => {
        await fetch(`${s.base}/read-position`, {
          method: 'POST',
          headers: { cookie: s.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ session: 's1.jsonl', seq, visible: 2 }),
        })
      }
      await post(10)
      await post(20)
      const 回 = (await (await fetch(`${s.base}/read-position?session=s1.jsonl`, { headers: { cookie: s.cookie } })).json()) as {
        position: { seq: number } | null
      }
      expect(回.position?.seq).toBe(20)
      const 文件 = JSON.parse(await readFile(join(s.cfg, 'read-positions.json'), 'utf8')) as { sessions: Record<string, unknown> }
      expect(Object.keys(文件.sessions)).toEqual(['s1.jsonl'])
    } finally {
      await s.close()
    }
  })

  it('★ 坏输入一律 400 并说清缺什么（不是 500）', async () => {
    const s = await start()
    try {
      const 缺会话 = await fetch(`${s.base}/read-position`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ seq: 1, visible: 1 }),
      })
      expect(缺会话.status).toBe(400)
      expect(((await 缺会话.json()) as { error: string }).error).toContain('session')

      const 坏seq = await fetch(`${s.base}/read-position`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ session: 's', seq: -1, visible: 1 }),
      })
      expect(坏seq.status).toBe(400)

      const 坏visible = await fetch(`${s.base}/read-position`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ session: 's', seq: 1, visible: 0 }),
      })
      expect(坏visible.status).toBe(400)

      const 非JSON = await fetch(`${s.base}/read-position`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: '{',
      })
      expect(非JSON.status).toBe(400)

      const 缺session参数 = await fetch(`${s.base}/read-position`, { headers: { cookie: s.cookie } })
      expect(缺session参数.status).toBe(400)
    } finally {
      await s.close()
    }
  })
})
