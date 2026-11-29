import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { foldSession } from '../../src/session/fold.ts'
import {
  deliverInput, editInput, enqueueInput, nextPendingInput, pendingInputs, removeInput, requeueInput,
} from '../../src/session/inbox.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 输入队列（spec/input-queue.md）：队列是**日志里的事实**——pending = queued − removed − delivered，
 * 投递回执就是那条带 `inboxId` 的 `message/user`（与团队消息 queued/delivered 同构）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-inbox-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function seedLog(dir: string, name = 's.jsonl'): Promise<EventLog> {
  const log = await EventLog.restore(join(dir, name))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created' })
  return log
}

describe('inbox 助手：写入与校验（唯一入口）', () => {
  it('入队 → 出现在 pending；placement 缺省 queued', async () => {
    const log = await seedLog(await tempDir())
    const id = await enqueueInput(log, { content: '先别改那个文件' })
    expect(pendingInputs(log)).toEqual([{ id, content: '先别改那个文件', placement: 'queued' }])
    expect(id).toMatch(/^in-/)
  })

  it('★ 空内容 → fail loud 且**未落盘**（不是「落盘后被 fold 拒」）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const before = (await readFile(log.file, 'utf8')).length
    await expect(enqueueInput(log, { content: '   ' })).rejects.toThrow(/不能为空/)
    expect(pendingInputs(log)).toEqual([])
    expect((await readFile(log.file, 'utf8')).length).toBe(before)
  })

  it('重复 id → 拒（fold 也会拒，但这里落盘前就拒）', async () => {
    const log = await seedLog(await tempDir())
    await enqueueInput(log, { content: 'a', id: 'in-x' })
    await expect(enqueueInput(log, { content: 'b', id: 'in-x' })).rejects.toThrow(/已存在/)
  })

  it('edit / remove / requeue 只对待发项有效：对未知或已投递的 id → fail loud', async () => {
    const log = await seedLog(await tempDir())
    const id = await enqueueInput(log, { content: 'a' })
    await editInput(log, id, 'a（改过）')
    expect(pendingInputs(log)[0]!.content).toBe('a（改过）')
    expect(pendingInputs(log)[0]!.placement).toBe('queued')
    await requeueInput(log, id, 'steering')
    expect(pendingInputs(log)[0]!.placement).toBe('steering')
    await requeueInput(log, id, 'steering') // 同档幂等：不写冗余事件
    const events = log.snapshot().filter((e) => e.type === 'inbox/requeued')
    expect(events).toHaveLength(1)
    await expect(editInput(log, 'in-unknown', 'x')).rejects.toThrow(/不在队列里/)
    await expect(removeInput(log, 'in-unknown')).rejects.toThrow(/不在队列里/)
    await expect(requeueInput(log, 'in-unknown', 'queued')).rejects.toThrow(/不在队列里/)
  })

  it('remove → 不在 pending，但**历史仍在**（日志里留着「排过又撤了」）', async () => {
    const log = await seedLog(await tempDir())
    const id = await enqueueInput(log, { content: 'a' })
    await removeInput(log, id)
    expect(pendingInputs(log)).toEqual([])
    expect(log.snapshot().some((e) => e.type === 'inbox/removed')).toBe(true)
    await expect(editInput(log, id, 'x')).rejects.toThrow(/不在队列里/) // 已移除 = 不再待发
  })

  it('★ takePendingInput 只取**对应 placement**，且 FIFO', async () => {
    const log = await seedLog(await tempDir())
    const q1 = await enqueueInput(log, { content: '队列一' })
    const s1 = await enqueueInput(log, { content: '插话一', placement: 'steering' })
    await enqueueInput(log, { content: '插话二', placement: 'steering' })
    expect(nextPendingInput(log, 'steering')!.id).toBe(s1)
    expect(nextPendingInput(log, 'queued')!.id).toBe(q1)
    // 纯读：投递前它一直指同一条（「取走」由投递完成——回执即那条 message/user）
    expect(nextPendingInput(log, 'steering')!.id).toBe(s1)
    await deliverInput(log, nextPendingInput(log, 'steering')!)
    expect(nextPendingInput(log, 'steering')!.content).toBe('插话二') // 投递后才轮到下一条
  })

  it('★ 投递 = 一条带 inboxId 的 message/user：pending 收敛 + 消息带回执 + 重复投递被拒', async () => {
    const log = await seedLog(await tempDir())
    await enqueueInput(log, { content: '按这个方向走', placement: 'steering' })
    const item = nextPendingInput(log, 'steering')!
    await deliverInput(log, item)
    expect(pendingInputs(log)).toEqual([]) // 收敛
    expect(log.state.messages.at(-1)).toMatchObject({ role: 'user', content: '按这个方向走', inboxId: item.id })
    await expect(deliverInput(log, item)).rejects.toThrow(/不在队列里/) // 不重复投递
  })

  it('★ 持久：新实例 restore 同一文件，pending 仍在（队列不活在内存里）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const id = await enqueueInput(log, { content: '重启后还要记得', placement: 'steering' })
    const again = await EventLog.restore(log.file)
    expect(pendingInputs(again)).toEqual([{ id, content: '重启后还要记得', placement: 'steering' }])
  })

  it('零迁移：老日志（无 inbox 事件）→ pending 空、failures 空', async () => {
    const log = await seedLog(await tempDir())
    expect(pendingInputs(log)).toEqual([])
    expect(log.state.inbox.failures).toEqual([])
  })
})

describe('fold 的拒应用（防的是绕过助手的写入）', () => {
  const fold = (events: SessionEvent[]) => foldSession(events)
  const base = (seq: number, extra: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq, ts: 't', ...extra }) as SessionEvent

  it('★ 手写 edit/remove/requeue 指向未知 id → 拒应用 + 记 failures（不抛，磁盘/内存不分叉）', () => {
    const s = fold([
      base(1, { type: 'session/created' }),
      base(2, { type: 'inbox/edited', id: 'ghost', content: 'x' }),
      base(3, { type: 'inbox/removed', id: 'ghost' }),
      base(4, { type: 'inbox/requeued', id: 'ghost', placement: 'steering' }),
    ])
    expect(s.inbox.pending).toEqual([])
    expect(s.inbox.failures).toHaveLength(3)
  })

  it('★ 手写 message/user 带未知 inboxId → 拒应用（不进 pending 变更），但消息本身照进 messages', () => {
    const s = fold([
      base(1, { type: 'session/created' }),
      base(2, { type: 'message/user', content: '手写的', inboxId: 'ghost' }),
    ])
    expect(s.inbox.failures).toHaveLength(1)
    expect(s.messages).toEqual([{ role: 'user', content: '手写的', seq: 2 }]) // 不带 inboxId（回执未被承认）
  })

  it('重复 id / 空内容 / 空 id 的 queued → 各自拒应用', () => {
    const s = fold([
      base(1, { type: 'session/created' }),
      base(2, { type: 'inbox/queued', id: 'a', content: '甲', placement: 'queued' }),
      base(3, { type: 'inbox/queued', id: 'a', content: '重复', placement: 'queued' }),
      base(4, { type: 'inbox/queued', id: 'b', content: '   ', placement: 'queued' }),
      base(5, { type: 'inbox/queued', id: '  ', content: '空 id', placement: 'queued' }),
    ])
    expect(s.inbox.pending).toEqual([{ id: 'a', content: '甲', placement: 'queued' }])
    expect(s.inbox.failures).toHaveLength(3)
  })
})
