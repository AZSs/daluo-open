import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import { worktreeUsage, runWorktreeCommand } from '../src/worktree.ts'

/** CLI 侧 usage 文本函数（与 core 的 `worktreeDiskUsage` 无冲突）。 */
const usageText = (): string => worktreeUsage()

/** daluo worktree（spec/workspace-worktree.md；G3-26）：并行隔离的用户入口。 */

const run = promisify(execFile)
const dirs: string[] = []

async function tempGitRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-wt-cli-'))
  dirs.push(dir)
  await run('git', ['init', '-q', '.'], { cwd: dir })
  await writeFile(join(dir, 'a.txt'), 'v1\n', 'utf8')
  await run('git', ['add', '-A'], { cwd: dir })
  await run('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir })
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

function collector(cwd: string) {
  const out: string[] = []
  const err: string[] = []
  return {
    io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l), cwd },
    out: () => out.join('\n'),
    err: () => err.join('\n'),
  }
}

const exists = async (p: string): Promise<boolean> => access(p).then(() => true, () => false)

describe('daluo worktree（CLI 面）', () => {
  it('usage 与真实子命令一致（create/reset 才吃 --ref，remove 吃 --force）', () => {
    const usage = worktreeUsage()
    for (const s of ['daluo worktree ls', 'daluo worktree create <name>', 'daluo worktree reset <name>', 'daluo worktree remove <name>']) {
      expect(usage).toContain(s)
    }
    expect(usage).toContain('--force')
  })

  it('★ 总 usage 与真实子命令一致（否则用户第一眼学到的就是错的）', async () => {
    // 用法文本 2026-11-26 挪进 `help-text.ts`（`run.ts` 顶层就是 main()，判据 import 它会跑一遍 CLI）
    const 用法源码 = await readFile(new URL('../src/help-text.ts', import.meta.url), 'utf8')
    expect(用法源码).toContain('daluo worktree [ls|create|reset|remove <name>]')
  })

  it('★ `ls --usage`：每个隔离根的占用 + 合计 + **清理出口**（G3-23 第四件）', async () => {
    const cwd = await tempGitRepo()
    const c = collector(cwd)
    expect(await runWorktreeCommand(['create', 'w1'], c.io)).toBe(0)
    const w1 = join(cwd, '.daluo', 'worktrees', 'w1')
    await writeFile(join(w1, 'big.txt'), 'x'.repeat(8192), 'utf8')

    const c2 = collector(cwd)
    expect(await runWorktreeCommand(['ls', '--usage'], c2.io)).toBe(0)
    expect(c2.out()).toContain('占用  w1') // 每个隔离根一行
    expect(c2.out()).toMatch(/占用  w1  [\d.]+ (B|KB|MB)/) // 量得出来（带单位，不是空话）
    expect(c2.out()).toContain('合计')
    expect(c2.out()).toContain('git 对象库与父仓共享，不计入') // 如实说清量的是什么
    expect(c2.out()).toContain('daluo worktree remove') // 清理出口指路
    expect(usageText()).toContain('--usage') // usage 里也写清

    // ★ 正控：缺省 `ls`（不量）**不含**占用行 —— 大仓里量目录会慢，不给缺省路径加这份成本
    const c3 = collector(cwd)
    expect(await runWorktreeCommand(['ls'], c3.io)).toBe(0)
    expect(c3.out()).not.toContain('占用')
    expect(c3.out()).not.toContain('合计')
  })

  it('用法错：--usage 跟 create/remove/reset 用 ⇒ exit 42（不许静默忽略）', async () => {
    const cwd = await tempGitRepo()
    const c = collector(cwd)
    expect(await runWorktreeCommand(['create', 'w1', '--usage'], c.io)).toBe(42)
    expect(c.err()).toContain('--usage 只跟着')
  })

  it('没有 worktree → ls 给「还没有」+ 怎么建（不是静默空列表）', async () => {
    const cwd = await tempGitRepo()
    const c = collector(cwd)
    expect(await runWorktreeCommand([], c.io)).toBe(0)
    expect(c.out()).toContain('还没有 worktree')
    expect(c.out()).toContain('daluo worktree create')
  })

  it('★ create → 输出路径与让用户自己保成果的做法；ls 能查到', async () => {
    const cwd = await tempGitRepo()
    const created = collector(cwd)
    expect(await runWorktreeCommand(['create', 'w1'], created.io)).toBe(0)
    const path = join(cwd, '.daluo', 'worktrees', 'w1')
    expect(created.out()).toContain(path)
    expect(created.out(), '要告诉用户怎么保成果').toContain('git switch -c')
    expect(await exists(path)).toBe(true)

    const listed = collector(cwd)
    expect(await runWorktreeCommand(['ls'], listed.io)).toBe(0)
    expect(listed.out()).toContain('w1')
    expect(listed.out()).toContain(path)
  })

  it('★ 缺 <name> / 名字非法 → exit 42（用户输入错）；未知子命令 → 42', async () => {
    const cwd = await tempGitRepo()
    const noName = collector(cwd)
    expect(await runWorktreeCommand(['create'], noName.io)).toBe(42)
    expect(noName.err()).toContain('缺 <name>')

    const badName = collector(cwd)
    expect(await runWorktreeCommand(['create', '../escape'], badName.io)).toBe(42)
    expect(badName.err()).toContain('非法')

    const unknown = collector(cwd)
    expect(await runWorktreeCommand(['nope'], unknown.io)).toBe(42)
    expect(unknown.err()).toContain('不认识的子命令')
  })

  it('★ dirty 拒删 → exit 1 + 说清「没丢东西」与 --force；force 后真删', async () => {
    const cwd = await tempGitRepo()
    await runWorktreeCommand(['create', 'w1'], collector(cwd).io)
    await writeFile(join(cwd, '.daluo', 'worktrees', 'w1', 'a.txt'), '未提交\n', 'utf8')

    const refused = collector(cwd)
    expect(await runWorktreeCommand(['remove', 'w1'], refused.io)).toBe(1)
    expect(refused.err()).toContain('没有丢任何东西')
    expect(refused.err()).toContain('--force')
    expect(await exists(join(cwd, '.daluo', 'worktrees', 'w1'))).toBe(true)

    const forced = collector(cwd)
    expect(await runWorktreeCommand(['remove', 'w1', '--force'], forced.io)).toBe(0)
    expect(forced.out()).toContain('已删除')
    expect(await exists(join(cwd, '.daluo', 'worktrees', 'w1'))).toBe(false)
  })

  it('★ 非 git 仓库 → exit 1（环境层面，不是用法错）', async () => {
    const plain = await mkdtemp(join(tmpdir(), 'daluo-wt-cli-plain-'))
    dirs.push(plain)
    const c = collector(plain)
    expect(await runWorktreeCommand(['create', 'w1'], c.io)).toBe(1)
    expect(c.err()).toContain('不是 git 仓库')
  })
})
