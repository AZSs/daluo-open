import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  WorkspaceLog,
  WorkspaceEvent,
  foldWorkspaceRegistry,
  findWorkspaceByRoot,
} from '../../src/workspace/workspace.ts'

/** 工作区注册表（spec/workspace.md）：跨项目的「有哪些工作区」真相——第三种日志，同一套 restore→fold→append。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ws-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 建一个「像项目」的目录（create 只登记已存在目录）。 */
async function projectDir(name: string): Promise<string> {
  const root = join(await tempDir(), name)
  await mkdir(root, { recursive: true })
  return root
}

function logFileOf(dir: string): string {
  return join(dir, 'workspaces.jsonl')
}

describe('fold：投影与违规拒应用', () => {
  it('重放等价：restore(file) 与手工 fold 全量事件深比较相等，且两次 restore 相等', async () => {
    const dir = await tempDir()
    const a = await projectDir('a')
    const b = await projectDir('b')
    const file = logFileOf(dir)
    const log = await WorkspaceLog.restore(file)
    await log.create({ root: a })
    await log.create({ root: b })
    await log.reorder(log.list()[1]!.workspaceId, log.list()[0]!.workspaceId)
    await log.rename(log.list()[0]!.workspaceId, '甲')

    const again = await WorkspaceLog.restore(file)
    expect(again.state).toEqual(log.state) // 幂等重放
    expect(again.state).toEqual(foldWorkspaceRegistry(log.snapshot())) // 增量 fold ≡ 全量 fold
    expect(again.state.failures).toEqual([]) // 合法序列不产生违规
  })

  it('事件契约：版本头 + seq 从 1 单调 + 字段齐（磁盘是唯一真相）', async () => {
    const dir = await tempDir()
    const root = await projectDir('a')
    const file = logFileOf(dir)
    const log = await WorkspaceLog.restore(file)
    const r = await log.create({ root })
    await log.unregister(r.workspaceId)

    const lines = (await readFile(file, 'utf8')).split('\n').filter((l) => l.trim() !== '')
    expect(JSON.parse(lines[0]!)).toEqual({ $daluoFormat: expect.any(Number) }) // 首行版本头
    const events = lines.slice(1).map((l) => WorkspaceEvent.parse(JSON.parse(l)))
    expect(events.map((e) => e.seq)).toEqual([1, 2]) // 单调从 1 起
    expect(events.map((e) => e.type)).toEqual(['workspace/created', 'workspace/unregistered'])
    expect(events[0]!.workspaceId).toBe(r.workspaceId)
  })

  it('★ 手写进日志的违规（绕过 WorkspaceLog）→ 拒应用 + 记 failures，不抛（磁盘/内存不许分叉）', () => {
    const ts = new Date().toISOString()
    const state = foldWorkspaceRegistry([
      { seq: 1, ts, type: 'workspace/created', workspaceId: 'w1', root: '/a', title: '甲' }, // ok
      { seq: 2, ts, type: 'workspace/created', workspaceId: 'w2', root: '/b', title: '甲' }, // title 重名 → 拒
      { seq: 3, ts, type: 'workspace/renamed', workspaceId: 'nope', title: '乙' }, // 未知 id → 拒
      { seq: 4, ts, type: 'workspace/reordered', workspaceId: 'w1', before: 'w1' }, // 锚点自指 → 拒
      { seq: 5, ts, type: 'workspace/reordered', workspaceId: 'w1', before: 'ghost' }, // 锚点不存在 → 拒
      // ★ 这条**合法**：seq 2 被拒了 ⇒ /b 从没登记过，root 是空的（拒应用不留残留）
      { seq: 6, ts, type: 'workspace/created', workspaceId: 'w3', root: '/b', title: '丙' },
      { seq: 7, ts, type: 'workspace/created', workspaceId: 'w4', root: '/a', title: '丁' }, // root 与 w1 重复 → 拒
    ])
    expect(state.workspaces.map((w) => w.workspaceId)).toEqual(['w1', 'w3'])
    expect(state.failures).toHaveLength(5)
    expect(state.failures.join('\n')).toContain('title 已被占用')
    expect(state.failures.join('\n')).toContain('未登记或已注销')
    expect(state.failures.join('\n')).toContain('before 指向自己')
    expect(state.failures.join('\n')).toContain('before 锚点不存在')
    expect(state.failures.join('\n')).toContain('root 已登记')
  })
})

describe('自审发现的反例（回归样本，逐条固化）', () => {
  it('★ 手写的空 title **不能**让整表不可读：restore 成功 + 记 failures（初版会抛 corrupt）', async () => {
    const dir = await tempDir()
    const file = logFileOf(dir)
    await writeFile(file, JSON.stringify({ $daluoFormat: 1 }) + '\n' +
      JSON.stringify({ seq: 1, ts: 't', type: 'workspace/created', workspaceId: 'w1', root: '/a', title: '' }) + '\n' +
      JSON.stringify({ seq: 2, ts: 't', type: 'workspace/created', workspaceId: 'w2', root: '/b', title: '乙' }) + '\n')
    const log = await WorkspaceLog.restore(file) // ← 初版在这里抛 corrupt workspace log（整表不可读）
    expect(log.list().map((w) => w.workspaceId)).toEqual(['w2']) // 坏的被拒、好的照旧可用
    expect(log.state.failures.join('\n')).toContain('title 为空')
  })

  it('★ 手写的空 workspaceId / 空 root / 空 before → 拒应用 + 记 failures', () => {
    const ts = 't'
    const state = foldWorkspaceRegistry([
      { seq: 1, ts, type: 'workspace/created', workspaceId: '', root: '/a', title: '甲' },
      { seq: 2, ts, type: 'workspace/created', workspaceId: 'w1', root: '', title: '乙' },
      { seq: 3, ts, type: 'workspace/created', workspaceId: 'w2', root: '/b', title: '丙' },
      { seq: 4, ts, type: 'workspace/reordered', workspaceId: 'w2', before: '' },
    ])
    expect(state.workspaces.map((w) => w.workspaceId)).toEqual(['w2'])
    expect(state.failures.join('\n')).toContain('workspaceId 为空')
    expect(state.failures.join('\n')).toContain('root 为空')
    expect(state.failures.join('\n')).toContain('before 为空')
  })

  it('★ 日志被外部写坏留了 seq 跳号（1,2,4）→ 新事件取**末条 +1**，不撞号', async () => {
    const dir = await tempDir()
    const file = logFileOf(dir)
    const ts = 't'
    await writeFile(file, JSON.stringify({ $daluoFormat: 1 }) + '\n' +
      JSON.stringify({ seq: 1, ts, type: 'workspace/created', workspaceId: 'w1', root: '/a', title: '甲' }) + '\n' +
      JSON.stringify({ seq: 2, ts, type: 'workspace/created', workspaceId: 'w2', root: '/b', title: '乙' }) + '\n' +
      JSON.stringify({ seq: 4, ts, type: 'workspace/created', workspaceId: 'w3', root: '/c', title: '丙' }) + '\n')
    const log = await WorkspaceLog.restore(file)
    await log.create({ root: await projectDir('d') })
    const seqs = log.snapshot().map((e) => e.seq)
    expect(seqs).toEqual([1, 2, 4, 5]) // 初版会给出 [1,2,4,4]（撞号）
    expect(new Set(seqs).size).toBe(seqs.length)
  })
})

describe('create：幂等 / realpath 判重 / 目录必须存在', () => {
  it('★ 幂等：同 root 第二次不写事件、id 相同、created=false', async () => {
    const dir = await tempDir()
    const root = await projectDir('a')
    const log = await WorkspaceLog.restore(logFileOf(dir))
    const first = await log.create({ root })
    expect(first.created).toBe(true)
    const before = log.snapshot().length
    const second = await log.create({ root })
    expect(second.created).toBe(false)
    expect(second.workspaceId).toBe(first.workspaceId)
    expect(log.snapshot().length).toBe(before) // 没多写一条
  })

  it('★ realpath 判重：经符号链接指向同一目录 → 判为同一工作区（不双登记）', async (ctx) => {
    const dir = await tempDir()
    const root = await projectDir('real')
    const link = join(dir, 'link-to-real')
    // 该判据依赖**真**符号链接：Windows 无管理员权限时 symlink 抛 EPERM——环境造不出就跳过
    // （折算成通过/失败都是假信号），其余错误仍抛。
    try {
      await symlink(root, link)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EPERM' || code === 'EACCES') {
        ctx.skip()
        return
      }
      throw error
    }

    const log = await WorkspaceLog.restore(logFileOf(dir))
    const first = await log.create({ root })
    const viaLink = await log.create({ root: link })
    expect(viaLink.created).toBe(false)
    expect(viaLink.workspaceId).toBe(first.workspaceId)
    expect(log.list()).toHaveLength(1)
    // 存的是 realpath（macOS 上 /tmp 与 /private/tmp 是同一处，只比字符串会双登记）
    expect(viaLink.root).toBe(await realpath(root))
  })

  it('目录不存在 → fail loud（不先登记后校验）', async () => {
    const dir = await tempDir()
    const log = await WorkspaceLog.restore(logFileOf(dir))
    await expect(log.create({ root: join(dir, 'nope') })).rejects.toThrow('目录不存在')
    expect(log.snapshot()).toEqual([]) // 被拒的登记没有留下任何事件
  })

  it('★ 传给 create 的是文件（存在但非目录）→ 抛「不是目录」', async () => {
    const dir = await tempDir()
    const file = join(dir, 'a.txt')
    await writeFile(file, 'x')
    const log = await WorkspaceLog.restore(logFileOf(dir))
    await expect(log.create({ root: file })).rejects.toThrow('不是目录')
  })

  it('title 缺省取 basename；重名 → 落盘前抛（注册表没动）', async () => {
    const dir = await tempDir()
    const a = await projectDir('same')
    const b = join(await tempDir(), 'same')
    await mkdir(b, { recursive: true })
    const log = await WorkspaceLog.restore(logFileOf(dir))
    const first = await log.create({ root: a })
    expect(first.title).toBe('same')
    const events = log.snapshot().length
    await expect(log.create({ root: b })).rejects.toThrow('title 已被占用')
    expect(log.snapshot().length).toBe(events) // 被拒的事件**没有**落盘
    // 显式给 title 就能登记（错误信息里承诺的出路真的走得通）
    const ok = await log.create({ root: b, title: 'same-2' })
    expect(ok.created).toBe(true)
  })
})

describe('顺序 / 改名 / 取消登记', () => {
  it('★ reorder 锚点语义：插到锚点前；省略锚点 → 末尾（重放结果相同）', async () => {
    const dir = await tempDir()
    const file = logFileOf(dir)
    const log = await WorkspaceLog.restore(file)
    const a = await log.create({ root: await projectDir('a') })
    const b = await log.create({ root: await projectDir('b') })
    const c = await log.create({ root: await projectDir('c') })
    expect(log.list().map((w) => w.title)).toEqual(['a', 'b', 'c'])

    await log.reorder(c.workspaceId, a.workspaceId) // c 移到 a 前
    expect(log.list().map((w) => w.title)).toEqual(['c', 'a', 'b'])
    await log.reorder(c.workspaceId) // 省略锚点 → 末尾
    expect(log.list().map((w) => w.title)).toEqual(['a', 'b', 'c'])

    const replayed = await WorkspaceLog.restore(file)
    expect(replayed.list().map((w) => w.title)).toEqual(['a', 'b', 'c'])
  })

  it('rename 生效且重名被拒；空 title 被拒', async () => {
    const dir = await tempDir()
    const log = await WorkspaceLog.restore(logFileOf(dir))
    const a = await log.create({ root: await projectDir('a') })
    const b = await log.create({ root: await projectDir('b') })
    await log.rename(a.workspaceId, '甲')
    expect(log.list()[0]!.title).toBe('甲')
    await expect(log.rename(b.workspaceId, '甲')).rejects.toThrow('已被占用')
    await expect(log.rename(a.workspaceId, '   ')).rejects.toThrow()
    expect(log.list()[0]!.title).toBe('甲') // 两次拒绝都没改到状态
  })

  it('★ 取消登记：摘登记不动磁盘；再登记同 root 得到**新 id**（墓碑语义）', async () => {
    const dir = await tempDir()
    const root = await projectDir('proj')
    const marker = join(root, 'README.md')
    await writeFile(marker, 'hi')
    const log = await WorkspaceLog.restore(logFileOf(dir))
    const first = await log.create({ root })

    await log.unregister(first.workspaceId)
    expect(log.list()).toHaveLength(0) // 不进列表
    expect(findWorkspaceByRoot(log.state, first.root)).toBeUndefined() // root 索引已清（不会解析到墓碑）
    expect(await readFile(marker, 'utf8')).toBe('hi') // 「retaining files」——目录内容没被动过

    const again = await log.create({ root })
    expect(again.created).toBe(true)
    expect(again.workspaceId).not.toBe(first.workspaceId) // 墓碑：id 不复用
    expect(log.list()).toHaveLength(1)
  })

  it('取消登记两次 / 对未知 id 操作 → 抛（不是静默 no-op）', async () => {
    const dir = await tempDir()
    const log = await WorkspaceLog.restore(logFileOf(dir))
    const a = await log.create({ root: await projectDir('a') })
    await log.unregister(a.workspaceId)
    await expect(log.unregister(a.workspaceId)).rejects.toThrow('未登记或已注销')
    await expect(log.rename('ws-ghost', 'x')).rejects.toThrow('未登记或已注销')
    await expect(log.reorder('ws-ghost')).rejects.toThrow('未登记或已注销')
  })
})

describe('存储层：版本头 / 缺失 / 损坏 / 并发', () => {
  it('文件不存在 → 空注册表（不是错误）', async () => {
    const log = await WorkspaceLog.restore(join(await tempDir(), 'nope.jsonl'))
    expect(log.list()).toEqual([])
    expect(log.snapshot()).toEqual([])
  })

  it('中间行损坏 → throw（指出行号与文件）；末行残缺 → 容忍丢弃（torn tail，纪律见 spec/jsonl-store.md）', async () => {
    const dir = await tempDir()
    const file = logFileOf(dir)
    const log = await WorkspaceLog.restore(file)
    await log.create({ root: await projectDir('a') })
    // 坏行后面再跟一行合法事件：坏行成了「中间行」→ fail loud（纯末行残缺会被 log-io 容忍，单测在 log-io.test.ts）
    await appendFile(file, '{ 这不是 JSON\n' +
      JSON.stringify({ seq: 9, ts: 't', type: 'workspace/created', workspaceId: 'w9', root: '/zz', title: 'zz' }) + '\n')
    await expect(WorkspaceLog.restore(file)).rejects.toThrow(/corrupt workspace log/)
  })

  it('★ 末行残缺（torn tail，物理写一半）→ 容忍丢弃，注册表仍可读', async () => {
    const dir = await tempDir()
    const file = logFileOf(dir)
    // 崩溃残行：完整事件之后写一半被杀，无尾换行
    await writeFile(file, JSON.stringify({ $daluoFormat: 1 }) + '\n' +
      JSON.stringify({ seq: 1, ts: 't', type: 'workspace/created', workspaceId: 'w1', root: '/a', title: '甲' }) + '\n' +
      '{"seq":2,"ts":"t","type":"workspace/crea', 'utf8')
    const log = await WorkspaceLog.restore(file) // 此前这里抛 corrupt → 整个注册表不可读
    expect(log.list().map((w) => w.workspaceId)).toEqual(['w1'])
  })

  it('超版本 fail loud（需升级才读）', async () => {
    const dir = await tempDir()
    const file = logFileOf(dir)
    await writeFile(file, JSON.stringify({ $daluoFormat: 999 }) + '\n')
    await expect(WorkspaceLog.restore(file)).rejects.toThrow(/format version 999/)
  })

  it('★ 并发 create 串行化：seq 不撞号、每个目录都被登记', async () => {
    const dir = await tempDir()
    const log = await WorkspaceLog.restore(logFileOf(dir))
    const roots = await Promise.all(['a', 'b', 'c', 'd'].map((n) => projectDir(n)))
    await Promise.all(roots.map((root) => log.create({ root })))
    expect(log.snapshot().map((e) => e.seq)).toEqual([1, 2, 3, 4])
    expect(new Set(log.list().map((w) => w.workspaceId)).size).toBe(4)
    const replayed = await WorkspaceLog.restore(log.file)
    expect(replayed.state).toEqual(log.state)
  })

  /**
   * issue #40：`daluo workspace add` 是**另一个进程可以并发调**的一次性命令。
   * 同进程内的 `chain` 管不住它 —— 每个进程各持一个 `WorkspaceLog` 实例、各自 `restore` 拿末条 seq
   * 再加一，得到 `[1,2,3,4,4,4,5,6]` 这样的重复 seq，而**没有一层报错**。
   *
   * 判据用「8 个独立实例」造出跨进程的形状（实例之间唯一的共享物就是磁盘上的文件，与真实现场同构）：
   * 只留进程内 `chain` 时这条会红（改前实测同一形状落出重复 seq）。
   */
  it('★ 跨实例（=跨进程形状）8 个并发 add：注册表 seq 严格 1..8 无重复，ls 列出全部 8 条', async () => {
    const dir = await tempDir()
    const file = logFileOf(dir)
    const roots = await Promise.all(['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'].map((n) => projectDir(n)))
    // 先各自 restore（模拟 8 个进程启动时都读到空注册表），再同时写
    const logs = await Promise.all(roots.map(() => WorkspaceLog.restore(file)))
    await Promise.all(logs.map((log, i) => log.create({ root: roots[i]! })))

    const 磁盘 = await WorkspaceLog.restore(file)
    expect(磁盘.snapshot().map((e) => e.seq), '跨进程并发下 seq 必须单调唯一（改前会出重复）').toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(磁盘.list()).toHaveLength(8)
    expect(磁盘.state.failures).toEqual([])
  })
})
