import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { projectMemoryFile, projectRootOf, projectWorkflowsFile, sessionsDirOf } from '../../src/session/project-paths.ts'

/**
 * 项目级真相日志的**锚点**（`G4-21`）。
 *
 * 缺陷对象：`memory.jsonl` 此前锚 `cwd` ⇒ **worktree 里的项目记忆是空的**。2026-11-10 实测：主仓
 * `.daluo/memory.jsonl` 147KB，而同一个仓库的 worktree 下 `.daluo/` 只有 `sessions/` 与
 * `tool-results/`，压根没有那个文件 —— 在 worktree 里跑一整天，agent 读不到这个项目的任何记忆。
 * Claude Code 用 `findCanonicalGitRoot()` 让同一仓库的所有 worktree 共用一份项目记忆。
 *
 * 同时钉住**不该变的那半**：会话日志与索引仍是 per-cwd（那是「这个工作区」的事，不是「这个仓库」的）。
 *
 * 变异口径：把 `projectMemoryFile` 换回 `join(daluoDirOf(cwd, opts), 'memory.jsonl')` ⇒ worktree
 * 判据与子目录判据必须红；把 `projectRootOf` 改成向上找 `.git` ⇒ 仍绿（worktree 的 `.git` 是文件，
 * 会被当根）—— 所以判据必须比「路径存在」更强：要比**主仓与 worktree 逐字相同**。
 */

const dirs: string[] = []
afterEach(() => {
  /**
   * **`maxRetries` 应付一个真实竞态**（`D-04`）：本文件会真起 `daluo` 子进程，它们启动时会在
   * cwd 里建 `<cwd>/.daluo/`（孤儿账本）并写一笔。`rmSync({recursive})` 是「列目录 → 逐个删」，
   * 恰在那几毫秒里出现新条目 ⇒ `ENOTEMPTY`。这与「谁在写」无关，是删一个**正在被写的目录**的固有形态。
   */
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function 临时目录(): string {
  // `realpathSync`：macOS 的 `/var` 是 `/private/var` 的符号链接，git 返回的是真实路径 ——
  // 不归一化就会拿 `/var/...` 跟 `/private/var/...` 比，红得毫无意义。
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'daluo-projroot-')))
  dirs.push(d)
  return d
}

/** 建一个真 git 仓库（测试要真 worktree，不 mock git）。 */
function 建仓库(根: string): void {
  mkdirSync(根, { recursive: true })
  const git = (args: readonly string[]): void => {
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: 根, stdio: 'ignore' })
  }
  git(['init', '-q'])
  writeFileSync(join(根, 'a.txt'), 'x')
  git(['add', '-A'])
  git(['commit', '-qm', 'init'])
}

describe('项目根 = 仓库的 canonical 根（`G4-21`）', () => {
  it('★ worktree 与主仓**指同一个** memory.jsonl（此前 worktree 是空的）', () => {
    const 临时 = 临时目录()
    const 主仓 = join(临时, 'repo')
    建仓库(主仓)
    const 树 = join(临时, 'wt')
    execFileSync('git', ['worktree', 'add', '-q', 树, '-b', 'g4-53'], { cwd: 主仓, stdio: 'ignore' })

    expect(projectRootOf(树), 'worktree 的根必须解析回主仓').toBe(projectRootOf(主仓))
    expect(
      projectMemoryFile(树, { create: false }),
      'worktree 与主仓必须是同一个路径——否则在 worktree 里跑一整天，项目记忆是空的',
    ).toBe(projectMemoryFile(主仓, { create: false }))
  })

  it('★ 仓库子目录也指同一个（在 src/ 里跑 daluo 不该另立一份记忆）', () => {
    const 临时 = 临时目录()
    const 主仓 = join(临时, 'repo')
    建仓库(主仓)
    const 子目录 = join(主仓, 'packages', 'core')
    mkdirSync(子目录, { recursive: true })
    expect(projectMemoryFile(子目录, { create: false })).toBe(projectMemoryFile(主仓, { create: false }))
  })

  it('★ 项目根落在仓库根，不是 cwd（路径必须真的长在仓库根下）', () => {
    const 临时 = 临时目录()
    const 主仓 = join(临时, 'repo')
    建仓库(主仓)
    expect(projectMemoryFile(主仓, { create: false })).toBe(join(主仓, '.daluo', 'memory.jsonl'))
    expect(projectWorkflowsFile(主仓, { create: false })).toBe(join(主仓, '.daluo', 'workflows.jsonl'))
  })

  it('★ 边界：不是 git 仓库 ⇒ 退回 cwd（宁可少共享，也不指到别处）', () => {
    const 临时 = 临时目录()
    const 裸目录 = join(临时, 'not-a-repo')
    mkdirSync(裸目录, { recursive: true })
    expect(projectRootOf(裸目录)).toBe(裸目录)
    expect(projectMemoryFile(裸目录, { create: false })).toBe(join(裸目录, '.daluo', 'memory.jsonl'))
  })

  it('★ 不该变的那半：会话日志仍是 per-cwd（那是「这个工作区」的事，不是「这个仓库」的）', () => {
    const 临时 = 临时目录()
    const 主仓 = join(临时, 'repo')
    建仓库(主仓)
    const 树 = join(临时, 'wt')
    execFileSync('git', ['worktree', 'add', '-q', 树, '-b', 'g4-53-sessions'], { cwd: 主仓, stdio: 'ignore' })

    expect(sessionsDirOf(树), 'worktree 的会话历史不该并进主仓').not.toBe(sessionsDirOf(主仓))
    expect(sessionsDirOf(树)).toBe(join(树, '.daluo', 'sessions'))
  })
})
