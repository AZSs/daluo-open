import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  GIT_MAX_FILES,
  formatGitStatus,
  parsePorcelainZ,
  readGitDiff,
  readGitFacts,
  safeGitPath,
  statusLabel,
} from '../../src/git/facts.ts'

/**
 * 工作区 git 事实（spec/web-git.md）：**只读派生**。
 *
 * 判据两层：
 * · 纯函数（porcelain 解析、一行摘要、路径门、单字符标签）拿**真 git 的输出**跑——
 *   `-z` 的字节形态（NUL 分隔、rename 后面跟一个旧路径）是这一层的全部难点，编输入证明不了什么；
 * · 真仓库（临时目录里 `git init` + 改动）：验事实与 diff 不是"读了个假"。
 *   git 缺失时 skip（CI 干净容器），纯函数那层照跑。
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

/** 有没有 git（没有就把真仓库那组 skip 掉）。 */
function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/** 建一个真仓库：a.txt 已提交，之后改 a.txt、加 untracked.txt、stage 一个新文件。 */
async function repo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-git-'))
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
  await writeFile(join(dir, 'a.txt'), 'a\nb\n') // 未暂存的改动
  await writeFile(join(dir, 'untracked.txt'), 'new\n') // 未跟踪
  await writeFile(join(dir, 'staged.txt'), 's\n')
  run(['add', 'staged.txt']) // 已暂存的新文件
  return dir
}

describe('git 事实：纯函数（拿真 git 的字节跑）', () => {
  it('★ porcelain v1 -z 的解析：NUL 分隔、XY 两个位置分开存、rename 后面那个旧路径要吃掉', () => {
    // 真字节形态：条目之间 \0；rename/copy 是 `XY 新路径\0旧路径\0`
    expect(parsePorcelainZ(' M a.txt\0?? untracked.txt\0A  staged.txt\0')).toEqual([
      { path: 'a.txt', index: ' ', worktree: 'M' },
      { path: 'untracked.txt', index: '?', worktree: '?' },
      { path: 'staged.txt', index: 'A', worktree: ' ' },
    ])
    expect(parsePorcelainZ('R  new.txt\0old.txt\0'), 'rename：旧路径不能当成第二个条目').toEqual([
      { path: 'new.txt', index: 'R', worktree: ' ', orig: 'old.txt' },
    ])
    expect(parsePorcelainZ(''), '干净树：空输入空输出').toEqual([])
    expect(parsePorcelainZ('XY\0'), '太短的条目丢掉（不是崩溃）').toEqual([])
  })

  it('★ 单字符标签：优先工作区那一侧；`?` 是未跟踪；冲突单独一档', () => {
    expect(statusLabel({ path: 'x', index: 'M', worktree: ' ' })).toBe('已改')
    expect(statusLabel({ path: 'x', index: 'M', worktree: 'M' })).toBe('已改')
    expect(statusLabel({ path: 'x', index: '?', worktree: '?' })).toBe('未跟踪')
    expect(statusLabel({ path: 'x', index: 'A', worktree: ' ' })).toBe('新增')
    expect(statusLabel({ path: 'x', index: 'R', worktree: ' ', orig: 'y' })).toBe('重命名')
    expect(statusLabel({ path: 'x', index: 'U', worktree: 'U' })).toBe('冲突')
  })

  it('★ 路径门：只收仓库内的相对路径（绝对/`..`/空一律拒）', () => {
    expect(safeGitPath('a.txt')).toBe(true)
    expect(safeGitPath('src/a/b.ts')).toBe(true)
    expect(safeGitPath('../etc/passwd')).toBe(false)
    expect(safeGitPath('a/../b')).toBe(false)
    expect(safeGitPath('/etc/passwd')).toBe(false)
    expect(safeGitPath('C:/x')).toBe(false)
    expect(safeGitPath('')).toBe(false)
    expect(safeGitPath('a\0b')).toBe(false)
  })

  it('★ 给系统提示词的那一行：干净要说「干净」，多了要如实说还有几个', () => {
    expect(formatGitStatus({ isRepo: false, changed: [] }), '不是仓库：不塞任何东西').toBe('')
    const clean = formatGitStatus({ isRepo: true, branch: 'main', upstream: 'origin/main', ahead: 1, behind: 0, changed: [] })
    expect(clean).toContain('git：分支 main')
    expect(clean).toContain('领先 1 / 落后 0')
    expect(clean).toContain('上游 origin/main')
    expect(clean).toContain('工作区干净（没有未提交的改动）')
    const many = formatGitStatus(
      { isRepo: true, branch: 'HEAD', detached: true, changed: Array.from({ length: 25 }, (_, i) => ({ path: `f${i}.ts`, index: ' ', worktree: 'M' })) },
      20,
    )
    expect(many).toContain('分支 HEAD（detached）')
    expect(many).toContain('未提交改动 25 个文件')
    expect(many).toContain('…还有 5 个')
  })
})

describe.skipIf(!hasGit())('git 事实：真仓库', () => {
  it('★ 分支 / 变更清单：未暂存、未跟踪、已暂存三种都认出来', async () => {
    const dir = await repo()
    const facts = await readGitFacts(dir)
    expect(facts.isRepo).toBe(true)
    expect(facts.branch, 'git init 的缺省分支名随版本不同，所以只断言「有名字」').toBeTruthy()
    expect(facts.changed.map((f) => f.path).sort()).toEqual(['a.txt', 'staged.txt', 'untracked.txt'])
    const byPath = new Map(facts.changed.map((f) => [f.path, f]))
    expect(byPath.get('a.txt')).toMatchObject({ index: ' ', worktree: 'M' })
    expect(byPath.get('untracked.txt')).toMatchObject({ index: '?', worktree: '?' })
    expect(byPath.get('staged.txt')).toMatchObject({ index: 'A' })
    expect(facts.truncated).toBeUndefined()
  })

  it('★ 条数上限：超了要如实截断（不许装成看全了）', async () => {
    const dir = await repo()
    for (let i = 0; i < 8; i += 1) await writeFile(join(dir, `many-${i}.txt`), 'x\n')
    const facts = await readGitFacts(dir, { maxFiles: 3 })
    expect(facts.changed).toHaveLength(3)
    expect(facts.truncated).toBe(true)
    expect(GIT_MAX_FILES).toBeGreaterThan(3)
  })

  it('★ diff：已改文件给真 diff；未跟踪文件也有东西看（拿 /dev/null 比）', async () => {
    const dir = await repo()
    const tracked = await readGitDiff(dir, 'a.txt')
    expect(tracked.diff).toContain('@@ -1 +1,2 @@')
    expect(tracked.diff).toContain('+b')
    const untracked = await readGitDiff(dir, 'untracked.txt')
    expect(untracked.diff, '未跟踪文件不在 git diff 里（上游语义），我们对着 /dev/null 比一次').toContain('+new')
    expect(untracked.diff).toContain('--- /dev/null')
    expect((await readGitDiff(dir, '../etc/passwd')).diff, '越界路径读不出东西').toBe('')
  })

  it('★ 不是仓库：如实说「不是仓库」，不当成错误', async () => {
    const plain = await mkdtemp(join(tmpdir(), 'daluo-nogit-'))
    dirs.push(plain)
    const facts = await readGitFacts(plain)
    expect(facts.isRepo).toBe(false)
    expect(facts.error, '不是仓库不是失败').toBeUndefined()
    expect(formatGitStatus(facts)).toBe('')
  })
})
