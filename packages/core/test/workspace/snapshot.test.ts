import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import { shadowGitDirOf } from '../../src/session/project-paths.ts'
import { byKey } from '../../src/workspace/keyed-serial.ts'
import { createCheckpoint, listCheckpoints, restoreCheckpoint, snapshotCost } from '../../src/workspace/snapshot.ts'

/**
 * 文件态快照 / rewind——影子 git（`spec/workspace-rewind.md`；P0-8 第一片）。
 * 四条硬约束都在这测：**不污染用户 .git** / **永不抛** / **如实记账（超限跳过要列出来）** /
 * **并发不丢也不串味**（第四片，8 并发那条）。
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

/** 两个 workspace 各写一个文件（外部落点那条判据用：同名不同父目录）。 */
async function promiseAllWrite(...dirs: string[]): Promise<void> {
  for (const d of dirs) {
    await mkdir(d, { recursive: true })
    await writeFile(join(d, 'a.txt'), `in ${d}`, 'utf8')
  }
}

/** 用户仓库的 git 输出（判据用：快照不许改它）。 */
async function userGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', args, { cwd })
  return stdout
}

describe('影子仓库的代价可见（G3-17 第三格）', () => {
  it('★ 还没有打点 ⇒ ok:true + 条数 0 + 0 字节 + **没有** reason（正常空态；issue #38）', async () => {
    const cwd = await tempRepo()
    const cost = await snapshotCost({ cwd })
    // 空态的语义（issue #38）：**读得出来，只是 0 条**——0 个快照确实没占磁盘，说「有代价」才是假的。
    // 改前这里是 `ok:false` + git 的 stderr（本地化后是「致命错误：不是 Git 仓库」），新用户第一次
    // `rewind ls` 就以为 rewind 坏了。
    expect(cost.ok).toBe(true)
    expect(cost.checkpoints).toBe(0)
    expect(cost.bytes).toBe(0)
    expect(cost.reason).toBeUndefined()
  })

  it('★ 影子目录在、却不是 git 仓库 ⇒ ok:false + 理由（空态与真故障必须分得开）', async () => {
    const cwd = await tempRepo()
    // 阴性断言的**阳性前提**：这个目录真的存在（否则下面那条 ok:false 可能只是「目录不存在」）
    await mkdir(shadowGitDirOf(cwd), { recursive: true })
    const cost = await snapshotCost({ cwd })
    expect(cost.ok).toBe(false)
    expect(cost.reason).toBeTruthy()
  })

  it('★ 打过点 ⇒ 条数与字节都量得出来（且随文件内容增长）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    const one = await createCheckpoint({ cwd, label: 'cp1' })
    expect(one.ok).toBe(true)
    const 一次 = await snapshotCost({ cwd })
    expect(一次.ok).toBe(true)
    expect(一次.checkpoints).toBe(1)
    expect(一次.bytes).toBeGreaterThan(0)

    await writeFile(join(cwd, 'b.txt'), 'x'.repeat(4096), 'utf8')
    await createCheckpoint({ cwd, label: 'cp2' })
    const 两次 = await snapshotCost({ cwd })
    expect(两次.checkpoints).toBe(2)
    expect(两次.bytes).toBeGreaterThan(一次.bytes) // 多了一条快照 ⇒ 影子仓库更大
  })
})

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

  it('listCheckpoints 新→旧、带 label 与时间；未建过仓库 → ok:true + 空表（正常空态，不抛也不报错）', async () => {
    const cwd = await tempRepo()
    const 空表 = await listCheckpoints({ cwd })
    expect(空表.ok, '「还没有快照」不是故障（issue #38）').toBe(true)
    expect(空表.checkpoints).toEqual([])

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

describe('并发打点（硬约束④；G3-13 第四条）', () => {
  it('★ 同一 workspace 并发打点：全部成功 · 互不串味 · 一条不丢', async () => {
    const cwd = await tempRepo()
    const N = 8
    for (let i = 0; i < N; i += 1) await writeFile(join(cwd, `f${i}.txt`), `内容 ${i}\n`, 'utf8')

    // 各 scoped 到自己那个文件 ⇒ 争用面全落在**同一个影子仓库**上。修前实测（6 并发）：
    // 5 个死在 `git init` 的模板拷贝竞态（`info/exclude: File exists`），只有 1 个成。
    const 结果s = await Promise.all(
      Array.from({ length: N }, (_, i) => createCheckpoint({ cwd, label: `并发 ${i}`, paths: [`f${i}.txt`] })),
    )

    // ★ 一个都不许丢
    expect(结果s.filter((r) => !r.ok).map((r) => r.reason)).toEqual([])
    expect(结果s.every((r) => r.checkpoint !== undefined)).toBe(true)

    // ★ 互不串味：第 i 次打点的 commit 里**自己的文件必须在**，且**不含任何「排在它后面」的文件**。
    //   注意影子仓库的 index 是**累积**的 —— `c_i` 里出现 `f_0..f_{i-1}` 是正常的（那正是「文件时间线」，
    //   `git commit` 提交的是整份 index，不是本次 add 的那几条路径）；「串味」指的是 `c_i` 被**后来的**
    //   任务污染 ⇒ 出现 `f_j`（`j > i`）。
    for (const [i, r] of 结果s.entries()) {
      const { stdout } = await run(
        'git',
        [`--git-dir=${shadowGitDirOf(cwd)}`, 'ls-tree', '--name-only', '-r', r.checkpoint!],
        { cwd },
      )
      const files = stdout.split('\n').filter((l) => l !== '')
      expect(files, `第 ${i} 次打点的 commit 里应当有它自己的文件`).toContain(`f${i}.txt`)
      const 越界 = files.filter((f) => {
        const m = /^f(\d+)\.txt$/.exec(f)
        return m === null || Number(m[1]) > i
      })
      expect(越界, `第 ${i} 次打点的 commit 混进了不该有的文件`).toEqual([])
    }

    // ★ 影子仓库里恰好 N 条、label 两两不同（没有空 commit，也没有被吞掉的那几条）
    const list = await listCheckpoints({ cwd })
    expect(list.ok).toBe(true)
    expect(list.checkpoints).toHaveLength(N)
    expect(new Set(list.checkpoints.map((c) => c.label)).size).toBe(N)
  })

  it('★ 键被占住时，打点与回退都得排队（同一影子仓库 = 同一把键）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    const 底 = await createCheckpoint({ cwd, label: '底', paths: ['a.txt'] })
    expect(底.ok).toBe(true)
    await writeFile(join(cwd, 'a.txt'), 'v2', 'utf8')

    // **确定性**判据。前一版写成「并发『打点 + 回退』两侧都不失败」，实测**靠不住**：只有真撞上
    // 影子仓库的 `index.lock` 才红，撞不上就绿 ⇒ 变异「`restoreCheckpoint` 不进锁」存活过一次。
    // 这里改成直接**占住这把键**（键 = 影子仓库路径，正是实现分层用的那把；`shadowGitDirOf` 是既有
    // 导出，不是为测试新开的口子）——占着时，键上的后续任务**一步都不许开始**：
    //   打点不许 commit（`listCheckpoints` 仍只有「底」那 1 条）、回退不许把 `a.txt` 写回（仍是 `v2`）。
    let 松开: () => void = () => undefined
    const 闸 = new Promise<void>((resolve) => {
      松开 = resolve
    })
    const 占着 = byKey(shadowGitDirOf(cwd), async () => {
      await 闸
    })

    const 打点 = createCheckpoint({ cwd, label: '排队打点', paths: ['a.txt'] })
    const 回退 = restoreCheckpoint({ cwd, checkpoint: 底.checkpoint! })

    // 本地 git 单文件操作几十毫秒；这里给约十倍余量（仍远在 vitest 默认超时之内）——够「不排队」的实现
    // 把活干完。不用「挂到 30s 超时」那种红法：那不算真红，也分不清是谁的错。
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(await readFile(join(cwd, 'a.txt'), 'utf8'), '占着键时回退不该已经动手').toBe('v2')
    expect((await listCheckpoints({ cwd })).checkpoints, '占着键时打点不该已经落盘').toHaveLength(1)

    松开()
    await 占着
    expect((await 打点).ok).toBe(true)
    expect((await 回退).ok).toBe(true)
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('v1')
  })
})

/**
 * **外部落点**（GitHub issue #8 第 2 项）：`DALUO_SNAPSHOT_DIR` 把影子仓库挪出项目目录。
 *
 * 隔离规则两半，都在这里落判据：
 * ①**按 workspace 分子目录**——一个 `shadow.git` 有共享的 index/HEAD，两个 workspace 共用一个目录
 *   会互相覆盖（`git add` 一边、`commit` 另一边，串味是必然的）；
 * ②**只读进程环境、不读项目 `.env`**——落点是**写盘位置**，不该由「克隆下来的仓库内容」决定。
 */
describe('外部落点 DALUO_SNAPSHOT_DIR（GitHub issue #8）', () => {
  const 外部env = (root: string): NodeJS.ProcessEnv => ({ ...process.env, DALUO_SNAPSHOT_DIR: root })

  it('★ 设了外部落点 ⇒ 快照落在 <root>/<workspace>/shadow.git，项目里一个 `.daluo` 都不建', async () => {
    const cwd = await tempRepo()
    const root = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')

    const cp = await createCheckpoint({ cwd, label: 'cp', env: 外部env(root) })
    expect(cp.ok).toBe(true)

    const dir = shadowGitDirOf(cwd, root)
    expect(dir.startsWith(root + sep)).toBe(true) // ★ 真在外部根下
    expect(await readFile(join(dir, 'HEAD'), 'utf8')).toBeTruthy() // ★ 那里真的是个 git 目录
    // ★ 项目目录里**没有** `.daluo`（没写一半、没留空目录）
    expect(existsSync(join(cwd, '.daluo'))).toBe(false)
  })

  it('★ 两个 workspace 共用一个外部根 ⇒ 互不串味（同名项目靠路径 hash 区分）', async () => {
    const 甲 = join(await tempRepo(), 'proj') // 故意同 basename：撞名正是要防的那种
    const 乙 = join(await tempRepo(), 'proj')
    const root = await tempRepo()
    await promiseAllWrite(甲, 乙)

    expect((await createCheckpoint({ cwd: 甲, label: '甲的快照', env: 外部env(root) })).ok).toBe(true)
    expect((await createCheckpoint({ cwd: 乙, label: '乙的快照', env: 外部env(root) })).ok).toBe(true)

    const 甲列 = await listCheckpoints({ cwd: 甲, env: 外部env(root) })
    const 乙列 = await listCheckpoints({ cwd: 乙, env: 外部env(root) })
    expect(甲列.checkpoints.map((c) => c.label)).toEqual(['甲的快照']) // ★ 只看得到自己那条
    expect(乙列.checkpoints.map((c) => c.label)).toEqual(['乙的快照'])
    expect(甲列.dir).not.toBe(乙列.dir) // ★ 落点不同（同名项目没被并成一个仓库）
  })

  it('★ 相对路径按 **cwd** 解析（不是按进程的 cwd）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    const cp = await createCheckpoint({ cwd, label: 'cp', env: 外部env('snap-root') })
    expect(cp.ok).toBe(true)
    const dir = shadowGitDirOf(cwd, 'snap-root')
    expect(dir.startsWith(join(cwd, 'snap-root') + sep)).toBe(true) // ★ 相对路径拼在 cwd 下
    expect(existsSync(join(dir, 'HEAD'))).toBe(true) // ★ 真的建起来了
  })

  it('★ 阴性对照：不设环境变量 ⇒ 落点逐字还是 `<cwd>/.daluo/snapshots/shadow.git`', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    const env = { ...process.env }
    delete env.DALUO_SNAPSHOT_DIR
    expect((await createCheckpoint({ cwd, label: 'cp', env })).ok).toBe(true)
    expect(existsSync(join(cwd, '.daluo', 'snapshots', 'shadow.git', 'HEAD'))).toBe(true)
    const 列 = await listCheckpoints({ cwd, env })
    expect(列.dir).toBe(shadowGitDirOf(cwd))
  })

  it('★ 项目 `.env` 里的 DALUO_SNAPSHOT_DIR **不生效**（仓库内容不许决定写盘落点）', async () => {
    // 本机真的设了这个变量时这条没有信息量（env 优先），跳过比假绿好
    if (process.env.DALUO_SNAPSHOT_DIR !== undefined) return
    const cwd = await tempRepo()
    const 陷阱 = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    // 一个不信任的仓库可以把 `.env` 写成任何值——落点若认它，等于「克隆即写盘」
    await writeFile(join(cwd, '.env'), `DALUO_SNAPSHOT_DIR=${陷阱}\n`, 'utf8')

    expect((await createCheckpoint({ cwd, label: 'cp' })).ok).toBe(true) // 不传 env ⇒ 进程环境
    expect(existsSync(join(cwd, '.daluo', 'snapshots', 'shadow.git', 'HEAD'))).toBe(true) // ★ 仍落默认
    expect(existsSync(join(陷阱, relative(陷阱, shadowGitDirOf(cwd, 陷阱))))).toBe(false) // ★ 陷阱里空着
  })

  it('★ listCheckpoints 回的 `dir` 是**当前生效**的落点（宿主据此去取）+ withFiles 数改动文件数', async () => {
    const cwd = await tempRepo()
    const root = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await createCheckpoint({ cwd, label: 'cp1', env: 外部env(root) })
    await writeFile(join(cwd, 'a.txt'), 'v2', 'utf8')
    await writeFile(join(cwd, 'b.txt'), 'new', 'utf8')
    await createCheckpoint({ cwd, label: 'cp2', env: 外部env(root) })

    const 列 = await listCheckpoints({ cwd, env: 外部env(root), withFiles: true })
    expect(列.ok).toBe(true)
    expect(列.dir).toBe(shadowGitDirOf(cwd, root)) // ★ 外部落点如实回出
    // 新 → 旧：cp2 改了 2 个文件（a.txt 改写 + b.txt 新增），cp1 是根提交（1 个文件）
    expect(列.checkpoints[0]!.label).toBe('cp2')
    expect(列.checkpoints[0]!.files).toBe(2)
    expect(列.checkpoints[1]!.files).toBe(1)

    // ★ 阴性对照：不开 withFiles 就**不写** files（少给 ≠ 猜 0——「没量到」和「改了 0 个」不是一回事）
    const 不给 = await listCheckpoints({ cwd, env: 外部env(root) })
    expect(不给.checkpoints.every((c) => c.files === undefined)).toBe(true)
  })
})
