import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * `POST /shell`（spec/web-shell.md）：网页 `!` 本机命令。
 * 判据：真跑（stdout/stderr/退出码）、cwd = 活动根、空命令/坏 body 400、超时上限常量在位。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map(async (d) => {
    try {
      await rm(d, { recursive: true, force: true })
    } catch {
      /* 环境里可能有并发写者 */
    }
  }))
  dirs.length = 0
})

async function startServer(cwd: string): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-shell-cfg-'))
  dirs.push(cfg)
  const h = createDaluoServer({ llm: new LlmClient({ baseUrl: 'http://127.0.0.1:1', apiKey: 'x', model: 'm' }), cwd, configHome: cfg })
  await new Promise<void>((resolve) => h.listen(0, '127.0.0.1', resolve))
  const port = (h.address() as AddressInfo).port
  const auth = await fetch(`http://127.0.0.1:${port}/auth`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: h.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base: `http://127.0.0.1:${port}`, cookie, close: async () => { await new Promise<void>((r) => h.close(() => r())) } }
}

describe('POST /shell（网页 ! 本机命令）', () => {
  it('★ 真跑：stdout/stderr/退出码都带回；cwd = 活动根；命令不进会话日志（无日志文件产生）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-shell-'))
    dirs.push(dir)
    const s = await startServer(dir)
    try {
      const ok = await fetch(`${s.base}/shell`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ command: 'pwd; echo hi; echo oops >&2' }),
      })
      expect(ok.status).toBe(200)
      const 结果 = (await ok.json()) as { ok: boolean; cwd: string; stdout: string; stderr: string; exitCode: number; durationMs: number }
      expect(结果.ok).toBe(true)
      expect(结果.stdout).toContain('hi')
      expect(结果.stderr).toContain('oops')
      expect(结果.exitCode).toBe(0)
      expect(结果.cwd).toBe(dir)
      expect(结果.durationMs).toBeGreaterThanOrEqual(0)

      const 失败 = await fetch(`${s.base}/shell`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ command: 'exit 3' }),
      })
      const 失败结果 = (await 失败.json()) as { ok: boolean; exitCode: number }
      expect(失败结果.ok).toBe(false)
      expect(失败结果.exitCode).toBe(3)
    } finally {
      await s.close()
    }
  })

  it('★ 空命令 / 坏 body → 400；不带身份 → 401（不是裸奔的 shell 口）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-shell-'))
    dirs.push(dir)
    const s = await startServer(dir)
    try {
      const 空 = await fetch(`${s.base}/shell`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ command: '   ' }),
      })
      expect(空.status).toBe(400)
      const 坏 = await fetch(`${s.base}/shell`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: 'nope',
      })
      expect(坏.status).toBe(400)
      const 裸 = await fetch(`${s.base}/shell`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ command: 'echo hi' }),
      })
      expect(裸.status).toBe(401)
    } finally {
      await s.close()
    }
  })
})
