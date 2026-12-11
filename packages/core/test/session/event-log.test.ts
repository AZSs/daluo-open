import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, appendEventLocked, withLogLock } from '../../src/session/event-log.ts'
import { appendEvent, loadEvents, serializeEvent, versionHeaderLine } from '../../src/session/storage/jsonl.ts'
import { foldSession } from '../../src/session/fold.ts'
import { emptySession } from '../../src/session/fold.ts'
import { enqueueInput } from '../../src/session/inbox.ts'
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

/**
 * `create` 只用于**新建**（issue #23）。
 *
 * 修前：`create` 不碰磁盘、也不查 ⇒ 对一份健康日志 `create` + append 会把 seq 从 1 重写，
 * 而调用方那侧一切「成功」；两个 create **并发**时两边都写一次版本头（磁盘上多出一行非事件记录，
 * 读回来报的是 zod 错，而不是「文件被并发写」）。修法两面：`create` 早退查 + 首笔 `wx+` 独占建。
 */
describe('EventLog.create 只建新的日志（issue #23）', () => {
  it('★ 已有健康日志 ⇒ create 抛，且那份日志一个字节都没动', async () => {
    const file = await tempFile()
    const 原 = await EventLog.create(file)
    await 原.append(createdEvent)
    const 前 = await readFile(file, 'utf8')
    await expect(EventLog.create(file)).rejects.toThrow(/create 只用于/)
    expect(await readFile(file, 'utf8'), '被拒的 create 不许留任何痕迹').toBe(前)
    await expect(loadEvents(file)).resolves.toHaveLength(1)
  })

  it('★ 并发：检查那一刻路径还空着，但首笔落盘前被抢先建走 ⇒ 报「已存在」，不写第二个版本头', async () => {
    const file = await tempFile()
    const 我的 = await EventLog.create(file) // 这一刻路径上确实什么都没有
    // 另一个 create 抢先在同一路径落了盘（就是 `wx+` 独占建要判的那一下）
    await appendEvent(file, { sessionId: 's-别的', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
    await expect(我的.append(createdEvent)).rejects.toThrow(/已存在/)
    const 文本 = await readFile(file, 'utf8')
    expect(文本.split('\n').filter((l) => l.includes('$daluoFormat'))).toHaveLength(1)
    await expect(loadEvents(file)).resolves.toHaveLength(1)
  })

  it('★ 并发：对方已 `wx+` 建出空文件但还没写完版本头 ⇒ 我拒（不许两边各写一次版本头）', async () => {
    const file = await tempFile()
    const 我的 = await EventLog.create(file) // 这一刻路径上什么都没有
    await writeFile(file, '', 'utf8') // 另一个 create 刚刚独占建出来、还没落第一行的那一刻
    await expect(我的.append(createdEvent)).rejects.toThrow(/0 字节空壳/)
    expect(await readFile(file, 'utf8'), '被拒的一方不许往空壳里写').toBe('')
  })

  it('★ 0 字节空壳也拒（它和「另一个 create 刚建、还没写完」在磁盘上分不出来）', async () => {
    const file = await tempFile()
    await writeFile(file, '', 'utf8')
    await expect(EventLog.create(file)).rejects.toThrow(/0 字节空壳/)
    // 阳性前提：空壳不是死路——restore 照常读它，首次 append 补版本头（否则这条判据等于把人堵死）
    const log = await EventLog.restore(file)
    await log.append(createdEvent)
    await expect(loadEvents(file)).resolves.toHaveLength(1)
  })

  it('阳性前提：真新建路径照常，第二笔走普通 append（独占建标记已清）', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)
    await log.append({ sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:01.000Z', type: 'message/user', content: '第二笔' })
    await expect(loadEvents(file)).resolves.toHaveLength(2)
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

/**
 * 写入口的两条**配对纪律**：tool-call 的 id 是身份、一次调用只有一条结果（issue #17 / #18）。
 *
 * 两条的共同形状：拒的时候**磁盘一个字节都不动**，且 `nextSeq` 不被吃掉——「拒收」不等于「写坏一半」。
 * 每条都配阳性前提（同一份日志继续写合法事件照常走），否则「抛了」也可能只是这条路径整个坏了。
 */
describe('写入口拒收：tool-call 的身份与「一条调用一条结果」（issue #17 / #18）', () => {
  const ts = (n: number): string => `2026-11-13T00:00:0${n}.000Z`
  const 调用 = (toolCallId: string, toolName = 'read', path = '/a'): unknown =>
    ({ type: 'tool-call', toolCallId, toolName, input: { path } })

  it('★ 同一条消息里 id 重复 ⇒ append 抛，且旧字节一字不动（拒收不留半条日志）', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)
    const 前 = await readFile(file, 'utf8')

    await expect(log.append({
      sessionId: 's1', seq: 2, ts: ts(2), type: 'message/assistant',
      content: [调用('dup', 'read', '/a'), 调用('dup', 'read', '/b')] as never,
    })).rejects.toThrow(/tool-call id 重复/)

    expect(await readFile(file, 'utf8'), '被拒的事件不许留痕').toBe(前)
    expect(log.nextSeq(), 'seq 不许被这次拒收吃掉').toBe(2)
    // 阳性前提：同一份日志继续写**合法**的两次调用照常
    await log.append({
      sessionId: 's1', seq: 2, ts: ts(2), type: 'message/assistant',
      content: [调用('call_1', 'read', '/a'), 调用('call_2', 'read', '/b')] as never,
    })
    await expect(loadEvents(file)).resolves.toHaveLength(2)
  })

  it('★ 空 toolCallId ⇒ append 抛（契约层拦，落盘之前），合法 id 的对照可写', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)

    await expect(log.append({
      sessionId: 's1', seq: 2, ts: ts(2), type: 'message/assistant', content: [调用('')] as never,
    })).rejects.toThrow(/toolCallId 不能为空/)
    await expect(log.append({
      sessionId: 's1', seq: 2, ts: ts(2), type: 'tool/result', toolCallId: '', output: 'ok',
    })).rejects.toThrow(/toolCallId 不能为空/)
    await expect(loadEvents(file)).resolves.toHaveLength(1) // 阳性前提：只有 created 那条
  })

  it('★ 同一次调用的第二条 tool/result ⇒ 拒，报出**已有结果的 seq**，日志里只留第一条', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)
    await log.append({
      sessionId: 's1', seq: 2, ts: ts(2), type: 'message/assistant', content: [调用('x', 'bash')] as never,
    })
    await log.append({ sessionId: 's1', seq: 3, ts: ts(3), type: 'tool/result', toolCallId: 'x', output: { first: true } })

    await expect(log.append({
      sessionId: 's1', seq: 4, ts: ts(4), type: 'tool/result', toolCallId: 'x', output: { second: true },
    })).rejects.toThrow(/已经有结果（seq=3）/)

    // 阳性前提：第一条真的生效了，第二条没写进去
    expect(log.state.toolCalls.get('x')?.output, 'fold 里仍是第一条').toEqual({ first: true })
    const 事件 = await loadEvents(file)
    expect(事件.filter((e) => e.type === 'tool/result')).toHaveLength(1)
    expect(log.nextSeq(), 'seq 不许被这次拒收吃掉').toBe(4)
  })

  it('孤儿 result 的既有判据没被这条改写（找不到调用 ⇒ 仍报孤儿，不是「已有结果」）', async () => {
    const log = await EventLog.create(await tempFile())
    await log.append(createdEvent)
    await expect(log.append({
      sessionId: 's1', seq: 2, ts: ts(2), type: 'tool/result', toolCallId: 'never', output: 'x',
    })).rejects.toThrow(/孤儿 result/)
  })
})

/**
 * 写入口的**并发**（issue #14）：`append` 的「读 `lastSeq` → 校验 → 落盘 → 推进 `lastSeq`」对同一份
 * 日志是原子的。判据的形状是「**一成一败**」而不是「两条都写进去」：同 seq 的第二条必须被拒
 * （seq 不单调）；不同 seq 的两条则都能写进去（改前第二条会被误判成「seq 不单调」，因为它比对的
 * `lastSeq` 还停在前一条落盘之前）。
 *
 * 「两条同 seq 并发」正是**两个调用方并发取号**的产物：`nextSeq()` 是同步快照、等不了锁，
 * 所以并发取号本身给不出两个不同的号——但撞号**不再静默写进日志**，这是这条判据钉的下限。
 */
describe('写入口的并发：同 seq 只成一个（issue #14）', () => {
  const ts = (n: number): string => `2026-11-13T00:00:0${n}.000Z`
  const 事件 = (seq: number): SessionEvent =>
    ({ sessionId: 's1', seq, ts: ts(seq), type: 'message/user', content: `m${seq}` })

  it('★ 内存会话：两条同 seq 并发 ⇒ 一成一败，日志里只有一条（改前 `[1, 1]`）', async () => {
    const log = await EventLog.createInMemory('memory:cc-same-seq')
    const 结果 = await Promise.allSettled([log.append(事件(1)), log.append(事件(1))])
    expect(结果.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(log.snapshot().map((e) => e.seq)).toEqual([1])
  })

  it('★ 文件会话：两条同 seq 并发 ⇒ 一成一败，磁盘日志仍可 restore（改前两条都成、磁盘 `[1,2,2]`、restore 抛 corrupt）', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)

    const 结果 = await Promise.allSettled([log.append(事件(2)), log.append(事件(2))])
    expect(结果.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    // 拒因必须是「seq 不单调」⇒ 挡它的是**本实例的写入闸**，不是磁盘身份校验：后者在并发窗口里
    // 两边都在任一写入前 stat、一律比中（改前就是这样放行的）。这条断言钉住「不许靠身份校验兜」。
    expect(String((结果[1] as PromiseRejectedResult).reason)).toMatch(/seq 不单调/)
    const 回放 = await EventLog.restore(file)
    expect(回放.snapshot().map((e) => e.seq)).toEqual([1, 2])
  })

  it('★ 文件会话：两条**不同** seq 并发 ⇒ 都成功、磁盘顺序正确（改前第二条被误判成不单调）', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)

    await Promise.all([log.append(事件(2)), log.append(事件(3))])
    expect(log.snapshot().map((e) => e.seq)).toEqual([1, 2, 3])
    const 回放 = await EventLog.restore(file)
    expect(回放.snapshot().map((e) => e.seq), '写进队列的顺序 = 落盘顺序').toEqual([1, 2, 3])
  })

  it('前一条被拒收**不毒化队列**：后续合法 append 照常成功', async () => {
    const log = await EventLog.createInMemory('memory:cc-no-poison')
    await log.append(事件(1))
    await expect(log.append(事件(1))).rejects.toThrow(/seq 不单调/)
    await log.append(事件(2))
    expect(log.snapshot().map((e) => e.seq)).toEqual([1, 2])
  })

  it('★ createInMemory 收到**裸标签** ⇒ 抛，且一个字节都不落盘（改前会按路径悄悄写文件）', async () => {
    const 路径 = await tempFile()
    await expect(EventLog.createInMemory(路径)).rejects.toThrow(/必须是内存标签/)
    await expect(readFile(路径, 'utf8'), '报错前不许建文件').rejects.toThrow()

    // 阳性前提：同一个名字带上前缀就能正常用（拒绝的是「不是内存标签」，不是这个名字）
    const log = await EventLog.createInMemory(`memory:${路径}`)
    await log.append(事件(1))
    expect(log.snapshot().map((e) => e.seq)).toEqual([1])
  })
})

/**
 * **跨实例**并发（issue #27）：写入闸按**规范化文件路径**分键，不按实例。
 *
 * issue #14 那一刀把闸放在实例上（`WeakMap<EventLog, …>`），于是「两个实例指着同一个文件」这条路上
 * 闸形同虚设：服务端每个请求各 `EventLog.restore` 一份，两条并发 `POST /queue` 都 200，盘上写下
 * `[1,2,3,3]`，随后整份日志 fold 不出来（真机复现见 issue #27）。
 *
 * 判据钉的是**结果**：同 seq 只许一个成；日志必须还能 `restore`。第二个失败的具体理由**不钉**——
 * 串行之后它给出的拒因是磁盘身份校验（不是「seq 不单调」，因为它的内存 `lastSeq` 是旧的）；
 * 这就是为什么服务端还必须在闸内**重新领取实例**（`withSessionLog`），见下面第三条判据。
 */
describe('跨实例并发：闸按文件路径共享（issue #27）', () => {
  const ts = (n: number): string => `2026-11-14T00:00:0${n}.000Z`
  const 事件 = (seq: number, content = `m${seq}`): SessionEvent =>
    ({ sessionId: 's1', seq, ts: ts(seq), type: 'message/user', content })

  it('★ `create` + `restore` 两个实例并发写同 seq ⇒ 至多一个成，日志仍可 restore（改前两条都成、盘上 `[1,2,2]`）', async () => {
    // 连跑 5 轮：这条判据钉的是「并发窗口里不许写坏」——窗口本身是时序，单轮偶然撞上不算证据。
    for (let 轮 = 1; 轮 <= 5; 轮 += 1) {
      const file = await tempFile()
      const 写 = await EventLog.create(file)
      await 写.append(createdEvent)
      const 另 = await EventLog.restore(file)

      const 结果 = await Promise.allSettled([写.append(事件(2, '甲')), 另.append(事件(2, '乙'))])
      const 成功 = 结果.filter((r) => r.status === 'fulfilled').length
      expect(成功, `第 ${轮} 轮：两个实例各写一条同 seq，不许两条都成`).toBeLessThanOrEqual(1)

      const 回放 = await EventLog.restore(file)
      expect(回放.snapshot().map((e) => e.seq), `第 ${轮} 轮：盘上不许出现重复 seq`).toEqual(
        [...回放.snapshot().keys()].map((i) => i + 1),
      )
    }
  })

  it('★ 两个 `restore` 实例并发写同 seq ⇒ 同上（改前两条都成）', async () => {
    const file = await tempFile()
    const 种子 = await EventLog.create(file)
    await 种子.append(createdEvent)
    const 甲 = await EventLog.restore(file)
    const 乙 = await EventLog.restore(file)

    const 结果 = await Promise.allSettled([甲.append(事件(2, '甲')), 乙.append(事件(2, '乙'))])
    expect(结果.filter((r) => r.status === 'fulfilled').length).toBeLessThanOrEqual(1)
    const 回放 = await EventLog.restore(file)
    expect(回放.snapshot().map((e) => e.seq)).toEqual([1, 2])
  })

  it('★ 相对路径 / 绝对路径指向同一文件 ⇒ 认出是同一把闸（改前按字符串分键会退化成两把）', async () => {
    const abs = await tempFile()
    const 写 = await EventLog.create(abs)
    await 写.append(createdEvent)
    // 同一个文件的另一种写法：闸键要 `resolve` 之后再比，否则两条各排各的
    const 另 = await EventLog.restore(relative(process.cwd(), abs))

    const 结果 = await Promise.allSettled([写.append(事件(2, '甲')), 另.append(事件(2, '乙'))])
    expect(结果.filter((r) => r.status === 'fulfilled').length).toBeLessThanOrEqual(1)
    expect((await EventLog.restore(abs)).snapshot().map((e) => e.seq)).toEqual([1, 2])
  })

  it('★ `withLogLock`：两条并发**读改写**（闸内领取实例）⇒ 都成、seq 连续（服务端 `withSessionLog` 的底层形状）', async () => {
    const file = await tempFile()
    const 种子 = await EventLog.create(file)
    await 种子.append(createdEvent)

    // 这就是服务端每个写端点的形状：闸内 restore（拿到的 seq 是**当前**的）→ append
    const 读改写 = (内容: string): Promise<void> =>
      withLogLock(file, async () => {
        const log = await EventLog.restore(file, { onTruncated: () => undefined })
        await log.append(事件(log.nextSeq(), 内容))
      })

    await Promise.all([读改写('甲'), 读改写('乙')])
    const 回放 = await EventLog.restore(file)
    expect(回放.snapshot().map((e) => e.seq), '两条都成且不撞号').toEqual([1, 2, 3])
    expect(回放.snapshot().map((e) => e.type === 'message/user' && e.content)).toEqual([false, '甲', '乙'])
  })

  it('闸内可以再调 `append`（同一 key 重入不死锁）——服务端把 append 包进 withLogLock 就是这个形状', async () => {
    const file = await tempFile()
    await (await EventLog.create(file)).append(createdEvent)
    await withLogLock(file, async () => {
      const log = await EventLog.restore(file, { onTruncated: () => undefined })
      await log.append(事件(2, '闸内直写'))
    })
    expect((await EventLog.restore(file)).snapshot().map((e) => e.seq)).toEqual([1, 2])
  })

  it('★ `restore` 与写闸共用一把锁：持闸期间不读，放闸后才完成（2026-12-04 审计）', async () => {
    const file = await tempFile()
    await (await EventLog.create(file)).append(createdEvent)

    let 放闸!: () => void
    const 持闸 = withLogLock(
      file,
      () =>
        new Promise<void>((r) => {
          放闸 = r
        }),
    )
    let 完成 = false
    const 恢复 = EventLog.restore(file).then((log) => {
      完成 = true
      return log
    })
    // 让 restore 走到排队口（它只能等闸，不能抢读）
    await new Promise((r) => setTimeout(r, 20))
    expect(完成, '持闸期间 restore 必须排队——否则它会读到闸内写者的中间态/被截断前的旧文件').toBe(false)
    放闸()
    await 持闸
    expect((await 恢复).snapshot().map((e) => e.seq)).toEqual([1])
  })

  it('★ 残行修复后取身份：修出来的实例能继续写（身份不是截断前的旧值）', async () => {
    const file = await tempFile()
    await (await EventLog.create(file)).append(createdEvent)
    // 手工造残行（模拟写一半被杀）
    await writeFile(file, `${await readFile(file, 'utf8')}{"sessionId":"s1","seq":2,"ts":"2026`, 'utf8')

    const log = await EventLog.restore(file, { onTruncated: () => undefined })
    expect(log.snapshot().map((e) => e.seq), '残行不进事件列表').toEqual([1])
    await log.append(事件(2, '修复后接着写'))
    expect((await EventLog.restore(file)).snapshot().map((e) => e.seq), '盘上残行已截、新事件可读').toEqual([1, 2])
  })
})

/**
 * issue #67：`tool/intent` 原缺配对校验（`tool/result` 有），而 `fold` 遇孤儿 intent 直接 throw。
 * 由于 append 是「先落盘、再投影」，一条孤儿 intent 会把整个会话日志写死（下次 restore 仍 throw）。
 */
describe('tool/intent 孤儿：写侧拒收 + 读侧可打开（issue #67）', () => {
  const 孤儿intent = (seq: number, toolCallId: string): SessionEvent => ({
    sessionId: 's1',
    seq,
    ts: '2026-09-07T00:00:02.000Z',
    type: 'tool/intent',
    toolCallId,
    toolName: 'bash',
    inputDigest: 'a'.repeat(64),
    inputChars: 3,
  })

  it('★ append 孤儿 intent ⇒ 落盘前拒收，文件一个字节没变', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await log.append(createdEvent)
    const 前 = await readFile(file, 'utf8')

    await expect(log.append(孤儿intent(2, 'call-does-not-exist'))).rejects.toThrow(/tool\/intent 找不到对应 tool-call/)
    expect(await readFile(file, 'utf8'), '被拒的事件不许落盘').toBe(前)
    expect(log.snapshot()).toHaveLength(1)
  })

  it('★ #118 复审：appendEventLocked 与锁内 enqueue 并发，seq 连续且全部落盘', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await appendEventLocked(log, { sessionId: 's1', ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
    await Promise.all([
      ...Array.from({ length: 100 }, (_, i) => appendEventLocked(log, {
        sessionId: 's1',
        ts: new Date().toISOString(),
        type: 'context/injected',
        content: `并发-${String(i)}`,
      })),
      enqueueInput(log, { content: '锁内入队' }),
    ])
    const restored = await EventLog.restore(file)
    const seq = restored.snapshot().map((event) => event.seq)
    expect(seq).toEqual(seq.map((_, i) => i + 1))
    expect(seq).toHaveLength(102)
    expect(restored.state.inbox.pending.map((item) => item.content)).toContain('锁内入队')
  })

  it('★ #118 复审：withLogLock 内调 appendEventLocked 不死锁（锁序感知）', async () => {
    const file = await tempFile()
    const log = await EventLog.create(file)
    await withLogLock(file, async () => {
      await appendEventLocked(log, { sessionId: 's1', ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
      await appendEventLocked(log, { sessionId: 's1', ts: '2026-09-07T00:00:01.000Z', type: 'context/injected', content: '锁内' })
    })
    expect(log.snapshot().map((event) => event.seq)).toEqual([1, 2])
  })

  it('★ 手工塞一条孤儿 intent 的日志：restore 能打开（不 throw），并记进 fold 的具名损坏', async () => {
    const file = await tempFile()
    const 事件s: SessionEvent[] = [
      createdEvent,
      {
        sessionId: 's1',
        seq: 2,
        ts: '2026-09-07T00:00:01.000Z',
        type: 'message/assistant',
        content: [{ type: 'text', text: 'hi' }],
      },
      孤儿intent(3, 'ghost-call'),
    ]
    await writeFile(file, versionHeaderLine() + 事件s.map((e) => serializeEvent(e)).join(''), 'utf8')

    const restored = await EventLog.restore(file)
    expect(restored.snapshot(), '日志要能完整打开').toHaveLength(3)
    expect(restored.state.toolFailures.join('\n'), '具名损坏要可见').toContain('ghost-call')
  })
})
