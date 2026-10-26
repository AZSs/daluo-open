import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core'
import type { SessionEvent } from '@daluo/core/internal'
import { FEEDBACK_USAGE, feedbackReceipt, planFeedback, recordFeedbackIn, 无助手回复 } from '../src/tui/feedback.ts'

/**
 * `/feedback`（`spec/message-feedback.md` 的命令面，`tui/feedback.ts`）。
 *
 * 两段判据：
 * ① **参数 → 意图**（纯函数 `planFeedback`）：首 token 必须**恰是** `+`/`-` 才算评级，其余原样当备注——
 *    猜意图的代价是一条记错评级的元数据；
 * ② **真写一遍**（真 `EventLog` + core 的 `recordFeedback`）：成没成看**盘上的 fold 态**
 *    （`feedback.entries`），不看回执自己说了什么；两种拒绝（空参数 / 没有可指的回复）都**一个字节不落**。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-tui-feedback-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 种一份会话：`轮数` 轮（user + assistant 各一条）。`助手=false` ⇒ 只有 user（评不了级）。 */
async function 种会话(dir: string, o: { 轮数: number; 助手?: boolean }): Promise<string> {
  const file = join(dir, 's-1.jsonl')
  const log = await EventLog.create(file)
  const ts = '2026-10-23T08:00:00.000Z'
  let seq = 1
  const 追加 = async (e: Record<string, unknown>): Promise<void> => {
    await log.append({ sessionId: 's1', ts, seq, ...e } as SessionEvent)
    seq += 1
  }
  await 追加({ type: 'session/created' })
  for (let i = 1; i <= o.轮数; i += 1) {
    await 追加({ type: 'message/user', content: `第${i}问` })
    if (o.助手 !== false) await 追加({ type: 'message/assistant', content: [{ type: 'text', text: `第${i}答` }] })
  }
  return file
}

describe('参数 → 意图（纯函数）', () => {
  it('空参数说用法（不静默什么都不做）', () => {
    expect(planFeedback('')).toEqual({ kind: 'usage' })
    expect(planFeedback('   ')).toEqual({ kind: 'usage' })
    expect(FEEDBACK_USAGE).toContain('/feedback')
  })

  it('★ 首 token 恰为 `+`/`-` 才算评级，备注可省', () => {
    expect(planFeedback('+')).toEqual({ kind: 'message', rating: 'positive' })
    expect(planFeedback('-')).toEqual({ kind: 'message', rating: 'negative' })
    expect(planFeedback('- 太啰嗦了')).toEqual({ kind: 'message', rating: 'negative', note: '太啰嗦了' })
    // 首尾空白一起 trim（同一句备注，不因多打两个空格变成另一种意图）
    expect(planFeedback('  +   答得准  ')).toEqual({ kind: 'message', rating: 'positive', note: '答得准' })
  })

  it('★ 不是恰为 `+`/`-` 的一律当备注（不猜意图）', () => {
    expect(planFeedback('+1')).toEqual({ kind: 'session', note: '+1' })
    expect(planFeedback('-_-')).toEqual({ kind: 'session', note: '-_-' })
    expect(planFeedback('它一直在改测试')).toEqual({ kind: 'session', note: '它一直在改测试' })
  })

  it('回执说清「记到哪了」：评级要点名 seq，会话级要说原文', () => {
    const 好评 = feedbackReceipt({ kind: 'message', rating: 'positive', note: '答得准' }, { seq: 12, id: 'fb-1' })
    expect(好评).toContain('好评')
    expect(好评).toContain('seq 12')
    expect(好评).toContain('答得准')
    expect(好评).toContain('fb-1')
    const 会话 = feedbackReceipt({ kind: 'session', note: '老在原地转' }, { id: 'fb-2' })
    expect(会话).toContain('老在原地转')
    expect(会话).toContain('fb-2')
    // 元数据语义要写出来：只说「记下了」会让用户以为模型会因此改变行为
    expect(会话).toContain('不进模型历史')
  })
})

describe('真写一遍（盘上的 fold 态才是证据）', () => {
  it('★ 给最后一条回复记好评：entries 里读得回，messageSeq 指向那条助手回复', async () => {
    const dir = await tempDir()
    const file = await 种会话(dir, { 轮数: 2 })
    // 两条助手回复（seq 3、5）⇒ 目标是**最后**那条（5），不是第一条
    const r = await recordFeedbackIn({ logFile: file, sessionId: 's1', args: '+ 答得准' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.回执).toContain('seq 5')

    const 读回 = await EventLog.restore(file, { onTruncated: () => undefined })
    const 条 = 读回.state.feedback.entries
    expect(条).toHaveLength(1)
    expect(条[0]).toMatchObject({ kind: 'message', rating: 'positive', messageSeq: 5, note: '答得准' })
  })

  it('★ 会话级备注原样落盘（不带评级、没有 messageSeq）', async () => {
    const dir = await tempDir()
    const file = await 种会话(dir, { 轮数: 1 })
    const r = await recordFeedbackIn({ logFile: file, sessionId: 's1', args: '它反复问同一个问题' })
    expect(r.ok).toBe(true)

    const 读回 = await EventLog.restore(file, { onTruncated: () => undefined })
    const 条 = 读回.state.feedback.entries
    expect(条).toHaveLength(1)
    expect(条[0]).toMatchObject({ kind: 'session', note: '它反复问同一个问题' })
    expect(Object.hasOwn(条[0] as object, 'rating')).toBe(false)
    expect(Object.hasOwn(条[0] as object, 'messageSeq')).toBe(false)
  })

  it('★ 没有助手回复 ⇒ 拒绝且**一个字节不落**（评级要有一条可指的回复）', async () => {
    const dir = await tempDir()
    const file = await 种会话(dir, { 轮数: 1, 助手: false })
    const r = await recordFeedbackIn({ logFile: file, sessionId: 's1', args: '-' })
    expect(r).toMatchObject({ ok: false, error: 无助手回复 })
    const 读回 = await EventLog.restore(file, { onTruncated: () => undefined })
    expect(读回.state.feedback.entries).toHaveLength(0)
  })

  it('空参数 ⇒ 用法，不落盘', async () => {
    const dir = await tempDir()
    const file = await 种会话(dir, { 轮数: 1 })
    const r = await recordFeedbackIn({ logFile: file, sessionId: 's1', args: '  ' })
    expect(r).toMatchObject({ ok: false, error: FEEDBACK_USAGE })
    const 读回 = await EventLog.restore(file, { onTruncated: () => undefined })
    expect(读回.state.feedback.entries).toHaveLength(0)
  })

  it('空日志（还没说过话）也能记会话级反馈：先补 session/created，不报「日志无 sessionId」', async () => {
    const dir = await tempDir()
    const file = join(dir, 'empty.jsonl')
    const r = await recordFeedbackIn({ logFile: file, sessionId: 's-empty', args: '开局就发现不对' })
    expect(r.ok).toBe(true)
    const 读回 = await EventLog.restore(file, { onTruncated: () => undefined })
    expect(读回.state.feedback.entries).toHaveLength(1)
    expect(读回.state.sessionId).toBe('s-empty')
  })
})
