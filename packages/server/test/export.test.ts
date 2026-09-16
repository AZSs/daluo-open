import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 会话日志导出（spec/session-export.md）：**原样回吐文件字节**——判据是「与 JSONL 真相逐字一致」。
 * 反过来说：任何「读进来再序列化回去」的实现都会丢首行格式头，判据 1 会当场抓住。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-export-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function startServer(cwd: string): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

describe('会话日志导出（spec/session-export.md）', () => {
  it('★ 判据 1：导出与磁盘上的 JSONL **逐字节一致**（含首行格式头）', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      const session = 's-export.jsonl'
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '说句话', logFile: session }),
      })
      const onDisk = await readFile(join(dir, '.daluo', 'sessions', session))
      const res = await fetch(`${h.base}/sessions/export?session=${session}`, { headers: { cookie: h.cookie } })
      expect(res.status).toBe(200)
      const exported = Buffer.from(await res.arrayBuffer())
      expect(exported.equals(onDisk)).toBe(true) // 逐字节：不是「看起来一样」
      expect(exported.toString('utf8').split('\n')[0]).toContain('$daluoFormat') // 格式头必须还在（重新序列化会丢它）
      expect(onDisk.byteLength).toBeGreaterThan(0)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 2：导出的字节能**原样回灌**（restore 后事件序列与原文件一致）', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      const session = 's-reimport.jsonl'
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '再写一条', logFile: session }),
      })
      const res = await fetch(`${h.base}/sessions/export?session=${session}`, { headers: { cookie: h.cookie } })
      const bytes = Buffer.from(await res.arrayBuffer())
      const copy = join(dir, 'copy.jsonl')
      await writeFile(copy, bytes)
      const original = await EventLog.restore(join(dir, '.daluo', 'sessions', session))
      const reimported = await EventLog.restore(copy)
      expect(reimported.snapshot().map((e) => e.type)).toEqual(original.snapshot().map((e) => e.type))
      expect(reimported.state.sessionId).toBe(original.state.sessionId)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 3：门与认证——越界 400 / 无 cookie 401 / 缺参 400 / 不存在 404', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      const session = 's-gate.jsonl'
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: 'x', logFile: session }),
      })
      const url = (q: string): string => `${h.base}/sessions/export?session=${encodeURIComponent(q)}`
      expect((await fetch(url(session))).status).toBe(401) // 无 cookie
      for (const bad of ['../config.json', 'sub/x.jsonl', '/etc/passwd', 'x.txt', '']) {
        const res = await fetch(url(bad), { headers: { cookie: h.cookie } })
        expect(res.status, `越界应 400：${bad}`).toBe(400)
      }
      expect((await fetch(url('s-not-there.jsonl'), { headers: { cookie: h.cookie } })).status).toBe(404)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('判据 4：响应头（下载语义 + 正确的 basename）', async () => {
    const dir = await tempDir()
    const h = await startServer(dir)
    try {
      const session = 's-headers.jsonl'
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: 'x', logFile: session }),
      })
      const res = await fetch(`${h.base}/sessions/export?session=${session}`, { headers: { cookie: h.cookie } })
      expect(res.headers.get('content-type')).toContain('application/x-ndjson')
      expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${session}"`)
      expect(Number(res.headers.get('content-length'))).toBeGreaterThan(0)
    } finally {
      await h.close()
    }
  }, 60_000)
})
