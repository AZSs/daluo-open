import { mkdtemp, mkdir, rm, writeFile, readFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createCheckpoint, type ThreadView } from '@daluo/core/internal'

import { computeTurnChanges, undoLastTurn, 定位回合, 本轮该算的文件, 剔除不算改动的路径 } from '../src/turn-changes.ts'

/**
 * 回合文件改动卡的服务端口径（`spec/web-turn-changes.md`）：
 * ① 定位回合（用户的 key + 助手 seq 范围 + 改文件路径 + 被拒数）；
 * ② 每轮改动来自**真快照 diff**（不是输入行数相加）；
 * ③ 撤销只允许最后一轮，且新建文件要真的删掉、改过的要回到 before 快照。
 */

const dirs: string[] = []
async function tempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-turn-changes-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

function 工具调用(toolName: string, input: unknown, state: 'done' | 'error' = 'done'): {
  toolCallId: string
  toolName: string
  input: unknown
  state: 'done' | 'error'
} {
  return { toolCallId: `c-${String(Math.random()).slice(2)}`, toolName, input, state }
}

function 视图(turns: readonly {
  seq: number
  role: 'user' | 'assistant'
  /** `source: 'context'` = 动态上下文注入（`buildThread` 也把它投影成 user 角色，但不是用户说的话）。 */
  source?: 'context'
  toolCalls?: readonly ReturnType<typeof 工具调用>[]
}[]): ThreadView {
  return {
    turns: turns.map((t) => ({
      seq: t.seq,
      role: t.role,
      ...(t.source === undefined ? {} : { source: t.source }),
      text: '',
      reasoning: '',
      toolCalls: t.toolCalls ?? [],
    })),
    planMode: false,
    todos: [],
    inbox: { pending: [] },
    asks: { pending: [] },
    total: turns.length,
  }
}

async function 打点(cwd: string, label: string, seq: number): Promise<string> {
  const out = await createCheckpoint({ cwd, label, seq })
  expect(out.ok).toBe(true)
  return out.checkpoint ?? ''
}

describe('定位回合', () => {
  it('★ 按用户消息切轮：key = 用户 seq，助手 seq 收成区间，被拒写入单独计数', () => {
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('edit', { path: '/tmp/w/a.txt' })] },
      { seq: 20, role: 'assistant', toolCalls: [工具调用('read', { path: '/tmp/w/a.txt' }), 工具调用('write', { path: '/tmp/w/b.md' }, 'error')] },
      { seq: 30, role: 'user' },
      { seq: 40, role: 'assistant', toolCalls: [工具调用('multiedit', { paths: ['/tmp/w/c.ts'] })] },
    ])
    expect(定位回合(view)).toEqual([
      { key: 1, 首个助手seq: 10, 最后助手seq: 20, 文件路径们: ['/tmp/w/a.txt'], 被拒数: 1 },
      { key: 30, 首个助手seq: 40, 最后助手seq: 40, 文件路径们: ['/tmp/w/c.ts'], 被拒数: 0 },
    ])
  })

  it('★ 动态注入不切轮（决策 101）：context 不是用户发言，轮键仍是那条用户消息的 seq', () => {
    // 真实会话里几乎每轮都有注入（召回/记忆/技能提示），而 runner 打快照用的轮键是**用户消息** seq。
    // 若把注入当轮键，视图里的 key 就变成注入的 seq，和快照的 #turn= / #turnend= 永远对不上。
    const view = 视图([
      { seq: 2, role: 'user' },
      { seq: 4, role: 'user', source: 'context' },
      { seq: 6, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] },
      { seq: 10, role: 'user', source: 'context' },
      { seq: 12, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] },
    ])
    expect(定位回合(view)).toEqual([
      { key: 2, 首个助手seq: 6, 最后助手seq: 12, 文件路径们: [], 被拒数: 0 },
    ])
  })
})

describe('computeTurnChanges（真快照 diff）', () => {
  it('★ 两轮各算各的：第一轮用「下一轮最早的快照」收口，最后一轮 diff 到当前工作区（含新建文件）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), '1\n2\n3\n')
    await 打点(cwd, 'before: edit a.txt', 10) // 第一轮第一次写文件之前
    await writeFile(join(cwd, 'a.txt'), '1\n2\n3\n4\n5\n')
    await 打点(cwd, 'before: write b.md', 30) // 第二轮第一次写文件之前（= 一轮结束后）
    await writeFile(join(cwd, 'b.md'), '# b\n\ntext\n')
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('edit', { path: join(cwd, 'a.txt') })] },
      { seq: 20, role: 'user' },
      { seq: 30, role: 'assistant', toolCalls: [工具调用('write', { path: 'b.md' })] },
    ])
    const result = await computeTurnChanges({ cwd, view })
    expect(result.ok).toBe(true)
    expect(result.lastKey).toBe(20)
    expect(result.turns).toEqual([
      { key: 1, files: [{ path: 'a.txt', added: 2, removed: 0, status: 'M' }], added: 2, removed: 0, denied: 0, undoable: false },
      { key: 20, files: [{ path: 'b.md', added: 3, removed: 0, status: 'A' }], added: 3, removed: 0, denied: 0, undoable: true },
    ])
  })

  it('只有失败/被拒的写入：卡不出现（没有净改动，也没快照可算）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('write', { path: join(cwd, 'a.txt') }, 'error')] },
    ])
    const result = await computeTurnChanges({ cwd, view })
    // 没有快照 ⇒ 如实 ok:false + 原因（不编 0 改动卡片）
    expect(result.ok).toBe(false)
    expect(result.reason).toBeTruthy()
    expect(result.turns).toEqual([])
  })

  it('工作区外的路径不进统计（不替用户统计别人的文件）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 打点(cwd, 'before', 10)
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('write', { path: '/etc/hosts' })] },
    ])
    expect((await computeTurnChanges({ cwd, view })).turns).toEqual([])
  })
})

describe('undoLastTurn（只允许最后一轮）', () => {
  it('★ 撤销最后一轮：改过的文件回到 before 快照、新建的文件被删掉；更早的轮不能撤', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), '1\n2\n3\n')
    await 打点(cwd, 'before: edit a.txt', 10)
    await writeFile(join(cwd, 'a.txt'), '1\n2\n3\n4\n5\n')
    await 打点(cwd, 'before: write b.md', 30)
    await writeFile(join(cwd, 'b.md'), '# b\n\ntext\n')
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('edit', { path: join(cwd, 'a.txt') })] },
      { seq: 20, role: 'user' },
      { seq: 30, role: 'assistant', toolCalls: [工具调用('write', { path: 'b.md' })] },
    ])

    const 先撤早的 = await undoLastTurn({ cwd, view, key: 1 })
    expect(先撤早的.ok).toBe(false)
    expect(先撤早的.原因码).toBe('not-last')

    const 撤最后 = await undoLastTurn({ cwd, view, key: 20 })
    expect(撤最后.ok).toBe(true)
    expect(撤最后.removed).toEqual(['b.md'])
    await expect(access(join(cwd, 'b.md'))).rejects.toThrow()

    const 撤后 = await computeTurnChanges({ cwd, view })
    expect(撤后.turns).toEqual([{ key: 1, files: [{ path: 'a.txt', added: 2, removed: 0, status: 'M' }], added: 2, removed: 0, denied: 0, undoable: false }])
    // 第一轮的内容没有被误伤
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('1\n2\n3\n4\n5\n')
  })
})

/**
 * **轮起点快照**（`spec/web-turn-changes.md` 演进节）。
 *
 * 旧口径：文件表只取父会话 `write`/`edit`/`multiedit` 的入参路径。于是
 * ① bash 重定向/heredoc 写的文件、② 子代理写的文件，都不进卡——用户跑完一轮看到「没有改动」，
 * 磁盘上却多了文件（实测：一次审计会话 74 次工具调用、零次写工具）。
 * 新口径：`回合开始`（`#turn=<用户 seq>`）为基线，整段**全量 diff** 就是这一轮的改动。
 */
describe('轮起点快照（bash / 子代理写的文件也要算）', () => {
  async function 轮起点(cwd: string, turn: number): Promise<void> {
    const out = await createCheckpoint({ cwd, label: '回合开始', turn, 库: 'turn' })
    expect(out.ok).toBe(true)
  }

  it('★ 父会话零写工具、文件全是 bash 写的：按轮对齐后照样出卡（含真增删）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 轮起点(cwd, 1) // 本轮开始（用户消息 seq = 1）
    // 下面两笔都**不在任何工具入参里**（bash 干的）
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n')
    await writeFile(join(cwd, 'b.md'), '# b\n\ntext\n')
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('bash', { command: "cat > b.md <<'EOF'" })] },
    ])
    const result = await computeTurnChanges({ cwd, view })
    expect(result.ok).toBe(true)
    expect(result.turns).toEqual([{
      key: 1,
      files: [
        { path: 'a.txt', added: 1, removed: 0, status: 'M' },
        { path: 'b.md', added: 3, removed: 0, status: 'A' },
      ],
      added: 4, removed: 0, denied: 0, undoable: true,
    }])
  })

  it('★ 子代理写的文件算在「发起它的那一轮」里（父会话只调了 subagent）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 轮起点(cwd, 1)
    await writeFile(join(cwd, 'out.md'), '报告\n') // 子代理写的
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('subagent', { task: '写报告' })] },
    ])
    expect((await computeTurnChanges({ cwd, view })).turns).toEqual([{
      key: 1,
      files: [{ path: 'out.md', added: 1, removed: 0, status: 'A' }],
      added: 1, removed: 0, denied: 0, undoable: true,
    }])
  })

  it('轮起点在、但这一轮没有净改动也没有被拒：卡不出现（不画空卡）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 轮起点(cwd, 1)
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] },
    ])
    expect((await computeTurnChanges({ cwd, view })).turns).toEqual([])
  })

  it('旧快照项目（只有 `#seq=`）走原口径：bash 改的文件不追溯进来（兼容不倒退）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 打点(cwd, 'before: edit a.txt', 10)
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n')
    await writeFile(join(cwd, 'bash-only.md'), 'x\n') // 旧口径里没人认领这笔
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('edit', { path: join(cwd, 'a.txt') })] },
    ])
    expect((await computeTurnChanges({ cwd, view })).turns).toEqual([{
      key: 1,
      files: [{ path: 'a.txt', added: 1, removed: 0, status: 'M' }],
      added: 1, removed: 0, denied: 0, undoable: true,
    }])
  })

  it('★ 撤销按轮：回到轮起点——bash 改的恢复原样、bash 新建的被删掉', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 轮起点(cwd, 1)
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n')
    await writeFile(join(cwd, 'b.md'), '# b\n\ntext\n')
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('bash', { command: 'printf > b.md' })] },
    ])
    const 撤 = await undoLastTurn({ cwd, view, key: 1 })
    expect(撤.ok).toBe(true)
    expect(撤.removed).toEqual(['b.md'])
    expect(撤.restored).toEqual(['a.txt'])
    expect(await readFile(join(cwd, 'a.txt'), 'utf8')).toBe('a\n')
    await expect(access(join(cwd, 'b.md'))).rejects.toThrow()
  })
})

/**
 * 决策 98（2026-12-06，用户看卡「已编辑 353 个文件」问「daluo 一次不可能有这么多变更」）：
 * 全量 diff 会把这一轮**自己的命令**吐出来的产物（安装包暂存目录、截图）算成「已编辑」。
 * 新文件必须能归因到工具；例外是「这一轮压根没用写工具」——那时新文本文件照算（审计轮/子代理轮）。
 */
describe('本轮该算的文件（产物不算改动）', () => {
  const 文件 = (path: string, status: 'A' | 'M' | 'D', binary?: boolean): { path: string; status: 'A' | 'M' | 'D'; added: number; removed: number; binary?: boolean } => ({
    path, status, added: 1, removed: 0, ...(binary === true ? { binary: true } : {}),
  })

  it('★ 用过写工具：新文件只认工具写过的路径，产物不进卡；M/D 照旧全算', () => {
    const 全部 = [
      文件('src/a.ts', 'M'),
      文件('src/gone.ts', 'D'),
      文件('src/new.ts', 'A'),
      文件('.scratch/win-067/out/setup.exe', 'A', true),
      文件('.scratch/win-067/build.log', 'A'),
    ]
    const 算 = 本轮该算的文件(全部, { 工具路径: new Set(['src/new.ts']), 用过写工具: true })
    expect(算.map((f) => f.path)).toEqual(['src/a.ts', 'src/gone.ts', 'src/new.ts'])
  })

  it('★ 零写工具（审计轮/只调子代理）：新文本文件照算，二进制产物仍不算', () => {
    const 全部 = [
      文件('report.md', 'A'),
      文件('.scratch/shot.png', 'A', true),
    ]
    const 算 = 本轮该算的文件(全部, { 工具路径: new Set(), 用过写工具: false })
    expect(算.map((f) => f.path)).toEqual(['report.md'])
  })

  it('真轮次：bash 造一堆产物、工具只写一个文件 ⇒ 卡上只报工具写的 + 被改的', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a' + String.fromCharCode(10))
    const 点 = await createCheckpoint({ cwd, label: '回合开始', turn: 1, 库: 'turn' })
    expect(点.ok).toBe(true)
    await writeFile(join(cwd, 'a.txt'), 'a' + String.fromCharCode(10) + 'b' + String.fromCharCode(10))
    await writeFile(join(cwd, 'src.ts'), 'export const x = 1' + String.fromCharCode(10))
    await writeFile(join(cwd, 'build.log'), 'noise' + String.fromCharCode(10))
    await writeFile(join(cwd, 'packed.bin'), Buffer.from([0, 1, 2]))
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('write', { path: join(cwd, 'src.ts') }), 工具调用('bash', { command: 'npm run build' })] },
    ])
    const result = await computeTurnChanges({ cwd, view })
    expect(result.turns[0]?.files.map((f) => f.path)).toEqual(['a.txt', 'src.ts'])
    expect(result.turns[0]?.added).toBe(2)
    expect(result.turns[0]?.undoable).toBe(true)
  })
})

/**
 * 决策 99（2026-12-06，用户第二次追问「.scratch 这种临时文件，为什么会展示呢，不用吧」）：
 * **被 `.gitignore` 忽略的路径不算改动**。上个版本只排掉了「新文件」，删除（D）照算 ——
 * 于是「先被快照收录、后来才被忽略」的产物树被删时，又以 91 条 D 冒充「已编辑 114 个文件」。
 */
describe('被忽略的路径不算改动（决策 99）', () => {
  async function 轮起点(cwd: string, turn: number): Promise<void> {
    const out = await createCheckpoint({ cwd, label: '回合开始', turn, 库: 'turn' })
    expect(out.ok).toBe(true)
  }

  it('★ 忽略目录里的删除被排掉，非忽略的删除照算（判据是 .gitignore，不是「删除」）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'keep.txt'), 'k\n')
    await writeFile(join(cwd, 'gone.txt'), 'g\n')
    await mkdir(join(cwd, 'build'), { recursive: true })
    await writeFile(join(cwd, 'build', 'out.pak'), 'x\n')
    await 轮起点(cwd, 1) // 此刻 build/ 还没被忽略 ⇒ 进了快照（真实事故正是「先收录、后忽略」）
    await writeFile(join(cwd, '.gitignore'), 'build/\n')
    await rm(join(cwd, 'build'), { recursive: true })
    await rm(join(cwd, 'gone.txt'))
    const view = 视图([{ seq: 1, role: 'user' }, { seq: 10, role: 'assistant' }])
    const 结果 = await computeTurnChanges({ cwd, view })
    expect(结果.ok).toBe(true)
    expect(结果.turns.map((t) => t.files.map((f) => `${f.path}:${f.status}`))).toEqual([['.gitignore:A', 'gone.txt:D']])
  })
})

/**
 * 决策 100（2026-12-06，用户第三次追问「这些是今天，12月6号改的文件？」）：
 * **回合结束时存一份终点快照**，让「最后一轮」的右边界不再是「查询时刻的工作区」。
 *
 * 旧口径：轮起点只给左边界，右边界取「当前工作区」⇒ 最后一轮（用户刚看完的那一轮）的窗口朝未来
 * 敞开，回合结束后别的会话写进工作区的文件全被算进这一轮。真机症状：一轮 20:31 结束，卡片里列着
 * 20:53 / 21:06 / 22:07 由别的会话提交的 spec 文件（提交时间已逐文件核实）。
 */
describe('回合终点快照（决策 100）', () => {
  async function 轮起点(cwd: string, turn: number): Promise<void> {
    // `allowEmpty`：与 `checkpointTurnStart` 同口径——树没变也要落一格（否则「这一轮从这儿开始」没有位置）
    const out = await createCheckpoint({ cwd, label: '回合开始', turn, allowEmpty: true, 库: 'turn' })
    expect(out.ok).toBe(true)
  }
  async function 回合终点(cwd: string, turn: number): Promise<void> {
    // 同上：终点必须真的占一格，不然它根本不存在（这条踩过：helper 少传 allowEmpty，起点被静默吞掉）
    const out = await createCheckpoint({ cwd, label: '回合结束', turnEnd: turn, allowEmpty: true, 库: 'turn' })
    expect(out.ok).toBe(true)
  }

  it('★ 回合结束之后别的会话写进工作区的文件不算进那一轮（右边界 = 终点，不是「此刻」）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 轮起点(cwd, 1)
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n') // 这一轮改的
    await 回合终点(cwd, 1)
    // 回合结束之后才出现的新文件（另一会话/用户手改/别的进程）——决策 98 的「零写工具轮新文件全算」
    // 会把它吞进来，唯一的挡法就是给窗口一个真的右边界
    await writeFile(join(cwd, 'other.md'), '别的会话写的\n')
    const view = 视图([{ seq: 1, role: 'user' }, { seq: 10, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] }])
    expect((await computeTurnChanges({ cwd, view })).turns).toEqual([{
      key: 1,
      files: [{ path: 'a.txt', added: 1, removed: 0, status: 'M' }],
      added: 1, removed: 0, denied: 0, undoable: true,
    }])
  })

  it('★ 有终点就用它，不用「下一轮起点」：两轮之间的空档不属于任何一轮', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 轮起点(cwd, 1)
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n')
    await 回合终点(cwd, 1)
    await writeFile(join(cwd, 'gap.md'), '空档里别的会话写的\n') // 既不属于第一轮，也不属于第二轮
    await 轮起点(cwd, 20) // 轮键 = 发起这一轮的用户消息 seq（视图里 seq=20 那条）
    await writeFile(join(cwd, 'c.txt'), 'c\n')
    await 回合终点(cwd, 20)
    const view = 视图([
      { seq: 1, role: 'user' },
      { seq: 10, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] },
      { seq: 20, role: 'user' },
      { seq: 30, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] },
    ])
    const 结果 = await computeTurnChanges({ cwd, view })
    expect(结果.turns.map((t) => [t.key, t.files.map((f) => `${f.path}:${f.status}`)])).toEqual([
      [1, ['a.txt:M']],
      [20, ['c.txt:A']],
    ])
  })

  it('★ 同一轮结束两次（让出等待后续跑）⇒ 右边界取最后一次终点', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 轮起点(cwd, 1)
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n')
    await 回合终点(cwd, 1) // 第一次「结束」：task_wait 让出等待
    await writeFile(join(cwd, 'a.txt'), 'a\nb\nc\n') // 续跑仍是同一轮（没有新的用户消息）
    await 回合终点(cwd, 1)
    await writeFile(join(cwd, 'other.md'), '之后别的会话写的\n')
    const view = 视图([{ seq: 1, role: 'user' }, { seq: 10, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] }])
    expect((await computeTurnChanges({ cwd, view })).turns.map((t) => [t.added, t.removed, t.files.map((f) => f.path)])).toEqual([[2, 0, ['a.txt']]])
  })

  it('★ 比起点更旧的终点不算右边界（子代理撞号：`#turnend=1` 属于别人）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 回合终点(cwd, 1) // 更早的一次「结束」——轮号撞上了，但它早于本轮起点
    await 轮起点(cwd, 1)
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n')
    await writeFile(join(cwd, 'out.md'), 'x\n') // 本轮 bash 写的，没有终点 ⇒ 应当照算
    const view = 视图([{ seq: 1, role: 'user' }, { seq: 10, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] }])
    expect((await computeTurnChanges({ cwd, view })).turns[0]?.files.map((f) => f.path).length).toBe(2)
  })
  it('没有终点快照（这一轮还在跑 / 旧版本打的点）⇒ 退回「当前工作区」，不倒退', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 轮起点(cwd, 1)
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n')
    await writeFile(join(cwd, 'out.md'), 'x\n')
    const view = 视图([{ seq: 1, role: 'user' }, { seq: 10, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] }])
    expect((await computeTurnChanges({ cwd, view })).turns[0]?.files.map((f) => f.path)).toEqual(['a.txt', 'out.md'])
  })

  it('★ 一轮中间夹着注入（真实会话的样子）：轮键不跑偏，终点照旧关窗', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 轮起点(cwd, 2)
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n')
    await 回合终点(cwd, 2)
    await writeFile(join(cwd, 'late.md'), '回合结束之后别的会话写的\n')
    // 用户消息 seq=2，中间两次 context/injected（4、10）——注入不切轮，key 仍是 2
    const view = 视图([
      { seq: 2, role: 'user' },
      { seq: 4, role: 'user', source: 'context' },
      { seq: 6, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] },
      { seq: 10, role: 'user', source: 'context' },
      { seq: 12, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] },
    ])
    expect((await computeTurnChanges({ cwd, view })).turns.map((t) => [t.key, t.files.map((f) => f.path)])).toEqual([
      [2, ['a.txt']],
    ])
  })
})

describe('会话归属（决策 102）', () => {
  async function 轮起点(cwd: string, turn: number, session: string): Promise<void> {
    const out = await createCheckpoint({ cwd, label: '回合开始', turn, session, allowEmpty: true, 库: 'turn' })
    expect(out.ok).toBe(true)
  }
  async function 回合终点(cwd: string, turn: number, session: string): Promise<void> {
    const out = await createCheckpoint({ cwd, label: '回合结束', turnEnd: turn, session, allowEmpty: true, 库: 'turn' })
    expect(out.ok).toBe(true)
  }

  it('★ 同一工作区两条会话的轮号都从 2 起：起点终点都不许跨会话认领', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await 轮起点(cwd, 2, 's-a')
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n') // 会话 A 改的
    await 回合终点(cwd, 2, 's-a')
    await 轮起点(cwd, 2, 's-b') // 会话 B 也是第 2 轮（每条会话的用户消息 seq 都从 2 起）
    await writeFile(join(cwd, 'c.txt'), 'c\n') // 会话 B 写的
    await 回合终点(cwd, 2, 's-b')
    await writeFile(join(cwd, 'late.md'), '两条会话都结束之后别的进程写的\n')
    const 一条 = 视图([{ seq: 2, role: 'user' }, { seq: 6, role: 'assistant', toolCalls: [工具调用('bash', { command: 'ls' })] }])
    const A = await computeTurnChanges({ cwd, view: 一条, session: 's-a' })
    const B = await computeTurnChanges({ cwd, view: 一条, session: 's-b' })
    // A 只算自己那条窗口里的 a.txt（不能被 B 的终点带走 c.txt，也不能被 B 的起点当基线）
    expect(A.turns.map((t) => [t.key, t.files.map((f) => f.path)])).toEqual([[2, ['a.txt']]])
    expect(B.turns.map((t) => [t.key, t.files.map((f) => f.path)])).toEqual([[2, ['c.txt']]])
  })
})


/**
 * 决策 104（2026-12-06，用户：「后台临时目录 GC 有时会在工作区根吐垃圾文件 … 会进回合卡也一起修掉」）：
 * **跑偏的绝对路径不算改动**。形状 = 单段 + 盘符冒号开头（`C：Usersadmin…done`）；成因见
 * `core/src/workspace/runaway-path.ts` 文件头：宿主绝对路径被拼进 POSIX 壳命令，反斜杠被吃掉、
 * 冒号被 MSYS 换成全角，文件落在工作区根。
 */
describe('跑偏的绝对路径不算改动（决策 104）', () => {
  it('★ 工作区根上那个垃圾文件不进卡、也不并进 +/−（判据是形状，不是后缀）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const 起点 = await createCheckpoint({ cwd, label: '回合开始', turn: 1, allowEmpty: true, 库: 'turn' })
    expect(起点.ok).toBe(true)
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n') // 这一轮真改的
    // 事故原样：某条命令把 `C:\Users\admin\AppData\Local\Temp\daluo-bg-gc-xxxx\done` 拼进了壳
    await writeFile(join(cwd, 'C：UsersadminAppDataLocalTempdaluo-bg-gc-NMLgvVdone'), 'x\n')
    const view = 视图([{ seq: 1, role: 'user' }, { seq: 10, role: 'assistant', toolCalls: [工具调用('bash', { command: 'npm test' })] }])
    const 结果 = await computeTurnChanges({ cwd, view })
    expect(结果.turns.map((t) => t.files.map((f) => f.path))).toEqual([['a.txt']])
    expect(结果.turns[0]?.added, '垃圾文件不许并进 +/−').toBe(1)
  })

  it('★ 两把筛子各管一摊：形状判据不看 .gitignore，忽略判据不看形状（互不顶替）', () => {
    const 忽略 = new Set(['build/out.pak'])
    const 留下 = 剔除不算改动的路径(
      [
        { path: 'a.txt', added: 1, removed: 0, status: 'M' },
        { path: 'build/out.pak', added: 3, removed: 0, status: 'A' },
        { path: 'C：UsersadminAppDataLocalTempdaluodone', added: 0, removed: 0, status: 'A' },
      ],
      忽略,
    )
    expect(留下.map((f) => f.path)).toEqual(['a.txt'])
  })
})

