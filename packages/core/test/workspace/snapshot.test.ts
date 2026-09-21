import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import { shadowGitDirOf } from '../../src/session/project-paths.ts'
import { createCheckpoint, listCheckpoints, restoreCheckpoint } from '../../src/workspace/snapshot.ts'

/**
 * 文件态快照 / rewind——影子 git（`spec/workspace-rewind.md`；P0-8 第一片）。
 * 三条硬约束都在这测：**不污染用户 .git** / **永不抛** / **如实记账（超限跳过要列出来）**。
 */

const run = promisify(execFile)
const dirs: string[] = []
async function tempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-snap-'))
  dirs.push(dir)
  return dir
}
// 清理要**带重试**：本仓记过一次同族抖动（`TODO.md`：临时仓库清理与未退出的 git 进程竞态
// `ENOTEMPTY …/.git/ai`，`46c02f9` 修过）。本文件在临时目录里跑**真 git**，同一竞态面又回来了——
// 退避重试是既有修法（`rm` 的 `maxRetries`/`retryDelay`），不掩盖真失败（重试耗尽仍会抛）。
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

/** 用户仓库的 git 输出（判据用：快照不许改它）。 */
async function userGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd })
  return stdout
}

describe('影子 git 快照（P0-8 第一片）', () => {
  it('★ 打点 → 改文件 → 整树 restore 回到快照内容', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')

    const cp = await createCheckpoint({ cwd, label: 'before edit' })
    expect(cp.ok).toBe(true)
    expect(cp.files).toBe(1)

    await writeFile(join(cwd, 'a.txt'), 'v2-改坏了', 'utf8')
    const back = await restoreCheckpoint({ cwd, checkpoint: cp.checkpoint! })

    expect(back.ok).toBe(true)
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('v1')
  })

  it('★ 选择性 restore：只回那一个路径，别的改动保留', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a-v1', 'utf8')
    await writeFile(join(cwd, 'b.txt'), 'b-v1', 'utf8')
    const cp = await createCheckpoint({ cwd, label: 'cp' })

    await writeFile(join(cwd, 'a.txt'), 'a-v2', 'utf8')
    await writeFile(join(cwd, 'b.txt'), 'b-v2', 'utf8')

    const back = await restoreCheckpoint({ cwd, checkpoint: cp.checkpoint!, path: 'a.txt' })
    expect(back.ok).toBe(true)
    expect(back.restored).toBe('a.txt')
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('a-v1')
    expect(await readFile(join(cwd, 'b.txt'), 'utf8')).toBe('b-v2') // ★ 没被连带回滚
  })

  it('★ 不污染用户的 `.git`：用户仓库的 log/status 逐字节不变', async () => {
    const cwd = await tempRepo()
    await run('git', ['init', '--quiet'], { cwd })
    await writeFile(join(cwd, 'tracked.txt'), 'tracked-v1', 'utf8')
    await run('git', ['add', 'tracked.txt'], { cwd })
    await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'init'], { cwd })
    // 断言口径**只取 HEAD 可达历史与 heads 引用**，不用 `--all`：`--all` 会把 `refs/notes/*`、
    // `refs/stash` 这类**隐藏引用**一起拉进来（全量跑时实测出现过一条不是本笔写的
    // `Notes added by 'git notes add'`——本仓源码里没有任何 `git notes` 调用，来源未查明）。
    // 我在意的性质是**「快照没往用户的历史/分支上落东西」**，不是"这个仓里没有任何别的引用"。
    const logBefore = await userGit(cwd, ['log', '--oneline'])
    const headBefore = await userGit(cwd, ['rev-parse', 'HEAD'])
    const headsBefore = await userGit(cwd, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'])
    expect(await userGit(cwd, ['status', '--porcelain', '-uno'])).toBe('') // 干净起点

    // 我（等价于 agent）改一个已跟踪文件 → 快照这一下**不该**在用户仓库里留下任何痕迹
    await writeFile(join(cwd, 'tracked.txt'), 'tracked-v2', 'utf8')
    const statusAfterMyChange = await userGit(cwd, ['status', '--porcelain', '-uno'])
    expect(statusAfterMyChange).toContain('tracked.txt') // 阳性对照：我那次改动**确实**被 git 看见

    await createCheckpoint({ cwd, label: 'shadow only' })

    expect(await userGit(cwd, ['log', '--oneline'])).toBe(logBefore) // ★ 用户历史没多一条
    expect(await userGit(cwd, ['rev-parse', 'HEAD'])).toBe(headBefore) // ★ HEAD 没动
    expect(await userGit(cwd, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'])).toBe(headsBefore) // ★ 分支引用没动
    // ★ index/worktree 只有我自己那次改动（快照既没 add 也没 checkout 用户仓库）
    expect(await userGit(cwd, ['status', '--porcelain', '-uno'])).toBe(statusAfterMyChange)
    // 影子仓库确实在 .daluo 下（与 sessions 同族），不是用户的 .git
    expect(shadowGitDirOf(cwd).endsWith(join('.daluo', 'snapshots', 'shadow.git'))).toBe(true)
  })

  it('★ 快照不把自己纳进去（`.daluo/` 排除）——防影子仓库自包含膨胀', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await createCheckpoint({ cwd, label: 'cp1' })
    await writeFile(join(cwd, 'a.txt'), 'v2', 'utf8')
    await createCheckpoint({ cwd, label: 'cp2' })

    const { stdout } = await run('git', [`--git-dir=${shadowGitDirOf(cwd)}`, 'ls-tree', '-r', '--name-only', 'HEAD'], { cwd })
    expect(stdout).toContain('a.txt')
    expect(stdout).not.toContain('.daluo') // ★ 自己的仓库/会话日志都不该进快照
  })

  it('★ 超上限文件被跳过且**如实列出**（不静默）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'small.txt'), 'ok', 'utf8')
    await writeFile(join(cwd, 'big.txt'), 'x'.repeat(200), 'utf8')

    const cp = await createCheckpoint({ cwd, label: 'cap', maxFileBytes: 50 })

    expect(cp.ok).toBe(true)
    expect(cp.files).toBe(1)
    expect(cp.skipped).toHaveLength(1)
    expect(cp.skipped?.[0]?.path).toBe('big.txt')
    expect(cp.skipped?.[0]?.reason).toContain('超过上限')
  })

  it('★ 永不抛：git 不可用 → ok:false + reason（快照不当会话新故障点）', async () => {
    const cwd = await tempRepo()
    const env = { ...process.env, PATH: '/nonexistent-path-for-test' }

    const cp = await createCheckpoint({ cwd, label: 'no git', env })
    expect(cp.ok).toBe(false)
    expect(cp.reason).toBeTruthy()

    const list = await listCheckpoints({ cwd, env })
    expect(list.ok).toBe(false)
    expect(list.checkpoints).toEqual([])

    const back = await restoreCheckpoint({ cwd, checkpoint: 'deadbeef', env })
    expect(back.ok).toBe(false)
    expect(back.reason).toBeTruthy()
  })

  it('无变更 → unchanged，且**不造空 commit**（快照列表长度不变）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    const first = await createCheckpoint({ cwd, label: 'cp1' })
    expect(first.ok).toBe(true)

    const again = await createCheckpoint({ cwd, label: 'cp2（无变更）' })
    expect(again.ok).toBe(true)
    expect(again.unchanged).toBe(true)
    expect(again.checkpoint).toBeUndefined()

    const list = await listCheckpoints({ cwd })
    expect(list.ok).toBe(true)
    expect(list.checkpoints).toHaveLength(1) // ★ 只有一条，没有空 commit
    expect(list.checkpoints[0]?.label).toBe('cp1')
  })

  it('listCheckpoints 新→旧、带 label 与时间；未建过仓库 → ok:false（不抛）', async () => {
    const cwd = await tempRepo()
    expect((await listCheckpoints({ cwd })).ok).toBe(false) // 还没打点 ⇒ 没有影子仓库

    await writeFile(join(cwd, 'a.txt'), '1', 'utf8')
    await createCheckpoint({ cwd, label: '第一笔' })
    await writeFile(join(cwd, 'a.txt'), '2', 'utf8')
    await createCheckpoint({ cwd, label: '第二笔' })

    const list = await listCheckpoints({ cwd })
    expect(list.ok).toBe(true)
    expect(list.checkpoints.map((c) => c.label)).toEqual(['第二笔', '第一笔']) // 新 → 旧
    expect(list.checkpoints[0]?.hash).toMatch(/^[0-9a-f]{7,}$/)
    expect(list.checkpoints[0]?.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('paths 限定：只快照指定路径（自动打点时会用「本次改过的文件」）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a', 'utf8')
    await writeFile(join(cwd, 'b.txt'), 'b', 'utf8')

    const cp = await createCheckpoint({ cwd, label: 'only a', paths: ['a.txt'] })
    expect(cp.ok).toBe(true)

    const { stdout } = await run('git', [`--git-dir=${shadowGitDirOf(cwd)}`, 'ls-tree', '-r', '--name-only', 'HEAD'], { cwd })
    expect(stdout).toContain('a.txt')
    expect(stdout).not.toContain('b.txt')
  })

  it('paths: [] 是「这批没有目标」→ no-op，不退化成全树快照', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a', 'utf8')
    await writeFile(join(cwd, 'b.txt'), 'b', 'utf8')

    const cp = await createCheckpoint({ cwd, label: 'empty scope', paths: [] })

    expect(cp).toEqual({ ok: true, unchanged: true, files: 0 })
    await expect(readFile(join(shadowGitDirOf(cwd), 'HEAD'), 'utf8')).rejects.toThrow() // 没建仓库
  })
})
