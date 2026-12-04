import { mkdtemp, rm, writeFile, readFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createCheckpoint, type ThreadView } from '@daluo/core/internal'

import { computeTurnChanges, undoLastTurn, 定位回合 } from '../src/turn-changes.ts'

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

function 视图(turns: readonly { seq: number; role: 'user' | 'assistant'; toolCalls?: readonly ReturnType<typeof 工具调用>[] }[]): ThreadView {
  return {
    turns: turns.map((t) => ({
      seq: t.seq,
      role: t.role,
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
