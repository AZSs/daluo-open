import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * **[AC-63] `POST /sessions` 建空会话（`D-27`）**。
 *
 * 为什么需要：`POST /chat` **阻塞到整轮结束**才返回 `logFile` ⇒ 「从空态发一句话」
 * 之前只能等跑完才开标签页（真实现场：服务端在跑、界面停在空态）。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map(async (d) => { try { await rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }) } catch { /* 并发写者还在写 */ } }))
  dirs.length = 0
})

async function start(): Promise<{ base: string; cookie: string; dir: string; close: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-sc-'))
  dirs.push(dir)
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-sc-cfg-'))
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
  return { base: `http://127.0.0.1:${port}`, cookie, dir, close: async () => { await new Promise<void>((r) => { h.close(() => { r() }) }) } }
}

describe('[AC-63] 建空会话', () => {
  it('★ 返回 logFile/sessionId，且**真的落盘**了一条 `session/created`', async () => {
    const s = await start()
    try {
      const r = await fetch(`${s.base}/sessions`, { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'application/json' }, body: '{}' })
      expect(r.status).toBe(200)
      const 体 = (await r.json()) as { logFile: string; sessionId: string }
      expect(体.logFile).toMatch(/^s-\d+\.jsonl$/u)
      expect(体.sessionId).toMatch(/^s-\d+$/u)
      const 文件 = join(s.dir, '.daluo', 'sessions', 体.logFile)
      expect(existsSync(文件), '★ 文件必须真的建出来').toBe(true)
      const 行 = (await readFile(文件, 'utf8')).trim().split('\n').filter((l) => l !== '')
      // 首行是日志格式头（`{"$daluoFormat":1}`），事件在它之后
      const 事件行 = 行.filter((l) => !l.includes('$daluoFormat'))
      expect(事件行, '★ 空会话应恰有一条事件').toHaveLength(1)
      const 事件 = JSON.parse(事件行[0]!) as { type: string; sessionId: string }
      expect(事件.type).toBe('session/created')
      expect(事件.sessionId).toBe(体.sessionId)
    } finally {
      await s.close()
    }
  })

  it('★ 两次调用 ⇒ **两个不同**会话（不许复用同一个文件）', async () => {
    const s = await start()
    try {
      const 发 = async (): Promise<string> => {
        const r = await fetch(`${s.base}/sessions`, { method: 'POST', headers: { cookie: s.cookie, 'content-type': 'application/json' }, body: '{}' })
        return ((await r.json()) as { logFile: string }).logFile
      }
      const a = await 发()
      const b = await 发()
      expect(a).not.toBe(b)
    } finally {
      await s.close()
    }
  })
})
