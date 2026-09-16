import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { foldSession, type AskRequest } from '../../src/session/fold.ts'
import { createAskChannel, type AskChannel } from '../../src/session/ask-channel.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 审批/提问通道（spec/ask-channel.md）：事件是真相（可审计 + UI 经 /events 可见），
 * 进程内等待者是唤醒机制；**超时即按拒绝收尾**（fail-safe 不破）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ask-'))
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
  return log
}

/**
 * 等「待应答项出现」——`askUser` 内部要 `await log.append`（含 fsync），tick 数不确定，
 * 用固定 tick（setImmediate）猜时间必飘。**有界轮询**是确定性写法。
 */
async function waitForPending(channel: AskChannel, count = 1): Promise<readonly AskRequest[]> {
  for (let i = 0; i < 400; i += 1) {
    const pending = channel.pending()
    if (pending.length >= count) return pending
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error('waitForPending 超时：待应答项没出现')
}

describe('askChannel：权限 ask（布尔）', () => {
  it('★ 应答放行 → true；应答拒绝 → false（都不阻塞）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)

    const yes = channel.askUser('要写 .env，放行吗？')
    const first = await waitForPending(channel)
    await channel.answer(first[0]!.id, { allow: true })
    await expect(yes).resolves.toBe(true)

    const no = channel.askUser('再问一次')
    const second = await waitForPending(channel)
    await channel.answer(second[0]!.id, { allow: false })
    await expect(no).resolves.toBe(false)

    // 真相在日志里：两条 requested + 两条 answered（reason=user），且不再待应答
    const again = await EventLog.restore(log.file)
    expect(again.snapshot().filter((e) => e.type === 'ask/requested')).toHaveLength(2)
    const answered = again.snapshot().filter((e) => e.type === 'ask/answered')
    expect(answered.map((e) => e.reason)).toEqual(['user', 'user'])
    expect(again.state.asks.pending).toEqual([])
    expect(again.state.asks.failures).toEqual([])
  })

  it('★ 超时 → 按**拒绝**收尾，并留下 reason=timeout 的记录（不无声挂起）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log, { timeoutMs: 30 })
    await expect(channel.askUser('没人答我')).resolves.toBe(false)
    const again = await EventLog.restore(log.file)
    const answered = again.snapshot().filter((e) => e.type === 'ask/answered')
    expect(answered).toHaveLength(1)
    expect(answered[0]).toMatchObject({ reason: 'timeout', allow: false })
    expect(again.state.asks.pending).toEqual([])
  })

  it('★ 未知 id 应答仍被拒——**有界重试不把错 id 变成接受**（走完窗口才放弃）', async () => {
    const channel = createAskChannel(await seedLog(await tempDir()))
    const started = Date.now()
    await expect(channel.answer('ask-unknown', { allow: true })).rejects.toThrow(/不在队列里/)
    // 2026-09-15：`settle` 对「本进程刚写入、尚未折叠」的窗口做了 20×10ms 的有界重试。
    // 这条断言钉住「重试是有的、且是有界的」——负载只会让它更长，不会更短。
    expect(Date.now() - started).toBeGreaterThanOrEqual(100)
  })

  it('★ 未知/已应答的 id 应答 → 抛（防同一条决定被重复沿用）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)
    await expect(channel.answer('ask-nope', { allow: true })).rejects.toThrow(/不在队列里/)
    const p = channel.askUser('问一次')
    const id = (await waitForPending(channel))[0]!.id
    await channel.answer(id, { allow: true })
    await p
    await expect(channel.answer(id, { allow: true })).rejects.toThrow(/不在队列里/)
  })
})

describe('askChannel：结构化提问', () => {
  it('★ 选项/多选原样落盘，答案（含 selected）原样回传', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log)
    const answer = channel.askQuestion({
      question: '选哪个方案？',
      options: [{ label: 'A', description: '快' }, { label: 'B' }],
      multiSelect: false,
    })
    const pending = (await waitForPending(channel))[0]!
    expect(pending).toMatchObject({ kind: 'question', question: '选哪个方案？', multiSelect: false })
    expect(pending.options).toEqual([{ label: 'A', description: '快' }, { label: 'B' }])
    await channel.answer(pending.id, { answer: 'A', selected: ['A'] })
    await expect(answer).resolves.toEqual({ answer: 'A', selected: ['A'] })
  })

  it('提问超时 → 空答案（调用方看到的是「没答」，不是挂起）', async () => {
    const dir = await tempDir()
    const log = await seedLog(dir)
    const channel = createAskChannel(log, { timeoutMs: 20 })
    await expect(channel.askQuestion({ question: '?' })).resolves.toEqual({ answer: '' })
  })
})

describe('fold：ask 违规拒应用（防绕过通道的写入）', () => {
  const ev = (seq: number, extra: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq, ts: 't', ...extra }) as SessionEvent

  it('★ 未知 id 的 answered / 重复 requested / 空问题 → 各自拒应用并记 failures', () => {
    const s = foldSession([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'ask/answered', id: 'ghost', allow: true }),
      ev(3, { type: 'ask/requested', id: 'a', kind: 'permission', question: '放行吗' }),
      ev(4, { type: 'ask/requested', id: 'a', kind: 'permission', question: '重复' }),
      ev(5, { type: 'ask/requested', id: 'b', kind: 'permission', question: '   ' }),
    ])
    expect(s.asks.pending.map((a) => a.id)).toEqual(['a'])
    expect(s.asks.failures).toHaveLength(3)
  })

  it('answer 后不再 pending（一条决定只用一次）', () => {
    const s = foldSession([
      ev(1, { type: 'session/created' }),
      ev(2, { type: 'ask/requested', id: 'a', kind: 'question', question: '?' }),
      ev(3, { type: 'ask/answered', id: 'a', answer: '答', reason: 'user' }),
    ])
    expect(s.asks.pending).toEqual([])
    expect(s.asks.failures).toEqual([])
  })
})
