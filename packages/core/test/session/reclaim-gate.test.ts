import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { compactSession } from '../../src/session/compaction.ts'
import {
  estimateReclaim,
  shouldCommitReclaim,
  MIN_RECLAIM_TOKENS,
  MIN_RECLAIM_RATIO,
} from '../../src/session/reclaim-gate.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * reclaim 闸（spec/compaction.md 演进「回收必须大于重建成本」，G1-32）。
 *
 * 缺陷对象：`compactSession` 此前**无条件提交**候选——哪怕这次压缩只回收几百 token（甚至让输入变长），
 * 历史头照样被重写，**热前缀缓存被炸**。Tianshu 的真实事故形态：`2c1186f5` 里若干次重写只回收
 * 617–1,701 token，却每次炸掉 20 万 token 的暖前缀（`compact/reclaim-estimate.ts:1-16`）。
 * 闸的位置：**候选产出之后、历史替换之前**（摘要那次调用已经付过钱了，不能白付——但更不能付钱买负收益）。
 */

describe('estimateReclaim / shouldCommitReclaim（纯函数）', () => {
  it('回收量为正、比例与阈值都过 ⇒ 提交（`reclaim-above-floor`）', () => {
    const est = estimateReclaim(100_000, 80_000, true)
    expect(est).toMatchObject({ beforeTokens: 100_000, afterTokens: 80_000, reclaimedTokens: 20_000, changed: true })
    expect(est.reclaimRatio).toBeCloseTo(0.2)
    expect(shouldCommitReclaim(est, { force: false })).toEqual({ commit: true, reason: 'reclaim-above-floor' })
  })

  it('★ 没变 ⇒ 永不提交（连 force 也不行——提交它只会抬基线、动标记，收益零）', () => {
    const est = estimateReclaim(50_000, 50_000, false)
    expect(shouldCommitReclaim(est, { force: false })).toEqual({ commit: false, reason: 'unchanged' })
    expect(shouldCommitReclaim(est, { force: true })).toEqual({ commit: false, reason: 'unchanged' })
  })

  it('★ 回收 ≤ 0（候选比原文还长）⇒ 不提交', () => {
    const est = estimateReclaim(50_000, 52_000, true)
    expect(est.reclaimedTokens).toBe(-2_000)
    expect(est.reclaimRatio, '负回收比例夹到 0（不是负数）').toBe(0)
    expect(shouldCommitReclaim(est, { force: false }).reason).toBe('no-reclaim')
  })

  it('★ 绝对地板：回收 617 token（Tianshu 事故量级）⇒ 不提交——省这点不值得炸一次暖前缀', () => {
    const est = estimateReclaim(200_000, 199_383, true)
    expect(est.reclaimedTokens).toBeLessThan(MIN_RECLAIM_TOKENS)
    expect(shouldCommitReclaim(est, { force: false })).toEqual({ commit: false, reason: 'below-reclaim-floor' })
  })

  it('★ 相对地板：回收够大但占比过小 ⇒ 也不提交（长上下文里 2k 只是九牛一毛）', () => {
    const est = estimateReclaim(1_000_000, 1_000_000 - (MIN_RECLAIM_TOKENS + 1), true)
    expect(est.reclaimRatio).toBeLessThan(MIN_RECLAIM_RATIO)
    expect(shouldCommitReclaim(est, { force: false }).reason).toBe('below-reclaim-floor')
  })

  it('★ force（紧急：撞窗口/400 恢复）⇒ 越过两个地板提交——替代方案是 API 直接失败', () => {
    const est = estimateReclaim(200_000, 199_900, true)
    expect(shouldCommitReclaim(est, { force: true })).toEqual({ commit: true, reason: 'forced' })
  })

  it('地板是常量且关系自洽（可审计）', () => {
    expect(MIN_RECLAIM_TOKENS).toBeGreaterThan(0)
    expect(MIN_RECLAIM_RATIO).toBeGreaterThan(0)
    expect(MIN_RECLAIM_RATIO).toBeLessThan(1)
  })
})

const dirs: string[] = []
async function tempLog(): Promise<EventLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-reclaim-'))
  dirs.push(dir)
  return EventLog.create(join(dir, 's.jsonl'))
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 种一段历史：n 轮 user/assistant（每轮每边 width 字符）。 */
async function seed(log: EventLog, turns: number, width: number): Promise<void> {
  let seq = 0
  const push = async (event: Record<string, unknown>): Promise<void> => {
    seq += 1
    await log.append({ sessionId: 's1', seq, ts: '2026-09-13T00:00:00.000Z', ...event } as SessionEvent)
  }
  await push({ type: 'session/created' })
  for (let i = 0; i < turns; i += 1) {
    await push({ type: 'message/user', content: `问${i}:${'u'.repeat(width)}` })
    await push({ type: 'message/assistant', content: [{ type: 'text', text: `答${i}:${'a'.repeat(width)}` }] })
  }
}

describe('compactSession 真的过闸（候选产出之后、历史替换之前）', () => {
  it('★ 回收不够（摘要几乎和原文一样长）⇒ **不落盘**，如实报告跳过原因', async () => {
    const log = await tempLog()
    await seed(log, 6, 400) // 历史约 5k 字符 ≈ 1.2k token：连绝对地板都够不着
    const before = log.snapshot().length
    const verdict = await compactSession(log, { keepMessages: 1, summary: '摘要'.repeat(400) })
    expect(verdict.committed).toBe(false)
    expect(verdict.reason).toBe('below-reclaim-floor')
    expect(log.snapshot().length, '历史原样保留（等下个边界再试）').toBe(before)
    expect(log.state.messages.length, '折叠态没被动过').toBe(before - 1)
  })

  it('★ 真回收（历史大、摘要小）⇒ 提交并报告回收量', async () => {
    const log = await tempLog()
    await seed(log, 40, 400) // ≈ 32k 字符 ≈ 8k token
    const verdict = await compactSession(log, { keepMessages: 1, summary: '短摘要' })
    expect(verdict.committed).toBe(true)
    expect(verdict.reason).toBe('reclaim-above-floor')
    expect(verdict.estimate.reclaimedTokens).toBeGreaterThan(MIN_RECLAIM_TOKENS)
    expect(log.snapshot().some((e) => e.type === 'compaction/summary'), '事件真落了').toBe(true)
    expect(log.state.messages.length).toBe(2) // [摘要] + 保留 1
  })

  it('★ force（紧急恢复）⇒ 越过地板提交（替代方案是 API 直接失败）', async () => {
    const log = await tempLog()
    await seed(log, 6, 400)
    const verdict = await compactSession(log, { keepMessages: 1, summary: '摘要'.repeat(400), force: true })
    expect(verdict.committed).toBe(true)
    expect(verdict.reason).toBe('forced')
    expect(log.snapshot().some((e) => e.type === 'compaction/summary')).toBe(true)
  })

  it('★ 空历史 + force ⇒ 仍拒绝：没有可回收的东西，候选只会让输入变长', async () => {
    const log = await tempLog()
    await seed(log, 0, 0)
    const verdict = await compactSession(log, { keepMessages: 1, summary: '摘要', force: true })
    expect(verdict.committed).toBe(false)
    expect(verdict.reason, '回收 ≤ 0 ⇒ 连 force 也不提交').toBe('no-reclaim')
    expect(log.snapshot().some((e) => e.type === 'compaction/summary')).toBe(false)
  })
})
