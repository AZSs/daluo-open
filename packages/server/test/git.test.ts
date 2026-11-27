import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 工作区 git 事实的**端点**（spec/web-git.md）：`GET /git` 与 `GET /git/diff`。
 *
 * 判据重心：真仓库里事实对不对（分支/三种变更/diff 内容）、**不是仓库不是错误**、越界路径读不出内容、
 * 以及路径门与错误码。事实层的纯函数与边界在 `packages/core/test/git/facts.test.ts` 里验。
 */
const dirs: string[] = []
afterEach(async () => {
  // **尽力而为**：这台机器上 git 有全局钩子在往 `.git/ai/...` 写日志，删到一半会 ENOTEMPTY
  // （与我们的代码无关，是环境里的并发写者）。临时目录留在 /var/folders 由系统收，不给判据添抖动。
  await Promise.all(dirs.map(async (d) => {
    try {
      await rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    } catch {
      /* 并发写者还在里面写：放弃这一轮清理 */
    }
  }))
  dirs.length = 0
})

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

async function startServer(cwd: string): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const cfg = await mkdtemp(join(tmpdir(), 'daluo-git-cfg-'))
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

describe.skipIf(!hasGit())('git 端点（spec/web-git.md）', () => {
  it('★ 真仓库：分支 + 三种变更都在；diff 给真内容；未跟踪也有东西看', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-git-api-'))
    dirs.push(dir)
    const run = (args: string[]): void => {
      execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
    }
    run(['init', '-q', '.'])
    run(['config', 'user.email', 't@example.com'])
    run(['config', 'user.name', 't'])
    await writeFile(join(dir, 'a.txt'), 'a\n')
    run(['add', '-A'])
    run(['commit', '-qm', 'init'])
    await writeFile(join(dir, 'a.txt'), 'a\nb\n')
    await writeFile(join(dir, 'new.txt'), 'n\n')

    const s = await startServer(dir)
    try {
      const res = await fetch(`${s.base}/git`, { headers: { cookie: s.cookie } })
      expect(res.status).toBe(200)
      const facts = (await res.json()) as { isRepo: boolean; branch: string; changed: { path: string; worktree: string }[] }
      expect(facts.isRepo).toBe(true)
      expect(facts.branch).toBeTruthy()
      expect(facts.changed.map((f) => f.path).sort()).toEqual(['a.txt', 'new.txt'])

      const diff = await fetch(`${s.base}/git/diff?path=a.txt`, { headers: { cookie: s.cookie } })
      expect(diff.status).toBe(200)
      expect(((await diff.json()) as { diff: string }).diff).toContain('+b')
      const untracked = await fetch(`${s.base}/git/diff?path=new.txt`, { headers: { cookie: s.cookie } })
      expect(((await untracked.json()) as { diff: string }).diff).toContain('+n')
      // 缺 path：400（不猜「全部 diff」这种大动作）
      expect((await fetch(`${s.base}/git/diff`, { headers: { cookie: s.cookie } })).status).toBe(400)
      // 越界路径：**读不出内容**（路径门在 core 的 safeGitPath，这里验端到端没有漏）
      const escape = await fetch(`${s.base}/git/diff?path=${encodeURIComponent('../etc/passwd')}`, { headers: { cookie: s.cookie } })
      expect(((await escape.json()) as { diff: string }).diff).toBe('')
      // 内容型响应要带 nosniff（回吐的是工作区文件内容）
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    } finally {
      await s.close()
    }
  })

  it('★ 不是仓库：isRepo false 且**不是错误**（页面据此不画 git 面）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-git-plain-'))
    dirs.push(dir)
    const s = await startServer(dir)
    try {
      const facts = (await (await fetch(`${s.base}/git`, { headers: { cookie: s.cookie } })).json()) as { isRepo: boolean; error?: string }
      expect(facts.isRepo).toBe(false)
      expect(facts.error).toBeUndefined()
    } finally {
      await s.close()
    }
  })
})

describe.skipIf(!hasGit())('分支端点（spec/web-git.md 分支选择器）', () => {
  async function 仓库与主题分支(): Promise<{ dir: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-git-branch-'))
    dirs.push(dir)
    const run = (args: string[]): void => {
      execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
    }
    run(['init', '-q', '.'])
    run(['config', 'user.email', 't@example.com'])
    run(['config', 'user.name', 't'])
    await writeFile(join(dir, 'a.txt'), 'a\n')
    run(['add', '-A'])
    run(['commit', '-qm', 'init'])
    run(['branch', 'topic'])
    return { dir }
  }

  it('★ GET /git/branches 列出本地分支；POST /git/branch 真的切过去（/git 的分支跟着变）', async () => {
    const { dir } = await 仓库与主题分支()
    const s = await startServer(dir)
    try {
      const list = await fetch(`${s.base}/git/branches`, { headers: { cookie: s.cookie } })
      expect(list.status).toBe(200)
      const data = (await list.json()) as { isRepo: boolean; branches: { name: string; current: boolean }[] }
      expect(data.isRepo).toBe(true)
      expect(data.branches.map((b) => b.name)).toContain('topic')
      expect(data.branches.filter((b) => b.current)).toHaveLength(1)

      const 切 = await fetch(`${s.base}/git/branch`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'topic' }),
      })
      expect(切.status).toBe(200)
      expect(((await 切.json()) as { branch: string }).branch).toBe('topic')
      const facts = (await (await fetch(`${s.base}/git`, { headers: { cookie: s.cookie } })).json()) as { branch: string }
      expect(facts.branch).toBe('topic')
    } finally {
      await s.close()
    }
  })

  it('★ 不存在的分支 / 坏 body → 400（不猜 remote、不 500）', async () => {
    const { dir } = await 仓库与主题分支()
    const s = await startServer(dir)
    try {
      const 不存在 = await fetch(`${s.base}/git/branch`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'nope' }),
      })
      expect(不存在.status).toBe(400)
      expect(((await 不存在.json()) as { error: string }).error).toContain('没有这个本地分支')
      const 坏 = await fetch(`${s.base}/git/branch`, {
        method: 'POST',
        headers: { cookie: s.cookie, 'content-type': 'application/json' },
        body: 'not json',
      })
      expect(坏.status).toBe(400)
    } finally {
      await s.close()
    }
  })
})
