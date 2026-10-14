import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, createCheckpoint } from '@daluo/core/internal'

import { runSessionCommand, sessionUsage } from '../src/session.ts'

import { listSessions, printSessions } from '../src/ls.ts'
import { resolveResumeTarget } from '../src/args.ts'

/**
 * daluo session（spec/session-lifecycle.md 决策 3）：会话生命周期的 CLI 面——真文件 E2E。
 * rename → restore 重放 title 在；archive 后 ls 缺省不见 / --archived 见 / unarchive 后又见；
 * fork 输出新文件名且 --resume 可续；空 title / --at 越界 → exit 42 不静默。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-session-cli-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Harness {
  cwd: string
  out: string[]
  err: string[]
  run: (argv: string[]) => Promise<number>
}

async function harness(): Promise<Harness> {
  const dir = await tempDir()
  const out: string[] = []
  const err: string[] = []
  return {
    cwd: dir,
    out,
    err,
    run: (argv) => runSessionCommand(argv, { out: (l) => out.push(l), err: (l) => err.push(l), cwd: dir }),
  }
}

/** 在 cwd/.daluo/sessions 造一个真会话（created + 两轮消息），返回 basename。 */
async function seed(h: Harness, name = 's-100.jsonl', id = 's-100'): Promise<string> {
  const file = resolveResumeTarget(name, h.cwd)
  const log = await EventLog.restore(file)
  const ts = '2026-09-15T00:00:00.000Z'
  const events = [
    { sessionId: id, seq: 1, ts, type: 'session/created' },
    { sessionId: id, seq: 2, ts, type: 'message/user', content: '第一问' },
    { sessionId: id, seq: 3, ts, type: 'message/assistant', content: [{ type: 'text', text: '第一答' }] },
    { sessionId: id, seq: 4, ts, type: 'message/user', content: '第二问' },
    { sessionId: id, seq: 5, ts, type: 'message/assistant', content: [{ type: 'text', text: '第二答' }] },
  ] as const
  for (const event of events) await log.append(event as never)
  return name
}

/** 造一个**带工具调用**的会话：created(1)/user(2)/assistant+tool-call(3)/tool-result(4)/assistant(5)。
 * 自洽边界 = [1,2,4,5]，seq 3 是「工具正在跑」——用来验「锚点必须在回合边界」。 */
async function seedWithTool(h: Harness, name = 's-tool.jsonl', id = 's-tool'): Promise<string> {
  const file = resolveResumeTarget(name, h.cwd)
  const log = await EventLog.restore(file)
  const ts = '2026-09-15T00:00:00.000Z'
  const events = [
    { sessionId: id, seq: 1, ts, type: 'session/created' },
    { sessionId: id, seq: 2, ts, type: 'message/user', content: '看一下' },
    { sessionId: id, seq: 3, ts, type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: { path: 'a.ts' } }] },
    { sessionId: id, seq: 4, ts, type: 'tool/result', toolCallId: 'c1', output: 'ok' },
    { sessionId: id, seq: 5, ts, type: 'message/assistant', content: [{ type: 'text', text: '看完了' }] },
  ] as const
  for (const event of events) await log.append(event as never)
  return name
}

describe('daluo session：真文件 E2E', () => {
  it('★ rename → restore 重放后 title 在', async () => {
    const h = await harness()
    const name = await seed(h)
    expect(await h.run(['rename', name, '调试 token'])).toBe(0)

    const log = await EventLog.restore(resolveResumeTarget(name, h.cwd))
    expect(log.state.title).toBe('调试 token')
    expect(log.snapshot().at(-1)!.type).toBe('session/renamed')
  })

  it('★ `session rename <file> \'\'` → exit 42，不静默（对齐 workspace spec 自审 1e 的空值纪律）', async () => {
    const h = await harness()
    const name = await seed(h)
    expect(await h.run(['rename', name, ''])).toBe(42)
    expect(h.err.join('\n')).toContain('title')
    // 没有真的改名（重放无 title）
    expect((await EventLog.restore(resolveResumeTarget(name, h.cwd))).state.title).toBeUndefined()
  })

  it('rename 缺参 / 文件不存在 / 纯空白 title → exit 42', async () => {
    const h = await harness()
    expect(await h.run(['rename'])).toBe(42)
    expect(await h.run(['rename', 's-1.jsonl'])).toBe(42)
    expect(await h.run(['rename', 's-1.jsonl', 'x'])).toBe(42) // 文件不存在
    expect(h.err.join('\n')).toContain('不存在')
    const name = await seed(h)
    expect(await h.run(['rename', name, '   '])).toBe(42) // 纯空白同空
  })

  it('★ archive 后 `daluo ls` 不见 / `--archived` 见 / unarchive 后又见', async () => {
    const h = await harness()
    const gone = await seed(h, 's-old.jsonl', 's-old')
    const stay = await seed(h, 's-live.jsonl', 's-live')

    expect(await h.run(['archive', gone])).toBe(0)
    const sessionsDir = join(h.cwd, '.daluo', 'sessions')
    expect((await listSessions(sessionsDir)).map((m) => m.file)).toEqual([stay]) // 缺省排除
    expect((await listSessions(sessionsDir, { includeArchived: true })).map((m) => m.file).sort())
      .toEqual([gone, stay].sort()) // 显式取回视图

    expect(await h.run(['unarchive', gone])).toBe(0)
    expect((await listSessions(sessionsDir)).map((m) => m.file).sort()).toEqual([gone, stay].sort()) // 又见
    // 归档从未动过文件本身（append 一条 archived 事件而已）
    expect((await EventLog.restore(resolveResumeTarget(gone, h.cwd))).snapshot().at(-1)!.type)
      .toBe('session/archived')
  })

  it('★ fork 输出新文件名，且 --resume 可续（resolveResumeTarget 能找到、restore 能重放、append 不拒）', async () => {
    const h = await harness()
    const name = await seed(h)
    expect(await h.run(['fork', name, '--at', '3'])).toBe(0)
    const newName = h.out.join('\n').match(/s-\d+\.jsonl/g)?.at(-1)
    expect(newName).toBeDefined()
    expect(newName).not.toBe(name) // 是新文件

    // --resume 同款寻址可命中新文件
    const resumed = await EventLog.restore(resolveResumeTarget(newName!, h.cwd))
    expect(resumed.state.forkedFrom).toEqual({ file: name, seq: 3, sessionId: 's-100' })
    expect(resumed.state.sessionId).toBe(newName!.replace(/\.jsonl$/, '')) // 身份 = 文件名（同一件事）
    // 续写不被拒（seq 链从出生记录之后接着走）
    await resumed.append({
      sessionId: resumed.snapshot()[0]!.sessionId,
      seq: resumed.snapshot().at(-1)!.seq + 1,
      ts: '2026-09-15T01:00:00.000Z',
      type: 'message/user',
      content: 'fork 之后继续',
    })
  })

  it('★ --at 落在回合中间（工具还没拿到结果）→ exit 42，并给出最近的合法锚点', async () => {
    const h = await harness()
    const name = await seedWithTool(h)
    expect(await h.run(['fork', name, '--at', '3'])).toBe(42)
    expect(h.err.join('\n')).toContain('落在回合中间')
    expect(h.err.join('\n')).toContain('最近的合法锚点：2 / 4') // 可行动，不让用户猜
    h.err.length = 0
    expect(await h.run(['fork', name, '--at', '4'])).toBe(0) // 边界处正常 fork
  })

  it('fork 缺省 = 整个会话；--at 越界（<1 或 >末条）→ exit 42 不静默', async () => {
    const h = await harness()
    const name = await seed(h) // seq 1..5
    expect(await h.run(['fork', name])).toBe(0)
    const whole = await EventLog.restore(resolveResumeTarget(
      h.out.join('\n').match(/s-\d+\.jsonl/g)!.at(-1)!, h.cwd))
    expect(whole.snapshot()).toHaveLength(5) // 1 条出生记录 + 源 [2..5] 复制（源自己那条 created 不抄）
    expect(whole.state.messages).toHaveLength(4)

    expect(await h.run(['fork', name, '--at', '0'])).toBe(42)
    expect(await h.run(['fork', name, '--at', '6'])).toBe(42)
    expect(h.err.join('\n')).toContain('越界')
    expect(await h.run(['fork', name, '--at', 'x'])).toBe(42) // 非整数
  })

  it('fork `--at` 缺值 → exit 42（不静默当布尔）', async () => {
    const h = await harness()
    const name = await seed(h)
    expect(await h.run(['fork', name, '--at'])).toBe(42)
    expect(h.err.join('\n')).toContain('--at')
  })

  it('用法错误：无子命令 / 未知子命令 → exit 42', async () => {
    const h = await harness()
    expect(await h.run([])).toBe(42)
    expect(h.err.join('\n')).toContain('用法')
    expect(await h.run(['bogus'])).toBe(42)
  })

  it('整个流程不碰 LLM 凭证 env（本地状态命令，与 ls/workspace 同组）', async () => {
    const h = await harness()
    const name = await seed(h)
    const before = { ...process.env }
    expect(await h.run(['rename', name, 'n'])).toBe(0)
    expect(await h.run(['archive', name])).toBe(0)
    expect(await h.run(['fork', name])).toBe(0)
    expect(process.env).toEqual(before)
  })
})

describe('daluo session：树与分支摘要（spec/session-tree.md）', () => {
  /** 从 root 分叉两次，返回 [root, 子1, 子2]。 */
  async function forkTwice(h: Harness, name: string): Promise<[string, string, string]> {
    expect(await h.run(['fork', name, '--at', '3'])).toBe(0)
    const child1 = h.out.join('\n').match(/s-\d+\.jsonl/g)!.at(-1)!
    h.out.length = 0
    expect(await h.run(['fork', name, '--at', '5'])).toBe(0)
    const child2 = h.out.join('\n').match(/s-\d+\.jsonl/g)!.at(-1)!
    return [name, child1, child2]
  }

  it('★ `session children` 列直接子会话（源自…@seq）；无子会话时明说', async () => {
    const h = await harness()
    const name = await seed(h)
    const [, child1, child2] = await forkTwice(h, name)

    h.out.length = 0
    expect(await h.run(['children', name])).toBe(0)
    const listed = h.out.join('\n')
    expect(listed).toContain(child1)
    expect(listed).toContain(child2)

    h.out.length = 0
    expect(await h.run(['children', child1])).toBe(0) // 子1 自己还没分叉 ⇒ 无子
    expect(h.out.join('\n')).toContain('无子会话')
  })

  it('★ `session tree` 打印以该会话为根的子树（含缩进的血缘）', async () => {
    const h = await harness()
    const name = await seed(h)
    const [, child1, child2] = await forkTwice(h, name)

    h.out.length = 0
    expect(await h.run(['tree', name])).toBe(0)
    const lines = h.out
    expect(lines[0]).toContain(name) // 根在前
    // 两个子都在，且都带缩进（不是平铺）
    const childLines = lines.filter((l) => l.includes(child1) || l.includes(child2))
    expect(childLines).toHaveLength(2)
    for (const l of childLines) expect(l.startsWith(' ')).toBe(true)
    // 从某一个子往上看得到它自己的子树
    h.out.length = 0
    expect(await h.run(['tree', child1])).toBe(0)
    expect(h.out[0]).toContain(child1)
  })

  it('children/tree 文件不存在 → exit 42', async () => {
    const h = await harness()
    expect(await h.run(['children', 's-1.jsonl'])).toBe(42)
    expect(await h.run(['tree', 's-1.jsonl'])).toBe(42)
    expect(h.err.join('\n')).toContain('不存在')
  })

  it('★ `fork --summarize`：新会话日志里真有那条分支摘要，且 fold 出模型可见的消息', async () => {
    const h = await harness()
    const name = await seed(h) // seq 1..5；--at 3 ⇒ [4..5]（第二问/第二答）是被放弃路径
    expect(await h.run(['fork', name, '--at', '3', '--summarize'])).toBe(0)
    const newName = h.out.join('\n').match(/s-\d+\.jsonl/g)!.at(-1)!
    const forked = await EventLog.restore(resolveResumeTarget(newName, h.cwd))
    const last = forked.snapshot().at(-1)!
    expect(last.type).toBe('session/branch-summary')
    if (last.type !== 'session/branch-summary') throw new Error('unreachable')
    expect(last.summary).toContain('第二问') // 摘要里看得到被放弃的那段
    expect(last.abandoned.fromSeq).toBe(3)
    expect(forked.state.messages.at(-1)!.role).toBe('user')
  })

  it('★ `fork --summarize` 但切割点已是末条 ⇒ 明确提示「无被放弃路径」且 exit 0（不硬安空摘要）', async () => {
    const h = await harness()
    const name = await seed(h) // seq 1..5
    expect(await h.run(['fork', name, '--at', '5', '--summarize'])).toBe(0)
    expect(h.out.join('\n')).toContain('无被放弃路径')
    const newName = h.out.join('\n').match(/s-\d+\.jsonl/g)!.at(-1)!
    const forked = await EventLog.restore(resolveResumeTarget(newName, h.cwd))
    expect(forked.snapshot().some((e) => e.type === 'session/branch-summary')).toBe(false)
  })

  it('不带 --summarize 的 fork 不注入（缺省行为不变）', async () => {
    const h = await harness()
    const name = await seed(h)
    expect(await h.run(['fork', name, '--at', '3'])).toBe(0)
    const newName = h.out.join('\n').match(/s-\d+\.jsonl/g)!.at(-1)!
    const forked = await EventLog.restore(resolveResumeTarget(newName, h.cwd))
    expect(forked.snapshot().some((e) => e.type === 'session/branch-summary')).toBe(false)
  })
})

describe('daluo session summarize：摘要到此（G3-15 最后一格）', () => {
  it('★ 成功：新会话 = [前文摘要] + 之后的原文；输出给续跑与「源未动」', async () => {
    const h = await harness()
    const name = await seedWithTool(h) // 边界 = [1,2,4,5]；seq 5 = 收尾那句
    expect(await h.run(['summarize', name, '--to', '4'])).toBe(0)

    const 输出 = h.out.join('\n')
    expect(输出).toContain('已摘要到此：源 seq 1..4')
    expect(输出).toContain('续跑：daluo chat --resume')
    expect(输出).toContain('源会话未动')
    const 新名 = 输出.match(/s-\d+\.jsonl/g)!.at(-1)!
    const 新 = await EventLog.restore(resolveResumeTarget(新名, h.cwd))
    expect(新.snapshot()[1]!.type).toBe('compaction/summary')
    expect(JSON.stringify(新.state.messages[0]!.content)).toContain('[前文摘要]')
    expect(JSON.stringify(新.state.messages).includes('看完了')).toBe(true) // 之后那句照抄
    expect(JSON.stringify(新.snapshot().filter((e) => e.type !== 'compaction/summary'))).not.toContain('看一下')
  })

  it('★ 用法错：缺 <文件> / 缺 --to / --to 非整数 / 文件不存在 / 锚点在回合中间 ⇒ 42', async () => {
    const h = await harness()
    const name = await seedWithTool(h)
    expect(await h.run(['summarize'])).toBe(42)
    expect(await h.run(['summarize', name])).toBe(42)
    expect(await h.run(['summarize', name, '--to'])).toBe(42)
    expect(await h.run(['summarize', name, '--to', 'abc'])).toBe(42)
    expect(await h.run(['summarize', 'no-such.jsonl', '--to', '2'])).toBe(42)
    expect(await h.run(['summarize', name, '--to', '3'])).toBe(42) // seq 3 = 工具正在跑
    expect(h.err.join('\n')).toContain('锚点')
  })
})

describe('daluo session import：外部会话导入（G3-06）', () => {
  /** 一份最小的 Claude Code 会话（形状照真样本；内容是我们的）。 */
  async function seedClaudeSource(h: Harness): Promise<string> {
    const file = join(h.cwd, 'claude.jsonl')
    await writeFile(file, [
      JSON.stringify({ type: 'mode', sessionId: 'c-sess', mode: 'default' }),
      JSON.stringify({ type: 'user', sessionId: 'c-sess', uuid: 'u1', message: { role: 'user', content: '把 a.txt 改成 v2' } }),
      JSON.stringify({ type: 'assistant', sessionId: 'c-sess', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: '改好了' }] } }),
      JSON.stringify({ type: 'file-history-snapshot', sessionId: 'c-sess', snapshot: {} }),
    ].join('\n') + '\n', 'utf8')
    return file
  }

  it('★ 成功：新会话 + 输出里给「映射 N 条 / 跳过（按类型）/ 续跑」，且目标真能 restore', async () => {
    const h = await harness()
    const src = await seedClaudeSource(h)
    expect(await h.run(['import', src])).toBe(0)

    const 输出 = h.out.join('\n')
    expect(输出).toContain('映射 2 条')
    expect(输出).toContain('本次写入 2 条')
    expect(输出).toContain('跳过 2 条') // ★ 如实记账：不列出来 = 让人以为全都在里面了
    expect(输出).toContain('mode×1')
    expect(输出).toContain('file-history-snapshot×1')
    expect(输出).toContain('续跑：daluo chat --resume')
    const 名 = 输出.match(/s-\d+\.jsonl/g)!.at(-1)!
    const log = await EventLog.restore(resolveResumeTarget(名, h.cwd))
    expect(log.state.importedFrom?.file).toBe('claude.jsonl')
  })

  it('★ resync 幂等：再导入一次同一份源 ⇒ 「本次新增 0 条」', async () => {
    const h = await harness()
    const src = await seedClaudeSource(h)
    await h.run(['import', src])
    const 名 = h.out.join('\n').match(/s-\d+\.jsonl/g)!.at(-1)!
    const 第二次 = await h.run(['import', src, '--into', 名])
    expect(第二次).toBe(0)
    expect(h.out.join('\n')).toContain('本次新增 0 条')
  })

  it('用法错：缺源 / 文件不存在 / --from 非法 / --from 缺值 / --into 目标不存在 ⇒ 42', async () => {
    const h = await harness()
    const src = await seedClaudeSource(h)
    expect(await h.run(['import'])).toBe(42)
    expect(await h.run(['import', 'no-such.jsonl'])).toBe(42)
    expect(await h.run(['import', src, '--from', 'gemini'])).toBe(42)
    expect(await h.run(['import', src, '--from'])).toBe(42) // ★ 缺值不静默退化成「自动识别」
    expect(await h.run(['import', src, '--into', 'no-such.jsonl'])).toBe(42)
    expect(h.err.join('\n')).toContain('不存在')
  })

  it('★ 目标不是导入来的会话 ⇒ 42（不往别人的会话里塞历史）', async () => {
    const h = await harness()
    const src = await seedClaudeSource(h)
    const native = await seed(h) // 手写的普通会话
    expect(await h.run(['import', src, '--into', native])).toBe(42)
    expect(h.err.join('\n')).toContain('不是导入来的')
  })
})

describe('daluo session revert：消息级回退（G3-14；文件 + 对话一起）', () => {
  it('★ 成功路径：文件回到快照内容 + 对话分叉成前缀 + 输出里给出续跑与「源未动」两条路', async () => {
    const h = await harness()
    const name = await seedWithTool(h)
    await writeFile(join(h.cwd, 'a.txt'), 'v2-改坏了', 'utf8')
    // 影子快照：label 记「对应会话 seq 3」（承载那条 tool-call 的 assistant 消息），内容是改坏之前的 v1
    await writeFile(join(h.cwd, 'a.txt'), 'v1', 'utf8')
    const cp = await createCheckpoint({ cwd: h.cwd, label: 'before: a.txt', seq: 3 })
    await writeFile(join(h.cwd, 'a.txt'), 'v2-改坏了', 'utf8')
    expect(cp.ok).toBe(true)

    expect(await h.run(['revert', name, '--to', '2'])).toBe(0) // 回到那条 user 消息之前

    expect(await readFile(join(h.cwd, 'a.txt'), 'utf8')).toBe('v1') // 文件回到那一刻
    const 输出 = h.out.join('\n')
    expect(输出).toContain('文件已回到 seq 2')
    expect(输出).toContain('续跑：daluo chat --resume')
    expect(输出).toContain('源会话未动') // 「不需要 unrevert」在用户面说清
    // ★ G3-16 的「重新提议」：被撤销的那一步原本要跑的调用（名字 + **原参数**）要摆到用户面前
    expect(输出).toContain('原本要跑')
    expect(输出).toContain('c1 read_file')
    expect(输出).toContain('{"path":"a.ts"}') // 参数**原样**（数据往返，不是一句空话）
    const 新名 = 输出.match(/s-\d+\.jsonl/g)!.at(-1)!
    const 新 = await EventLog.restore(resolveResumeTarget(新名, h.cwd))
    expect(新.snapshot().at(-1)!.seq).toBe(2) // 前缀只到 seq 2
    expect(新.state.forkedFrom).toEqual({ file: name, seq: 2, sessionId: 's-tool' })
  })

  it('★ 用法错：缺 <文件> / 缺 --to / --to 非整数 / 文件不存在 ⇒ exit 42，且**不造新会话文件**', async () => {
    const h = await harness()
    const name = await seed(h)
    expect(await h.run(['revert'])).toBe(42)
    expect(await h.run(['revert', name])).toBe(42) // 缺 --to
    expect(await h.run(['revert', name, '--to'])).toBe(42) // --to 缺值
    expect(await h.run(['revert', name, '--to', 'abc'])).toBe(42)
    expect(await h.run(['revert', 'no-such.jsonl', '--to', '2'])).toBe(42)
    expect(h.err.join('\n')).toContain('不存在')
    expect(h.out.join('\n')).not.toContain('续跑') // 一次都没走到成功分支
  })

  it('★ G3-44 事先可查：`--plan` 列锚点 + 说清文件侧走哪条路，且**只读**（不造新会话、文件不动）', async () => {
    const h = await harness()
    const name = await seedWithTool(h)
    await writeFile(join(h.cwd, 'a.txt'), 'v1', 'utf8')
    const cp = await createCheckpoint({ cwd: h.cwd, label: 'before: a.txt', seq: 3 })
    await writeFile(join(h.cwd, 'a.txt'), 'v2-改坏了', 'utf8')
    expect(cp.ok).toBe(true)
    const 之前 = (await readdir(join(h.cwd, '.daluo', 'sessions'))).sort()

    expect(await h.run(['revert', name, '--plan'])).toBe(0)
    const 列 = h.out.join('\n')
    expect(列).toContain('回退锚点')
    expect(列).toContain('restore-to-checkpoint') // 有后继快照 ⇒ 会说文件会回到快照那一刻
    expect(列).toContain('只读计划')
    // `--plan --to <seq>`：单条计划
    h.out.length = 0
    expect(await h.run(['revert', name, '--to', '2', '--plan'])).toBe(0)
    expect(h.out.join('\n')).toContain('seq 2：boundary')

    // **只读**：会话目录里没多出新会话，工作区文件也一个字节没动
    expect((await readdir(join(h.cwd, '.daluo', 'sessions'))).sort()).toEqual(之前)
    expect(await readFile(join(h.cwd, 'a.txt'), 'utf8')).toBe('v2-改坏了')
  })

  it('★ G3-42 归档压缩：未归档 ⇒ 42 并指路；归档后压缩 ⇒ 省盘且 `ls --archived` 仍看得到；解压回明文', async () => {
    const h = await harness()
    const name = await seed(h)
    // ① 未归档不许压（压缩只作用于**不再追加**的日志）
    expect(await h.run(['compress', name])).toBe(42)
    expect(h.err.join('\n')).toContain('还没归档')
    // ② 归档 → 压缩
    expect(await h.run(['archive', name])).toBe(0)
    h.out.length = 0
    expect(await h.run(['compress', name])).toBe(0)
    const 压缩输出 = h.out.join('\n')
    expect(压缩输出).toContain('.jsonl.zstd')
    expect(压缩输出).toContain('省 ')
    // 明文原件没了、压缩件在；**枚举侧照样看得到它**（`ls --archived`）
    expect(await readdir(join(h.cwd, '.daluo', 'sessions'))).toEqual([`${name}.zstd`])
    h.out.length = 0
    await printSessions(listSessions(join(h.cwd, '.daluo', 'sessions'), { includeArchived: true }))
    // ③ 解压回明文（续跑的前提）
    h.out.length = 0
    expect(await h.run(['decompress', `${name}.zstd`])).toBe(0)
    expect(h.out.join('\n')).toContain('已解压')
    expect(await readdir(join(h.cwd, '.daluo', 'sessions'))).toEqual([name])
  })

  it('★ `--plan` 也守用法：`--to` 非整数 ⇒ 42（只读不等于不校验）', async () => {
    const h = await harness()
    const name = await seed(h)
    expect(await h.run(['revert', name, '--to', 'abc', '--plan'])).toBe(42)
  })

  it('★ 锚点落在回合中间 / 越界 ⇒ exit 42，文件未动、无新会话（先校验后副作用）', async () => {
    const h = await harness()
    const name = await seedWithTool(h)
    await writeFile(join(h.cwd, 'a.txt'), 'v1', 'utf8')
    await createCheckpoint({ cwd: h.cwd, label: 'before: a.txt', seq: 3 })
    await writeFile(join(h.cwd, 'a.txt'), 'v2', 'utf8')

    expect(await h.run(['revert', name, '--to', '3'])).toBe(42) // seq 3 = 工具正在跑（不是边界）
    expect(h.err.join('\n')).toContain('锚点')
    expect(await h.run(['revert', name, '--to', '99'])).toBe(42)
    expect(await readFile(join(h.cwd, 'a.txt'), 'utf8')).toBe('v2') // ★ 文件没被动过
    expect((await listSessions(join(h.cwd, '.daluo', 'sessions'))).length).toBe(1) // ★ 没多出会话
  })
})

describe('daluo session：格式化（纯逻辑）', () => {
  it('usage 文本列出全部子命令', () => {
    const usage = sessionUsage()
    for (const sub of ['rename', 'fork', 'archive', 'unarchive', 'children', 'tree', 'revert', 'summarize', 'import']) expect(usage).toContain(sub)
  })
})
