import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { foldSession } from '../../src/session/fold.ts'
import { forkSession, renameSession, setArchived } from '../../src/session/lifecycle.ts'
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
    expect(forkEvents).toHaveLength(atSeq + 1) // 3 条前缀 + 1 条出生记录
    const newId = forkEvents[0]!.sessionId
    expect(newId).not.toBe('s-src') // sessionId 是身份不是内容——必须重写
    for (let i = 0; i < atSeq; i++) {
      expect({ ...source.snapshot()[i]!, sessionId: newId }).toEqual(forkEvents[i])
    }

    // ② 两边 fold 态 messages 在该前缀上等价（用户视角重放等价）
    const expectedMessages = foldSession(source.snapshot().filter((e) => e.seq <= atSeq)).messages
    expect(forked.state.messages).toEqual(expectedMessages)

    // ③ session/forked 在位且带源文件名 / 源 seq / 源 sessionId
    const birth = forkEvents.at(-1)!
    expect(birth.type).toBe('session/forked')
    if (birth.type === 'session/forked') {
      expect(birth.origin).toEqual({ file: 's-src.jsonl', seq: atSeq, sessionId: 's-src' })
      expect(birth.seq).toBe(atSeq + 1) // 新会话自己的 seq 链
      expect(birth.sessionId).toBe(newId)
    }
    expect(forked.state.forkOrigin).toEqual({ file: 's-src.jsonl', seq: atSeq, sessionId: 's-src' })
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
    expect(again.state.messages.at(-1)).toEqual({ role: 'user', content: 'fork 之后继续问' })
  })

  it('缺省 atSeq = 源末条（fork 整个会话）', async () => {
    const dir = await tempDir()
    const source = await seedSource(dir) // 5 条
    const forked = await forkSession({ sourceFile: source.file, newFile: join(dir, 's-fork.jsonl') })
    expect(forked.snapshot()).toHaveLength(5 + 1) // 全前缀 + 出生记录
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
