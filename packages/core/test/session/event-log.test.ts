import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { foldSession } from '../../src/session/fold.ts'
import { emptySession } from '../../src/session/fold.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/** 会话事件日志 EventLog v1 — append→load→fold 闭环（spec: spec/event-log.md）。 */

const dirs: string[] = []
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-elog-'))
  dirs.push(dir)
  return join(dir, 's1.jsonl')
}

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const createdEvent: SessionEvent = {
  sessionId: 's1',
  seq: 1,
  ts: '2026-09-07T00:00:00.000Z',
  type: 'session/created',
}

describe('EventLog.create 空态', () => {
  it('create 后 state 是 emptySession、snapshot 空', async () => {
    const log = await EventLog.create(await tempFile())
    expect(log.state).toEqual(emptySession())
    expect(log.snapshot()).toEqual([])
  })
})

describe('EventLog.append', () => {
  const assistantEvent: SessionEvent = {
    sessionId: 's1',
    seq: 2,
    ts: '2026-09-07T00:00:01.000Z',
    type: 'message/assistant',
    content: [{ type: 'text', text: 'hello' }],
  }

  it('append seq 1 → state 反映、snapshot 1 条、落盘文件有事件', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)

    expect(log.state.sessionId).toBe('s1')
    expect(log.snapshot()).toEqual([createdEvent])

    const text = await readFile(file, 'utf8')
    expect(text).toContain('session/created')
    // 新文件带头：版本头 + 事件
    expect(text.startsWith('{"$daluoFormat":1}\n')).toBe(true)
  })

  it('连续 append 1,2 → state 反映全部', async () => {
    const log = await EventLog.create(await tempFile())
    await log.append(createdEvent)
    await log.append(assistantEvent)

    expect(log.state.messages).toHaveLength(1) // assistant 消息
    expect(log.snapshot()).toHaveLength(2)
  })

  it('append seq 跳号（1→3）throw', async () => {
    const log = await EventLog.create(await tempFile())
    await log.append(createdEvent)
    await expect(
      log.append({ ...assistantEvent, seq: 3 }),
    ).rejects.toThrow(/seq 不单调/)
  })

  it('append seq 重复 throw', async () => {
    const log = await EventLog.create(await tempFile())
    await log.append(createdEvent)
    await expect(log.append({ ...createdEvent })).rejects.toThrow(/seq 不单调/)
  })

  it('append seq 0 throw（schema 先拒非法 seq）', async () => {
    const log = await EventLog.create(await tempFile())
    await expect(log.append({ ...createdEvent, seq: 0 })).rejects.toThrow(/schema 校验失败/)
  })

  it('append 脏 type（不在 union）→ schema 拒，未落盘（无磁盘/内存分叉）', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)

    const dirty = {
      sessionId: 's1',
      seq: 2,
      ts: '2026-09-07T00:00:00.000Z',
      type: 'mystery/unknown',
    } as unknown as SessionEvent
    await expect(log.append(dirty)).rejects.toThrow(/schema 校验失败/)

    // 拒收后无半态：snapshot 只有 created、文件只有 created
    expect(log.snapshot()).toHaveLength(1)
    const restored = await EventLog.restore(file)
    expect(restored.snapshot()).toHaveLength(1)
  })

  it('不同 sessionId 事件 append 到同 log throw', async () => {
    const log = await EventLog.create(await tempFile())
    await log.append(createdEvent)
    await expect(
      log.append({ ...assistantEvent, sessionId: 'other' }),
    ).rejects.toThrow(/sessionId 不一致/)
  })

  it('孤儿 tool/result（无前置 tool-call）append 拒收：throw 且文件/snapshot/state 不变', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)
    const before = log.state

    const orphan: SessionEvent = {
      sessionId: 's1',
      seq: 2,
      ts: '2026-09-07T00:00:01.000Z',
      type: 'tool/result',
      toolCallId: 'never_called',
      output: { ok: true },
    }
    await expect(log.append(orphan)).rejects.toThrow(/孤儿 result/)

    // 拒收后无半态：文件只含 created，snapshot/state 与拒收前一致 → 等价恒成立
    expect(log.snapshot()).toEqual([createdEvent])
    expect(log.state).toEqual(before)
    const restored = await EventLog.restore(file)
    expect(restored.snapshot()).toEqual([createdEvent])
  })
})

describe('EventLog.restore 与等价', () => {
  it('restore 从已 append 的文件回到同态（与内存态 toEqual）', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)
    await log.append({
      sessionId: 's1',
      seq: 2,
      ts: '2026-09-07T00:00:01.000Z',
      type: 'message/assistant',
      content: [{ type: 'text', text: 'hello' }],
    })

    const restored = await EventLog.restore(file)
    expect(restored.state).toEqual(log.state)
    expect(restored.snapshot()).toEqual(log.snapshot())
  })

  it('restore 空/不存在文件 → 空会话', async () => {
    const file = await tempFile()
    const restored = await EventLog.restore(file)
    expect(restored.state).toEqual(emptySession())
    expect(restored.snapshot()).toEqual([])
  })

  it('等价：append 一串后 state 与 foldSession(snapshot) 深比较相等', async () => {
    const log = await EventLog.create(await tempFile())
    const events = [
      createdEvent,
      {
        sessionId: 's1',
        seq: 2,
        ts: '2026-09-07T00:00:01.000Z',
        type: 'message/assistant',
        content: [{ type: 'text', text: 'hello' }],
      } as SessionEvent,
    ]
    for (const event of events) await log.append(event)

    expect(log.state).toEqual(foldSession(log.snapshot()))
  })
})

describe('文件被外部删除 → 拒写（防内存/磁盘静默分叉）', () => {
  it('append 若干条 → 外部删除文件 → 再 append 必须 fail loud', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)
    await log.append({
      sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:01.000Z',
      type: 'message/user', content: '第一条',
    })

    // 模拟外部删除（真实事故：rm -rf PEERS_DIR 删掉成员正在写的会话）
    await rm(file, { force: true })

    // 修前：静默从零重建 → 内存 3 条 vs 磁盘 1 条，前两条永久丢失
    await expect(
      log.append({
        sessionId: 's1', seq: 3, ts: '2026-09-07T00:00:02.000Z',
        type: 'message/user', content: '删除后写的',
      }),
    ).rejects.toThrow(/已被外部改动/i)
  })

  it('**无外部改动时正常续写**（不误伤）', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)
    for (let seq = 2; seq <= 5; seq++) {
      await log.append({
        sessionId: 's1', seq, ts: `2026-09-07T00:00:0${seq}.000Z`,
        type: 'message/user', content: `m${seq}`,
      })
    }
    expect(log.snapshot()).toHaveLength(5)
    // 跨 restore 续写同样不受影响（restore 会重新读取当前身份）
    const restored = await EventLog.restore(file)
    await restored.append({
      sessionId: 's1', seq: 6, ts: '2026-09-07T00:00:06.000Z',
      type: 'message/user', content: 'm6',
    })
    expect(restored.snapshot()).toHaveLength(6)
  })
})

/**
 * `onAppend` 钩子（`G9-02` 结构化输出的实时事件流接缝，spec/cli-structured-output.md §3）。
 *
 * 它服务的唯一不变式是「**流 ≡ 日志**」⇒ 判据必须钉住三件事：①新写入**逐条**触发（不丢）
 * ②`restore` 的**重放历史不触发**（否则流会被历史灌水，与日志对不上）③**拒收的那条不触发**
 * （只在成功落盘之后回调 —— 否则流里会出现日志里没有的事件）。
 */
describe('EventLog.onAppend：只对**本次进程新写入**的事件触发', () => {
  const userEvent: SessionEvent = {
    sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:01.000Z',
    type: 'message/user', content: '问',
  }
  const assistantEvent: SessionEvent = {
    sessionId: 's1', seq: 3, ts: '2026-09-07T00:00:02.000Z',
    type: 'message/assistant', content: [{ type: 'text', text: '答' }],
  }

  it('★ 逐条触发且顺序一致（不丢、不重排）', async () => {
    const seen: SessionEvent[] = []
    const log = await EventLog.create(await tempFile(), { onAppend: (e) => seen.push(e) })
    await log.append(createdEvent)
    await log.append(userEvent)
    expect(seen.map((e) => e.seq)).toEqual([1, 2])
    expect(seen[1]).toEqual(userEvent)
  })

  it('★ restore 重放历史**不**触发；restore 之后的新 append 仍触发（续跑语义）', async () => {
    const file = await tempFile()
    const first = await EventLog.create(file)
    await first.append(createdEvent)
    await first.append(userEvent)

    const seen: SessionEvent[] = []
    const log = await EventLog.restore(file, { onAppend: (e) => seen.push(e) })
    expect(seen, 'restore 是重放、不是新写入 —— 触发就等于把历史灌进流里').toEqual([])

    await log.append(assistantEvent)
    expect(seen.map((e) => e.seq)).toEqual([3])
    expect(seen[0]).toEqual(assistantEvent)
  })

  it('★ 被拒收的那条**不**触发（只在成功落盘之后回调 —— 流里不许有日志里没有的事件）', async () => {
    const seen: SessionEvent[] = []
    const log = await EventLog.create(await tempFile(), { onAppend: (e) => seen.push(e) })
    await log.append(createdEvent)
    await expect(
      log.append({ sessionId: 's1', seq: 9, ts: '2026-09-07T00:00:09.000Z', type: 'message/user', content: '跳号' }),
    ).rejects.toThrow(/seq 不单调/)
    expect(seen.map((e) => e.seq)).toEqual([1])
  })

  it('不给 onAppend 时照旧工作（可选钩子，不影响既有调用方）', async () => {
    const log = await EventLog.create(await tempFile())
    await log.append(createdEvent)
    expect(log.snapshot()).toHaveLength(1)
  })
})
