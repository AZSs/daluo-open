import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { resolveResumeAcrossWorktrees, sameRepoWorktrees } from '../src/resume.ts'

/**
 * 跨 worktree 的会话寻址（`G3-20`，`spec/workspace-worktree.md` 演进节）：**真 git 夹具**（两个检出）。
 *
 * 三条硬要求：① **本地优先**（本地真有就绝不改指向）；② 同仓别的检出**直接续**并点名是哪个；
 * ③ 谁都没有 ⇒ 返回原候选（调用方的「文件不存在 → fail loud」**逐字不变**）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-resume-'))
  dirs.push(dir)
  return dir
}
let 原XDG: string | undefined
beforeEach(() => {
  原XDG = process.env['XDG_CONFIG_HOME']
})
afterEach(async () => {
  if (原XDG === undefined) delete process.env['XDG_CONFIG_HOME']
  else process.env['XDG_CONFIG_HOME'] = 原XDG
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 净化 git 环境（不吃用户级/系统级配置），避免本机 global hooks 影响夹具。 */
function git(cwd: string, args: string[]): void {
  execFileSync('git', args, {
    cwd,
    stdio: 'pipe',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  })
}

/** 主检出 + 一个 `git worktree` 检出。 */
async function 建仓(): Promise<{ main: string; wt: string }> {
  const root = await tempDir()
  const main = join(root, 'main')
  await mkdir(main, { recursive: true })
  git(main, ['init', '-q'])
  git(main, ['config', 'user.email', 't@example.com'])
  git(main, ['config', 'user.name', 't'])
  await writeFile(join(main, 'a.txt'), '1\n')
  git(main, ['add', '-A'])
  git(main, ['commit', '-qm', 'init'])
  const wt = join(root, 'wt')
  git(main, ['worktree', 'add', '-q', wt, '-b', 'b'])
  return { main, wt }
}

/** 在某个检出里放一个会话文件。 */
async function 放会话(root: string, name: string): Promise<void> {
  await mkdir(join(root, '.daluo', 'sessions'), { recursive: true })
  await writeFile(join(root, '.daluo', 'sessions', name), '{"$daluoFormat":1}\n')
}

describe('resolveResumeAcrossWorktrees（G3-20）', () => {
  beforeEach(async () => {
    process.env['XDG_CONFIG_HOME'] = await tempDir() // 密闭：绝不读本机的工作区注册表
  })

  it('★ 本地优先：本地真有 ⇒ 用它、无 note（不因为别处也有而改指向）', async () => {
    const { main, wt } = await 建仓()
    await 放会话(wt, 's.jsonl')
    await 放会话(main, 's.jsonl')
    const r = await resolveResumeAcrossWorktrees('s.jsonl', wt)
    expect(r.file).toBe(join(wt, '.daluo', 'sessions', 's.jsonl'))
    expect(r.note).toBeUndefined()
  })

  it('★ 同仓另一检出里有 ⇒ **直接续**，并点名是哪个检出', async () => {
    const { main, wt } = await 建仓()
    await 放会话(main, 's.jsonl') // 只在主检出
    const r = await resolveResumeAcrossWorktrees('s.jsonl', wt)
    // `git worktree list` 报的是**规范路径**（macOS 上 `/var` → `/private/var` 是符号链接），故按 realpath 比
    const 主 = realpathSync(main)
    expect(r.file).toBe(join(主, '.daluo', 'sessions', 's.jsonl'))
    expect(r.note?.split('\\').join('/')).toContain(主.split('\\').join('/'))
    expect(r.note).toContain('另一个检出')
    // 反方向同样成立（在主检出里续 worktree 里的会话）
    const 反 = await resolveResumeAcrossWorktrees('s.jsonl', main)
    expect(反.file).toBe(join(main, '.daluo', 'sessions', 's.jsonl'))
  })

  it('★ 谁都没有 ⇒ 返回原候选、无 note（调用方的 fail loud 逐字不变）', async () => {
    const { wt } = await 建仓()
    const r = await resolveResumeAcrossWorktrees('没有这个.jsonl', wt)
    expect(r.file).toBe(join(wt, '.daluo', 'sessions', '没有这个.jsonl'))
    expect(r.note).toBeUndefined()
  })

  it('显式路径（含分隔符 / 绝对路径）原样返回 —— 不做跨目录猜测', async () => {
    const { wt } = await 建仓()
    expect((await resolveResumeAcrossWorktrees('/tmp/x.jsonl', wt)).file).toBe('/tmp/x.jsonl')
    expect((await resolveResumeAcrossWorktrees('sub/x.jsonl', wt)).file).toBe('sub/x.jsonl')
  })

  it('非 git 目录：同仓那步为空、**不抛**（只是回到本地候选）', async () => {
    const plain = await tempDir()
    expect(await sameRepoWorktrees(plain)).toEqual([])
    const r = await resolveResumeAcrossWorktrees('s.jsonl', plain)
    expect(r.file).toBe(join(plain, '.daluo', 'sessions', 's.jsonl'))
    expect(r.note).toBeUndefined()
  })
})
