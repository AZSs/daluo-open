import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { foldSession } from '../../src/session/fold.ts'
import { feedbackEntries, recordFeedback, retractFeedback } from '../../src/session/feedback.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 消息/会话反馈（spec/message-feedback.md）：批阅结论落进会话真相。
 * dsh 那句的实现方式——「one authoritative **log-only** event and **does not start model work**」：
 * 元数据不进 `messages`，`buildMessages` 看不见。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-feedback-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function seedLog(dir: string): Promise<EventLog> {
  const log = await EventLog.restore(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-15T00:00:00.000Z', type: 'session/created' })
  await log.append({ sessionId: 's1', seq: 2, ts: '2026-09-15T00:00:00.000Z', type: 'message/user', content: '问' })
  await log.append({ sessionId: 's1', seq: 3, ts: '2026-09-15T00:00:00.000Z', type: 'message/assistant', content: [{ type: 'text', text: '答' }] })
  return log
}

describe('recordFeedback：两类 + 校验', () => {
  it('★ message 类：记 👍（带 messageSeq）→ 出现在 entries；空白 note 按**未提供**处理', async () => {
    const log = await seedLog(await tempDir())
    const id = await recordFeedback(log, { kind: 'message', messageSeq: 3, rating: 'positive', note: '   ' })
    expect(feedbackEntries(log)).toEqual([{ id, kind: 'message', messageSeq: 3, rating: 'positive' }]) // note 不在（空白=未提供）
  })

  it('★ session 类：note 或 category 其一即可；**都缺 → 抛且未落盘**', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const before = (await readFile(log.file, 'utf8')).length
    await expect(recordFeedback(log, { kind: 'session' })).rejects.toThrow(/note 或 category/)
    expect(feedbackEntries(log)).toEqual([])
    expect((await readFile(log.file, 'utf8')).length).toBe(before) // 未落盘
    const id = await recordFeedback(log, { kind: 'session', category: '指令不清' })
    expect(feedbackEntries(log)).toEqual([{ id, kind: 'session', category: '指令不清' }])
  })

  it('★ message 类缺 messageSeq 或缺 rating → 抛（各一条）', async () => {
    const log = await seedLog(await tempDir())
    await expect(recordFeedback(log, { kind: 'message', rating: 'positive' })).rejects.toThrow(/需要 messageSeq/)
    await expect(recordFeedback(log, { kind: 'message', messageSeq: 0, rating: 'positive' })).rejects.toThrow(/需要 messageSeq/)
    await expect(recordFeedback(log, { kind: 'message', messageSeq: 3 })).rejects.toThrow(/需要 rating/)
    expect(feedbackEntries(log)).toEqual([])
  })

  it('重复 id → 抛（fold 也会拒，这里落盘前就拒）', async () => {
    const log = await seedLog(await tempDir())
    await recordFeedback(log, { kind: 'session', note: 'a', id: 'fb-x' })
    await expect(recordFeedback(log, { kind: 'session', note: 'b', id: 'fb-x' })).rejects.toThrow(/已存在/)
  })

  it('★ 撤回：entries 收敛，**历史仍在日志里**；重复撤回/未知 id → 抛', async () => {
    const log = await seedLog(await tempDir())
    const id = await recordFeedback(log, { kind: 'message', messageSeq: 3, rating: 'negative' })
    await retractFeedback(log, id)
    expect(feedbackEntries(log)).toEqual([])
    expect(log.snapshot().some((e) => e.type === 'feedback/retracted')).toBe(true) // 不删历史
    await expect(retractFeedback(log, id)).rejects.toThrow(/不在列表里/)
    await expect(retractFeedback(log, 'fb-ghost')).rejects.toThrow(/不在列表里/)
  })

  it('★ **不进 messages**（= dsh 的 does not start model work：模型看不到批阅）', async () => {
    const log = await seedLog(await tempDir())
    const before = log.state.messages.map((m) => JSON.stringify(m))
    await recordFeedback(log, { kind: 'message', messageSeq: 3, rating: 'positive', note: '做得好' })
    await recordFeedback(log, { kind: 'session', note: '整体不错' })
    expect(log.state.messages.map((m) => JSON.stringify(m))).toEqual(before)
  })

  it('零迁移：老日志（无反馈事件）→ entries 空、failures 空；且**真相可导出**（文件里含它）', async () => {
    const log = await seedLog(await tempDir())
    expect(feedbackEntries(log)).toEqual([])
    expect(log.state.feedback.failures).toEqual([])
    await recordFeedback(log, { kind: 'session', note: '落盘了' })
    // /sessions/export 是**原样回吐文件字节**（M2-13）⇒ 文件里有它就等于能导出
    expect(await readFile(log.file, 'utf8')).toContain('feedback/recorded')
  })
})

describe('fold：反馈违规拒应用（防绕过助手）', () => {
  const ev = (seq: number, extra: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq, ts: 't', ...extra }) as SessionEvent

  it('★ 重复 id / 撤回未知 id / message 缺字段 / session 全空 → 各自拒应用并记 failures', () => {
    const s = foldSession([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'feedback/recorded', id: 'a', kind: 'message', messageSeq: 3, rating: 'positive' }),
      ev(3, { type: 'feedback/recorded', id: 'a', kind: 'session', note: '重复' }),
      ev(4, { type: 'feedback/retracted', id: 'ghost' }),
      ev(5, { type: 'feedback/recorded', id: 'b', kind: 'message', rating: 'positive' }),
      ev(6, { type: 'feedback/recorded', id: 'c', kind: 'session' }),
    ])
    expect(s.feedback.entries.map((e) => e.id)).toEqual(['a'])
    expect(s.feedback.failures).toHaveLength(4)
    expect(s.messages).toEqual([]) // 全是元数据：一条消息都没产生
  })
})
