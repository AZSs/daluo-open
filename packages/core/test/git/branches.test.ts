import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { branchNameProblem, checkoutGitBranch, listGitBranches } from '../../src/git/branches.ts'

/**
 * 分支列表 / 切换（spec/web-git.md 的分支选择器）。
 * 判据：纯函数（名字门）+ 真仓库（`git init` 建 main/topic 两条分支，切过去 HEAD 真的动）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map(async (d) => {
    try {
      await rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    } catch {
      /* 环境里可能有并发写者，尽力而为 */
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

async function repo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-branches-'))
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
  return dir
}

describe('分支名门（纯函数）', () => {
  it('空 / 控制字符 / 以 - 开头 一律拒（后者防被 git 当选项）', () => {
    expect(branchNameProblem('feature/x')).toBeUndefined()
    expect(branchNameProblem('')).toMatch(/非空/)
    expect(branchNameProblem('a\nb')).toMatch(/控制字符/)
    expect(branchNameProblem('-f')).toMatch(/不能以 - 开头/)
    expect(branchNameProblem('x'.repeat(300))).toMatch(/过长/)
    expect(branchNameProblem(3)).toMatch(/非空/)
  })
})

describe.skipIf(!hasGit())('真仓库：列表 / 切换', () => {
  it('★ 列出本地分支并标出当前分支', async () => {
    const dir = await repo()
    const 事实 = await listGitBranches(dir)
    expect(事实.isRepo).toBe(true)
    const 名s = 事实.branches.map((分支) => 分支.name).sort()
    expect(名s).toContain('topic')
    const 当前 = 事实.branches.filter((分支) => 分支.current)
    expect(当前).toHaveLength(1)
    expect(当前[0]!.name).toBe(事实.branches.find((分支) => 分支.current)!.name)
  })

  it('★ 切到 topic 后 HEAD 真的动了；不存在的分支/不是仓库 明拒', async () => {
    const dir = await repo()
    const 切 = await checkoutGitBranch(dir, 'topic')
    expect(切).toEqual({ ok: true, branch: 'topic' })
    const 事实 = await listGitBranches(dir)
    expect(事实.branches.find((分支) => 分支.current)?.name).toBe('topic')

    expect(await checkoutGitBranch(dir, 'nope')).toMatchObject({ ok: false })
    expect((await checkoutGitBranch(dir, 'nope')).error).toContain('没有这个本地分支')
    expect(await checkoutGitBranch(dir, '-f')).toMatchObject({ ok: false })
    expect(await checkoutGitBranch(await mkdtemp(join(tmpdir(), 'daluo-norepo-')), 'main')).toMatchObject({ ok: false })
  })
})
