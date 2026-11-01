import { execFile } from 'node:child_process'
import { access, chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import { worktreesDirOf } from '../../src/session/project-paths.ts'
import { createWorktree, listWorktrees, removeWorktree, resetWorktree, worktreeDiskUsage } from '../../src/workspace/worktree.ts'

/**
 * git worktree 隔离（`spec/workspace-worktree.md`；`G3-26` / `P0-13` 第一步）。
 *
 * 判据要的**性质**：并行代理在各自的 worktree 里改文件，**父仓看不见**——
 * 这是「并行不互相覆盖」的全部意义。所以每条判据都同时看两侧：worktree 侧变了、**父仓侧没变**。
 */

const run = promisify(execFile)
const dirs: string[] = []

/** 真 git 仓库（带一个提交）——判据要在真 git 上跑，不注入 runner。 */
async function tempGitRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-wt-'))
  dirs.push(dir)
  await run('git', ['init', '-q', '.'], { cwd: dir })
  await run('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'config', 'commit.gpgsign', 'false'], { cwd: dir })
  await writeFile(join(dir, 'a.txt'), 'v1\n', 'utf8')
  await run('git', ['add', '-A'], { cwd: dir })
  await run('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir })
  return dir
}

async function tempPlainDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-wt-plain-'))
  dirs.push(dir)
  return dir
}

async function gitAt(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd })
  return stdout
}

const exists = async (p: string): Promise<boolean> => access(p).then(() => true, () => false)

// 清理带重试（同 snapshot.test.ts 的既有理由：临时仓库清理与未退出的 git 进程竞态）
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

describe('worktree 原语（G3-26 / P0-13）', () => {
  it('★ create：建在 .daluo/worktrees/<name>（detached），且**父仓不受影响**', async () => {
    const cwd = await tempGitRepo()
    const created = await createWorktree({ cwd, name: 'w1' })
    expect(created.ok, created.ok ? '' : created.message).toBe(true)
    if (!created.ok) return

    const path = created.worktree.path
    expect(path).toBe(join(worktreesDirOf(cwd), 'w1'))
    expect(await exists(path)).toBe(true)
    // 是**真 worktree**（git 认它），且 detached（不给用户造分支）
    expect((await gitAt(path, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()).toBe('HEAD')
    // **隔离**：在 worktree 里改/加文件 ⇒ 父仓的同一文件逐字节不变、新文件根本不存在
    await writeFile(join(path, 'a.txt'), '改在 worktree 里\n', 'utf8')
    await writeFile(join(path, 'b.txt'), 'wt-only\n', 'utf8')
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('v1\n')
    expect(await exists(join(cwd, 'b.txt'))).toBe(false)
    // 父仓的**已跟踪**文件状态干净（`.daluo/` 是 daluo 自己的状态目录，见 .gitignore）
    expect((await gitAt(cwd, ['status', '--porcelain', '--', 'a.txt'])).trim()).toBe('')
  })

  it('★ create 可指定基线 ref（否则用当前 HEAD）', async () => {
    const cwd = await tempGitRepo()
    const head = (await gitAt(cwd, ['rev-parse', 'HEAD'])).trim()
    const created = await createWorktree({ cwd, name: 'w1', ref: head })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    expect((await gitAt(created.worktree.path, ['rev-parse', 'HEAD'])).trim()).toBe(head)
  })

  it('★ 名字先校验（防路径逃逸）：`../x` / `a/b` / 空 / `.hidden` 一律拒，且**不在别处建出目录**', async () => {
    const cwd = await tempGitRepo()
    for (const bad of ['../escape', 'a/b', '', '   ', '.hidden', '..', 'x/../y']) {
      const r = await createWorktree({ cwd, name: bad })
      expect(r.ok, JSON.stringify(bad)).toBe(false)
      if (!r.ok) expect(r.code, JSON.stringify(bad)).toBe('invalid-name')
    }
    expect(await exists(join(cwd, '..', 'escape'))).toBe(false)
    expect(await exists(join(cwd, '.daluo', 'worktrees', '..', 'escape'))).toBe(false)
  })

  it('★ 具名错误：非 git 仓库 / 同名冲突 / ref 不存在', async () => {
    const plain = await tempPlainDir()
    const notRepo = await createWorktree({ cwd: plain, name: 'w1' })
    expect(notRepo.ok).toBe(false)
    if (!notRepo.ok) expect(notRepo.code).toBe('not-a-git-repo')

    const cwd = await tempGitRepo()
    expect((await createWorktree({ cwd, name: 'w1' })).ok).toBe(true)
    const conflict = await createWorktree({ cwd, name: 'w1' })
    expect(conflict.ok).toBe(false)
    if (!conflict.ok) {
      expect(conflict.code).toBe('name-conflict')
      expect(conflict.message, '文案要可行动').toContain('w1')
    }

    const badRef = await createWorktree({ cwd, name: 'w2', ref: 'nosuchref' })
    expect(badRef.ok).toBe(false)
    if (!badRef.ok) expect(badRef.code).toBe('ref-not-found')
  })

  it('★ list 只列 daluo 管理的那些（主仓不在列表里）', async () => {
    const cwd = await tempGitRepo()
    const created = await createWorktree({ cwd, name: 'w1' })
    await createWorktree({ cwd, name: 'w2' })
    const listed = await listWorktrees({ cwd })
    expect(listed.ok).toBe(true)
    if (!listed.ok) return
    expect(listed.worktrees.map((w) => w.name).sort()).toEqual(['w1', 'w2'])
    for (const w of listed.worktrees) expect(w.path.startsWith(worktreesDirOf(cwd))).toBe(true)
    // 路径口径与 create 一致（同一份路径不该在两处长得不一样）
    if (created.ok) {
      expect(listed.worktrees.find((w) => w.name === 'w1')?.path).toBe(created.worktree.path)
    }
  })

  it('★ remove：有未提交改动 → 拒（`worktree-dirty`），force 才删——不静默丢工作', async () => {
    const cwd = await tempGitRepo()
    const created = await createWorktree({ cwd, name: 'w1' })
    if (!created.ok) return
    await writeFile(join(created.worktree.path, 'a.txt'), '未提交的改动\n', 'utf8')

    const refused = await removeWorktree({ cwd, name: 'w1' })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.code).toBe('worktree-dirty')
      expect(refused.message, '文案要点明没有丢东西 + 怎么强删').toContain('--force')
    }
    expect(await exists(created.worktree.path), '拒了就不能删').toBe(true)

    const forced = await removeWorktree({ cwd, name: 'w1', force: true })
    expect(forced.ok).toBe(true)
    expect(await exists(created.worktree.path)).toBe(false)
  })

  it('★ remove 不存在的 → `worktree-not-found`（不冒充成功）', async () => {
    const cwd = await tempGitRepo()
    const r = await removeWorktree({ cwd, name: 'nope' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('worktree-not-found')
  })

  it('★ reset：丢弃 worktree 内的改动与新增文件、回到基线；**父仓不动**', async () => {
    const cwd = await tempGitRepo()
    const created = await createWorktree({ cwd, name: 'w1' })
    if (!created.ok) return
    const path = created.worktree.path
    await writeFile(join(path, 'a.txt'), '被改坏\n', 'utf8')
    await writeFile(join(path, 'junk.txt'), 'junk\n', 'utf8')

    const reset = await resetWorktree({ cwd, name: 'w1' })
    expect(reset.ok, reset.ok ? '' : reset.message).toBe(true)
    // git checkout 在 core.autocrlf=true 的 Windows 上把 LF 写成 CRLF —— 内容判据先归一到 LF
    expect((await readFile(join(path, 'a.txt'), 'utf8')).replace(/\r\n/g, '\n')).toBe('v1\n')
    expect(await exists(join(path, 'junk.txt'))).toBe(false)
    expect((await gitAt(path, ['status', '--porcelain'])).trim()).toBe('')
    // 父仓仍然干净
    expect((await gitAt(cwd, ['status', '--porcelain', '--', 'a.txt'])).trim()).toBe('')
  })

  /**
   * ★ **git 调用必须有超时**（`内层超时必须存在`那一类；本笔补的缺口）。
   *
   * 为什么这条重要：没有超时的 inner await **谁也约束不了**——外层看门狗/硬顶都只能干等它。
   * 判据用 PATH 上的**假 git**（`sleep`）造**真**超时，不注入 runner、不改生产接口。
   */
  // 假 git 是 `#!/bin/sh` 脚本 + PATH 前缀（POSIX 分隔符 `:` 与 shebang）——Windows 上这套机制不成立，
  // 而本条的判据正是「PATH 上的假 git 真能卡住」；产品侧的 gitTimeoutMs 与平台无关，另有单测覆盖。
  it.skipIf(process.platform === 'win32')('★ git 卡住 ⇒ 具名 `git-timeout`（不是干等，也不冒充其它错误）', async () => {
    const fakeBin = await tempPlainDir()
    const slowGit = join(fakeBin, 'git')
    // `exec` 让 sleep **顶替** shell：否则 execFile 只杀掉外层 sh，管道仍被 sleep 持有，
    // 超时要等满整个 sleep（本笔实测：20s 的测试就是这么来的）。
    await writeFile(slowGit, '#!/bin/sh\nexec sleep 30\n', 'utf8')
    await chmod(slowGit, 0o755)
    // **先**建好仓库再挂假 git：否则造仓库那几步（git init/add/commit）也会走假 git 一起卡住
    const cwd = await tempGitRepo()
    const 旧PATH = process.env.PATH
    process.env.PATH = `${fakeBin}:${旧PATH ?? ''}`
    try {
      const r = await createWorktree({ cwd, name: 'w1', gitTimeoutMs: 150 })
      expect(r.ok, '卡住的 git 不该被当成成功').toBe(false)
      if (r.ok) return
      expect(r.code).toBe('git-timeout')
      expect(r.message, '文案要说清是超时 + 给了多少').toContain('150')
    } finally {
      process.env.PATH = 旧PATH
    }
  })

  it('reset 不存在的 → `worktree-not-found`；名字非法 → `invalid-name`', async () => {
    const cwd = await tempGitRepo()
    const missing = await resetWorktree({ cwd, name: 'nope' })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.code).toBe('worktree-not-found')
    const bad = await resetWorktree({ cwd, name: '../x' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.code).toBe('invalid-name')
  })
})

describe('隔离根占用一览（G3-23 第四件）', () => {
  it('★ 一个 worktree 的占用量得出来，且**合计 = 各项之和**', async () => {
    const cwd = await tempGitRepo() // 真 git 仓库（带一个提交）

    const one = await createWorktree({ cwd, name: 'w1' })
    expect(one.ok).toBe(true)
    if (!one.ok) throw new Error(one.message) // 收窄类型（expect 不做类型收窄）
    await writeFile(join(one.worktree.path, 'big.txt'), 'x'.repeat(4096), 'utf8')

    const usage = await worktreeDiskUsage({ cwd })
    expect(usage.ok).toBe(true)
    expect(usage.roots.map((r) => r.name)).toEqual(['w1'])
    expect(usage.roots[0]!.bytes).toBeGreaterThanOrEqual(4096) // 真的量了（不是恒 0）
    expect(usage.totalBytes).toBe(usage.roots.reduce((n, r) => n + r.bytes, 0))
  })

  it('★ 没有 worktree ⇒ ok、空表、合计 0（不是失败）', async () => {
    const cwd = await tempGitRepo()
    const usage = await worktreeDiskUsage({ cwd })
    expect(usage.ok).toBe(true)
    expect(usage.roots).toEqual([])
    expect(usage.totalBytes).toBe(0)
  })

  it('不是 git 仓库 ⇒ ok:false + 具名理由（永不抛）', async () => {
    const cwd = await tempPlainDir() // 不是 git 仓库
    const usage = await worktreeDiskUsage({ cwd })
    expect(usage.ok).toBe(false)
    expect(usage.reason).toBeTruthy()
  })
})
