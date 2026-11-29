import { mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { foldSession } from '../../src/session/fold.ts'
import { ensureSession, forkSession, renameSession, setArchived, setSessionModel } from '../../src/session/lifecycle.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 会话生命周期 core 助手（spec: spec/session-lifecycle.md）——rename / archive / fork 的单一校验来源。
 * fork 四判据（决策 2 的精确口径）①前缀等价 ②messages 等价 ③出生记录 ④后续 append 不拒。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-lifecycle-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一个 5 事件的源会话（created + 两轮 user/assistant），返回日志与最后 seq。 */
async function seedSource(dir: string, name = 's-src.jsonl', id = 's-src'): Promise<EventLog> {
  const log = await EventLog.restore(join(dir, name))
  const ts = '2026-09-15T00:00:00.000Z'
  const events: SessionEvent[] = [
    { sessionId: id, seq: 1, ts, type: 'session/created' },
    { sessionId: id, seq: 2, ts, type: 'message/user', content: '第一问' },
    { sessionId: id, seq: 3, ts, type: 'message/assistant', content: [{ type: 'text', text: '第一答' }] },
    { sessionId: id, seq: 4, ts, type: 'message/user', content: '第二问' },
    { sessionId: id, seq: 5, ts, type: 'message/assistant', content: [{ type: 'text', text: '第二答' }] },
  ]
  for (const event of events) await log.append(event)
  return log
}

/** 造一个带工具调用的源会话：created(1) / user(2) / assistant+tool-call(3) / tool-result(4) / assistant(5)。
 * 自洽边界 = [1, 2, 4, 5]——seq 3 是「工具正在跑」，不是回合边界。 */
async function seedWithTool(dir: string, name = 's-tool.jsonl', id = 's-tool'): Promise<EventLog> {
  const log = await EventLog.restore(join(dir, name))
  const ts = '2026-09-15T00:00:00.000Z'
  const events: SessionEvent[] = [
    { sessionId: id, seq: 1, ts, type: 'session/created' },
    { sessionId: id, seq: 2, ts, type: 'message/user', content: '看一下文件' },
    { sessionId: id, seq: 3, ts, type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: { path: 'a.ts' } }] },
    { sessionId: id, seq: 4, ts, type: 'tool/result', toolCallId: 'c1', output: 'ok' },
    { sessionId: id, seq: 5, ts, type: 'message/assistant', content: [{ type: 'text', text: '看完了' }] },
  ]
  for (const event of events) await log.append(event)
  return log
}


describe('forkSession：锚点必须在**回合边界**上（上游 "completed-turn prefix"，自审补）', () => {
  it('★ --at 落在回合中间（工具调用还没结果）→ 拒，并列出最近的合法锚点', async () => {
    const dir = await tempDir()
    const source = await seedWithTool(dir)
    await expect(forkSession({
      sourceFile: source.file,
      atSeq: 3, // ← assistant 里发起 c1、结果在 seq 4：这是「工具正在跑」
      newFile: join(dir, 's-fork.jsonl'),
    })).rejects.toThrow(/落在回合中间/)
    // 可行动：错误里给出两侧最近的合法锚点（不是让调用方自己猜）
    await expect(forkSession({
      sourceFile: source.file, atSeq: 3, newFile: join(dir, 's-fork.jsonl'),
    })).rejects.toThrow(/最近的合法锚点：2 \/ 4/)
    // 拒的时候**没有留下半个文件**
    await expect(readdir(dir)).resolves.not.toContain('s-fork.jsonl')
  })

  it('★ 同一源：锚点落在边界上（工具结果之后）→ 通过，且前缀里没有悬空调用', async () => {
    const dir = await tempDir()
    const source = await seedWithTool(dir)
    const forked = await forkSession({ sourceFile: source.file, atSeq: 4, newFile: join(dir, 's-fork.jsonl') })
    const calls = forked.state.toolCalls
    expect([...calls.values()].every((c) => c.output !== undefined)).toBe(true) // 无悬空
    expect(forked.state.messages).toEqual(foldSession(source.snapshot().filter((e) => e.seq <= 4)).messages)
  })

  it('★ 省略 --at（fork 整个会话）不被边界规则拦——忠实复制源自己的状态', async () => {
    const dir = await tempDir()
    const source = await seedWithTool(dir)
    // 造一个**源自己停在半工具调用上**的日志（只留 created/user/带 tool-call 的 assistant 三条）
    const cutFile = join(dir, 's-cut.jsonl')
    const cut = await EventLog.restore(cutFile)
    for (const event of source.snapshot().slice(0, 3)) await cut.append(event)
    expect(cut.snapshot().at(-1)!.type).toBe('message/assistant') // 末条悬着 c1（没有结果）
    expect(cut.snapshot()).toHaveLength(3)

    const forked = await forkSession({ sourceFile: cutFile, newFile: join(dir, 'f.jsonl') })
    expect(forked.snapshot()).toHaveLength(3) // 1 条出生记录 + 源 [2..3] 复制：不因源末条悬空而拒
  })
})
describe('renameSession', () => {
  it('append session/renamed；restore 重放后 title 在', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    const log = await seedSource(dir, 's.jsonl', 's1')
    await renameSession(log, '调试 token 用量')

    const again = await EventLog.restore(file)
    expect(again.state.title).toBe('调试 token 用量')
    expect(again.snapshot().at(-1)!.type).toBe('session/renamed')
  })

  it('空 title / 纯空白 → throw（不静默）', async () => {
    const dir = await tempDir()
    const log = await seedSource(dir)
    await expect(renameSession(log, '')).rejects.toThrow(/title/)
    await expect(renameSession(log, '   ')).rejects.toThrow(/title/)
  })

  it('空会话（无 sessionId）→ throw', async () => {
    const dir = await tempDir()
    const log = await EventLog.create(join(dir, 'empty.jsonl'))
    await expect(renameSession(log, '名')).rejects.toThrow(/sessionId/)
  })
})

describe('setSessionModel（spec/session-model.md 决策 1；TUI `/model` 的写入点）', () => {
  it('★ append session/model-changed；restore 重放后 `state.model` 是那个模型', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    const log = await seedSource(dir, 's.jsonl', 's1')
    await setSessionModel(log, 'strong-1')

    const again = await EventLog.restore(file)
    expect(again.state.model).toBe('strong-1')
    expect(again.snapshot().at(-1)!.type).toBe('session/model-changed')
    // **不是消息**：改的是会话设置，不该在对话里多出一条（fold 的元数据约定）
    expect(again.state.messages).toHaveLength(log.state.messages.length)
  })

  it('再切一次取最新值（一条条追加，不是覆盖写）', async () => {
    const dir = await tempDir()
    const log = await seedSource(dir, 's.jsonl', 's1')
    await setSessionModel(log, 'cheap-1')
    await setSessionModel(log, 'strong-1')
    expect(log.state.model).toBe('strong-1')
    expect(log.snapshot().filter((e) => e.type === 'session/model-changed')).toHaveLength(2)
  })

  it('★ 带上 provider：重放后 `state.provider` 是它（跨提供方切换，spec/session-model.md「演进：换模型可以跨提供方」）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    const log = await seedSource(dir, 's.jsonl', 's1')
    await setSessionModel(log, 'strong-9', 'pv-2')

    const again = await EventLog.restore(file)
    expect(again.state.provider).toBe('pv-2')
    expect(again.state.model).toBe('strong-9')
    const 事件 = again.snapshot().at(-1)!
    expect(事件.type).toBe('session/model-changed')
    expect(事件).toMatchObject({ model: 'strong-9', provider: 'pv-2' })
  })

  it('★ 不带 provider ⇒ 事件里**没有这个键**（缺省 = 沿用当前提供方，不是写个空串）', async () => {
    const dir = await tempDir()
    const log = await seedSource(dir, 's.jsonl', 's1')
    await setSessionModel(log, 'same-family')
    expect(Object.hasOwn(log.snapshot().at(-1)!, 'provider'), '缺省才让老日志与新日志同一个形状').toBe(false)
  })

  it('★ 空串 provider → throw（给了就得是有效 id；不想换家就别传这个参数）', async () => {
    const dir = await tempDir()
    const log = await seedSource(dir, 's.jsonl', 's1')
    await expect(setSessionModel(log, 'm', '')).rejects.toThrow(/provider/)
    await expect(setSessionModel(log, 'm', '   ')).rejects.toThrow(/provider/)
    expect(log.snapshot().filter((e) => e.type === 'session/model-changed')).toHaveLength(0)
  })

  it('空模型名 / 纯空白 → throw（写下去会让派生的模型成空串，那是脏数据）', async () => {
    const dir = await tempDir()
    const log = await seedSource(dir)
    await expect(setSessionModel(log, '')).rejects.toThrow(/model/)
    await expect(setSessionModel(log, '   ')).rejects.toThrow(/model/)
  })
})

describe('ensureSession（空日志先落 created——`/model` 在没说过话时也写得下事件）', () => {
  it('★ 空日志：落一条 seq 1 的 session/created，返回传进来的 sessionId', async () => {
    const dir = await tempDir()
    const file = join(dir, 'empty.jsonl')
    const log = await EventLog.create(file)
    expect(await ensureSession(log, 'T-1')).toBe('T-1')

    const again = await EventLog.restore(file)
    expect(again.state.sessionId).toBe('T-1')
    expect(again.snapshot()).toHaveLength(1)
    expect(again.snapshot()[0]).toMatchObject({ seq: 1, type: 'session/created', sessionId: 'T-1' })
  })

  it('★ 已有会话：一个事件都不写，且返回**历史的** sessionId（不许被入参改掉——那是串 session）', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    const log = await seedSource(dir, 's.jsonl', 's-src')
    const 事件数 = log.snapshot().length
    expect(await ensureSession(log, 'T-别覆盖我')).toBe('s-src')
    expect(log.snapshot()).toHaveLength(事件数)
  })

  it('幂等：连调两次只落一条 created（`/model` 与 runner 各调一次也不会重复）', async () => {
    const dir = await tempDir()
    const log = await EventLog.create(join(dir, 'empty.jsonl'))
    await ensureSession(log, 'T-1')
    await ensureSession(log, 'T-1')
    expect(log.snapshot().filter((e) => e.type === 'session/created')).toHaveLength(1)
    // 落完 created 就能写 model-changed（这是本助手存在的**全部理由**）
    await setSessionModel(log, 'strong-1')
    expect(log.state.model).toBe('strong-1')
  })
})

describe('setArchived', () => {
  it('归档 / 取回归档各 append 一条；投影取最新值，restore 重放一致', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    const log = await seedSource(dir, 's.jsonl', 's1')
    await setArchived(log, true)
    expect((await EventLog.restore(file)).state.archived).toBe(true)

    await setArchived(log, false) // unarchive = 同一状态位翻转（再 append 一条 false）
    const again = await EventLog.restore(file)
    expect(again.state.archived).toBe(false)
    expect(again.snapshot().filter((e) => e.type === 'session/archived')).toHaveLength(2)
  })
})

describe('forkSession（spec 决策 2 四判据）', () => {
  it('★ ① 前缀逐字段等价（除 sessionId）+ ② messages 等价 + ③ 出生记录在位', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const atSeq = 3
    const forked = await forkSession({
      sourceFile: source.file,
      atSeq,
      newFile: join(dir, 's-fork.jsonl'),
      now: () => '2026-09-15T01:00:00.000Z',
    })

    // ① snapshot()[0..seq-1] 与源同区间除 sessionId 外逐字段一致
    const forkEvents = forked.snapshot()
    expect(forkEvents).toHaveLength(atSeq) // 1 条出生记录 + 源 [2..atSeq] 复制（跳过源自己的出生事件）
    // ① 首事件是**我们自己的**出生记录（不是把源 session/created 改个 id 抄过来），
    //    其余逐条与源**序号对齐**（跳过源 seq 1 后重编号恰好落在同一编号上），只差 sessionId。
    const birth = forkEvents[0]!
    expect(birth.type).toBe('session/created')
    const newId = birth.sessionId
    expect(newId).not.toBe('s-src') // sessionId 是身份不是内容——必须重写
    for (let i = 1; i < atSeq; i++) {
      expect({ ...source.snapshot()[i]!, sessionId: newId }).toEqual(forkEvents[i])
    }
    expect(forkEvents[atSeq - 1]!.seq).toBe(atSeq) // 复制到切割点为止

    // ② 两边 fold 态 messages 在该前缀上等价（用户视角重放等价）
    const expectedMessages = foldSession(source.snapshot().filter((e) => e.seq <= atSeq)).messages
    expect(forked.state.messages).toEqual(expectedMessages)

    // ③ 出生记录**随首事件**在位（首事件即自描述：复制中途失败也说得出来源）
    expect(forked.state.forkedFrom).toEqual({ file: 's-src.jsonl', seq: atSeq, sessionId: 's-src' })
    //    身份取自新文件名（与主路径同一约定）——不再另铸一份
    expect(newId).toBe('s-fork')
  })

  it('★ 未知字段保真：源日志里本版契约**不认识**的字段，fork 后仍在（前向兼容不许在一轮 fork 里静默丢）', async () => {
    const dir = await tempDir()
    const sourceFile = join(dir, 's-future.jsonl')
    // 手写一份「比本版契约新」的日志：已声明字段 + 一个本版 schema 不认识的字段。
    // 为什么这条要紧：本仓的「零迁移」策略**依赖新增可选字段**（`spec/session-event.md`）——
    // 而 fork 是「parse 后重新序列化」，zod 缺省把未知键**剥掉** ⇒ 字段在重写那一刻静默消失。
    // 同款纪律在设置文件那侧已有判据（`test/settings/settings.test.ts` 的「读到的未知键在写回后仍在」）。
    const 行 = [
      JSON.stringify({ $daluoFormat: 1 }),
      JSON.stringify({ sessionId: 's-src', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created' }),
      JSON.stringify({
        sessionId: 's-src', seq: 2, ts: '2026-09-15T00:00:01.000Z', type: 'message/user',
        content: '第一问', futureField: 'KEEP',
      }),
      JSON.stringify({ sessionId: 's-src', seq: 3, ts: '2026-09-15T00:00:02.000Z', type: 'message/assistant', content: [{ type: 'text', text: '第一答' }] }),
    ]
    await writeFile(sourceFile, `${行.join('\n')}\n`)

    const forked = await forkSession({
      sourceFile,
      newFile: join(dir, 's-fork.jsonl'),
      now: () => '2026-09-15T01:00:00.000Z',
    })

    // ① 落盘字节里仍在（用户拿文件看得到的那一层）
    const raw = await readFile(join(dir, 's-fork.jsonl'), 'utf8')
    expect(raw, 'fork 是「复制前缀」：契约不认识的字段也得原样带过去').toContain('"futureField":"KEEP"')
    // ② 而**本版契约不认识它** ⇒ 派生面（parse 后的 typed 事件）不解释它 —— **字节保真 ≠ 本版理解**。
    //    这正是「零迁移」该有的口径：字段留给**读得懂它的那一版**，本版只负责别扔。
    expect((forked.snapshot()[1] as Record<string, unknown>)['futureField']).toBeUndefined()
  })

  it('★ ④ fork 之后向新会话 append 正常（不因 sessionId 被拒）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const forked = await forkSession({ sourceFile: source.file, newFile: join(dir, 's-fork.jsonl') })
    const lastSeq = forked.snapshot().at(-1)!.seq
    await forked.append({
      sessionId: forked.snapshot()[0]!.sessionId,
      seq: lastSeq + 1,
      ts: '2026-09-15T02:00:00.000Z',
      type: 'message/user',
      content: 'fork 之后继续问',
    })
    const again = await EventLog.restore(join(dir, 's-fork.jsonl'))
    expect(again.state.messages.at(-1)).toEqual({ role: 'user', content: 'fork 之后继续问', seq: lastSeq + 1 })
  })

  it('缺省 atSeq = 源末条（fork 整个会话）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir) // 5 条
    const forked = await forkSession({ sourceFile: source.file, newFile: join(dir, 's-fork.jsonl') })
    expect(forked.snapshot()).toHaveLength(5) // 1 条出生记录 + 源 [2..5]（源自己那条 created 不抄）
    expect(forked.state.messages).toHaveLength(4)
  })

  it('★ --at 越界（<1 或 >末条）→ fail loud', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir) // seq 1..5
    for (const atSeq of [0, -1, 6]) {
      await expect(forkSession({
        sourceFile: source.file, atSeq, newFile: join(dir, `fork-${atSeq}.jsonl`),
      })).rejects.toThrow(/越界/)
    }
  })

  it('atSeq 非整数 → fail loud', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    await expect(forkSession({
      sourceFile: source.file, atSeq: 2.5, newFile: join(dir, 'f.jsonl'),
    })).rejects.toThrow(/越界/)
  })

  it('源不存在 / 源是空会话 → fail loud', async () => {
    const dir = await tempDir()
    await expect(forkSession({ sourceFile: join(dir, 'nope.jsonl'), newFile: join(dir, 'f.jsonl') }))
      .rejects.toThrow(/空会话/)
    await writeFile(join(dir, 'empty.jsonl'), '', 'utf8')
    await expect(forkSession({ sourceFile: join(dir, 'empty.jsonl'), newFile: join(dir, 'f.jsonl') }))
      .rejects.toThrow(/空会话/)
  })

  it('目标文件已存在 → fail loud（fork 不覆盖既有会话）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    const taken = join(dir, 'taken.jsonl')
    await (await EventLog.restore(taken)).append({
      sessionId: 's-other', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created',
    })
    await expect(forkSession({ sourceFile: source.file, newFile: taken })).rejects.toThrow(/已存在/)
  })

  it('★ 前缀落盘单次写入 + 单次 fsync（逐条 append 是每事件一次 fsync，会被性能判据拒）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir)
    // 从实例偷 FileHandle 原型（node 不直接导出该类），spy 挂原型可数所有句柄调用
    const probe = await open(join(dir, 'probe'), 'a+')
    const proto = Object.getPrototypeOf(probe) as {
      sync: () => Promise<void>
      write: (data: string | Uint8Array) => Promise<unknown>
    }
    await probe.close()
    const syncSpy = vi.spyOn(proto, 'sync')
    const writeSpy = vi.spyOn(proto, 'write')
    let syncCalls = 0
    let writeCalls = 0
    try {
      const forked = await forkSession({ sourceFile: source.file, newFile: join(dir, 's-fork.jsonl') })
      expect(forked.snapshot().length).toBeGreaterThan(1)
      syncCalls = syncSpy.mock.calls.length
      writeCalls = writeSpy.mock.calls.length
    } finally {
      syncSpy.mockRestore()
      writeSpy.mockRestore()
    }
    expect(syncCalls).toBe(1) // 整个 fork（版本头 + 前缀 + 出生记录）一次 fsync
    expect(writeCalls).toBe(1) // 一次 write 调用
  })
})
