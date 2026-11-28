import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * **[AC-73] `POST /git/commit`（`D-24` 第十四刀）**：
 * 只提交**显式列出的路径**（不 `git add -A`）、信息由用户填、**不 push**。
 * 判据用**真 git 仓库**（临时目录）：提交成功一条、路径外的东西不动、空信息/越界路径 400、
 * 没有可提交改动 409。
 */
const execFileAsync = promisify(execFile)
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }).catch(() => undefined)))
  dirs.length = 0
})

async function git(dir: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd: dir })
  return String(stdout).trim()
}

async function 建仓(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-gitcommit-'))
  dirs.push(dir)
  await git(dir, 'init', '-q')
  await git(dir, 'config', 'user.email', 'test@example.com')
  await git(dir, 'config', 'user.name', '测试')
  await writeFile(join(dir, 'a.txt'), 'a1\n')
  await writeFile(join(dir, 'b.txt'), 'b1\n')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

interface Handle { base: string; cookie: string; close: () => Promise<void> }
async function start(dir: string): Promise<Handle> {
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-gitcommit-cfg-'))
  dirs.push(cfg)
  const server = createDaluoServer({
    llm: new LlmClient({ baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'x', model: 'm' }),
    cwd: dir,
    configHome: cfg,
    guardian: false,
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => { r() })) } }
}

const 提交 = async (h: Handle, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> => {
  const res = await fetch(`${h.base}/git/commit`, {
    method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

describe('[AC-73] 按路径提交', () => {
  it('★ 只提交列出的文件：一条 commit、路径外不动、不 push', async () => {
    const dir = await 建仓()
    const h = await start(dir)
    try {
      await writeFile(join(dir, 'a.txt'), 'a2\n')
      await writeFile(join(dir, 'b.txt'), 'b2\n')
      const r = await 提交(h, { paths: ['a.txt'], message: '提交 a 的改动' })
      expect(r.status).toBe(200)
      expect(String(r.json.commit)).toMatch(/^[0-9a-f]{7,12}$/u)
      expect(await git(dir, 'log', '-1', '--pretty=%s')).toBe('提交 a 的改动')
      expect(await git(dir, 'show', '--name-only', '--pretty=format:')).toBe('a.txt')
      // b.txt 的修改**没**进这次提交（仍在工作区未暂存）
      expect(await git(dir, 'status', '--porcelain')).toBe('M b.txt')
      // 没有远端也能提交（本路由不 push）
      expect(await git(dir, 'remote')).toBe('')
    } finally {
      await h.close()
    }
  })

  it('★ 空信息 / 越界路径 / 非数组一律 400（路径门）', async () => {
    const dir = await 建仓()
    const h = await start(dir)
    try {
      await writeFile(join(dir, 'a.txt'), 'a3\n')
      expect((await 提交(h, { paths: ['a.txt'], message: '   ' })).status).toBe(400)
      expect((await 提交(h, { paths: ['../etc/passwd'], message: 'x' })).status).toBe(400)
      expect((await 提交(h, { paths: ['/etc/passwd'], message: 'x' })).status).toBe(400)
      expect((await 提交(h, { paths: 'a.txt', message: 'x' })).status).toBe(400)
      expect((await 提交(h, { paths: [], message: 'x' })).status).toBe(400)
      // 一次都没提交成功
      expect(await git(dir, 'log', '--oneline')).not.toContain('x')
    } finally {
      await h.close()
    }
  })

  it('★ 同一路径第二次提交（没有可提交改动）⇒ 409，不产生空 commit', async () => {
    const dir = await 建仓()
    const h = await start(dir)
    try {
      await writeFile(join(dir, 'a.txt'), 'a4\n')
      expect((await 提交(h, { paths: ['a.txt'], message: '第一次' })).status).toBe(200)
      const 第二次 = await 提交(h, { paths: ['a.txt'], message: '第二次' })
      expect(第二次.status).toBe(409)
      expect(await git(dir, 'log', '-1', '--pretty=%s')).toBe('第一次')
    } finally {
      await h.close()
    }
  })
})
