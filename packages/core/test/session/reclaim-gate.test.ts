import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { compactSession } from '../../src/session/compaction.ts'
import { foldEvent } from '../../src/session/fold.ts'
import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import {
  estimateReclaim,
  prefixCacheCold,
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

describe('G1-57 缓存冷热维：冷的时候只守绝对地板', () => {
  it('prefixCacheCold：无从得知 ⇒ 按**热**（保守：不动地板）；超窗 ⇒ 冷；窗宽可传', () => {
    expect(prefixCacheCold(undefined), '没有 assistant 消息 ⇒ 不猜，按热').toBe(false)
    expect(prefixCacheCold(4 * 60_000)).toBe(false)
    expect(prefixCacheCold(6 * 60_000), '超过缺省 5min 窗').toBe(true)
    expect(prefixCacheCold(6 * 60_000, 60 * 60_000), '1h TTL 的 provider 传宽窗').toBe(false)
  })

  it('★ 占比不够：**热** ⇒ 拒（原样不动历史）；**冷** ⇒ 提交，且判决里说明是靠冷过的', () => {
    // 回收 3k：过绝对地板（2k），但占比 3% < 相对地板 5%
    const est = estimateReclaim(100_000, 97_000, true)
    expect(shouldCommitReclaim(est, { force: false })).toEqual({ commit: false, reason: 'below-reclaim-floor' })
    expect(shouldCommitReclaim(est, { force: false, cacheCold: true })).toEqual({
      commit: true,
      reason: 'reclaim-cache-cold',
    })
    // 两个地板本来就都过 ⇒ 仍然是 reclaim-above-floor（不冒充「靠冷过的」）
    expect(shouldCommitReclaim(estimateReclaim(100_000, 80_000, true), { force: false, cacheCold: true }).reason)
      .toBe('reclaim-above-floor')
  })

  it('★ 绝对地板与冷热无关：回收不到 2k ⇒ 冷也不提交（省不出一次摘要调用的钱）', () => {
    const est = estimateReclaim(100_000, 99_000, true)
    expect(shouldCommitReclaim(est, { force: false, cacheCold: true })).toEqual({
      commit: false,
      reason: 'below-reclaim-floor',
    })
  })
})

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

  it('★ 地板是**闭区间**：恰好等于 ⇒ 提交；差 1 token / 差 0.1 个百分点 ⇒ 拒绝', () => {
    // 恰好等于绝对地板（占比同时刚好过相对地板：2000/40000 = 5%）
    const 绝对 = MIN_RECLAIM_TOKENS / MIN_RECLAIM_RATIO
    expect(shouldCommitReclaim(estimateReclaim(绝对, 绝对 - MIN_RECLAIM_TOKENS, true), { force: false }))
      .toEqual({ commit: true, reason: 'reclaim-above-floor' })
    // 少 1 token（占比仍够 ⇒ 卡的是绝对地板）
    expect(shouldCommitReclaim(estimateReclaim(绝对, 绝对 - (MIN_RECLAIM_TOKENS - 1), true), { force: false }).reason)
      .toBe('below-reclaim-floor')
    // 恰好等于相对地板（绝对量给足）
    const before = 1_000_000
    const 恰好 = Math.ceil(before * MIN_RECLAIM_RATIO)
    expect(shouldCommitReclaim(estimateReclaim(before, before - 恰好, true), { force: false }))
      .toEqual({ commit: true, reason: 'reclaim-above-floor' })
    expect(shouldCommitReclaim(estimateReclaim(before, before - (恰好 - 1), true), { force: false }).reason)
      .toBe('below-reclaim-floor')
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

/** 种一段历史：n 轮 user/assistant（每轮每边 width 字符）。`ts` 可指定（冷热判据要用到间隔）。 */
async function seedAt(log: EventLog, turns: number, width: number, ts: string): Promise<void> {
  let seq = 0
  const push = async (event: Record<string, unknown>): Promise<void> => {
    seq += 1
    await log.append({ sessionId: 's1', seq, ts, ...event } as SessionEvent)
  }
  await push({ type: 'session/created' })
  for (let i = 0; i < turns; i += 1) {
    await push({ type: 'message/user', content: `问${i}:${'u'.repeat(width)}` })
    await push({ type: 'message/assistant', content: [{ type: 'text', text: `答${i}:${'a'.repeat(width)}` }] })
  }
}

/** 既有用例的默认那一段（ts 固定在 2026-09-13 ⇒ 相对「现在」必然是**冷**的）。 */
async function seed(log: EventLog, turns: number, width: number): Promise<void> {
  return seedAt(log, turns, width, '2026-09-13T00:00:00.000Z')
}

describe('compactSession 真的过闸（候选产出之后、历史替换之前）', () => {
  it('★ 回收不够（摘要几乎和原文一样长）⇒ **不落 `compaction/summary`**，如实报告跳过原因', async () => {
    const log = await tempLog()
    await seed(log, 6, 400) // 历史约 5k 字符 ≈ 1.2k token：连绝对地板都够不着
    const before = log.snapshot().length
    const verdict = await compactSession(log, { keepMessages: 1, summary: '摘要'.repeat(400) })
    expect(verdict.committed).toBe(false)
    expect(verdict.reason).toBe('below-reclaim-floor')
    // **口径更新（2026-09-22，工作流② 自审后续「拒绝不可见」）**：以前这条是「**不落任何盘**」，
    // 于是「为什么没压」只在返回值里、产物里一点痕迹都没有。现在拒绝**落一条诊断**
    // （`compaction/reclaim`，`ignorable`），而**历史仍然逐条没动**——那才是这条要保的性质。
    expect(log.snapshot().filter((e) => e.type === 'compaction/summary').length, '历史没被改写').toBe(0)
    expect(log.snapshot().length, '只多了那一条诊断').toBe(before + 1)
    expect(log.snapshot().at(-1)?.type).toBe('compaction/reclaim')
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

  /**
   * 干跑的**等价性**（自审建议）：`compactSession` 用「浅拷贝 + foldEvent」算候选——
   * 那条路径必须与「真把事件折进去」得到同一份投影，否则闸算的不是真提交后的东西。
   * 顺带钉住：干跑不污染活状态；拒绝**只推进一条诊断事件的 seq**（历史与投影不受影响——
   * 口径在 2026-09-22「拒绝不可见」那笔更新过，原话是「不消耗 seq」）。
   */
  it('★ 干跑 ≡ 真折叠：提交后的投影与干跑那一份逐条相同；干跑不污染活状态；拒绝不消耗 seq', async () => {
    const log = await tempLog()
    await seed(log, 40, 400)
    const before = foldToLlmMessages(log.state)
    const 干跑态 = { ...log.state, messages: [...log.state.messages], toolCalls: new Map(log.state.toolCalls) }
    const 候选 = {
      sessionId: 's1',
      seq: log.nextSeq(),
      ts: '2026-09-13T00:00:00.000Z',
      type: 'compaction/summary' as const,
      summary: '短摘要',
      keepMessages: 1,
      shadowedToolCallIds: [],
    }
    const 干跑投影 = foldToLlmMessages(foldEvent(干跑态, 候选 as SessionEvent))
    expect(foldToLlmMessages(log.state), '干跑不污染活状态').toEqual(before)

    const verdict = await compactSession(log, { keepMessages: 1, summary: '短摘要' })
    expect(verdict.committed).toBe(true)
    expect(foldToLlmMessages(log.state), '干跑 == 真提交后的投影').toEqual(干跑投影)

    const log2 = await tempLog()
    await seed(log2, 6, 400)
    const seqBefore = log2.nextSeq()
    expect((await compactSession(log2, { keepMessages: 1, summary: '摘要'.repeat(400) })).committed).toBe(false)
    // **口径更新（同上）**：拒绝现在会推进**一个** seq（那条诊断）；不变的是**历史与投影**。
    // 判据仍钉住原来的用意：拒绝**不扰动会话语义**，下一条事件照样能接上（seq 单调、不跳号）。
    expect(log2.nextSeq(), '拒绝只推进那一条诊断').toBe(seqBefore + 1)
    await expect(
      log2.append({ sessionId: 's1', seq: log2.nextSeq(), ts: '2026-09-13T00:00:00.000Z', type: 'message/user', content: 'x' }),
    ).resolves.toBeUndefined()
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

/**
 * `G1-33` 的收口判据：冷热守卫**在接线上是活的**。
 *
 * 纯函数那一层（`prefixCacheCold` / `shouldCommitReclaim`）早有判据，而**生产路径是否真把
 * 「距上一条 assistant 的间隔」算出来喂进闸**一直没人钉 —— 这条接线断掉的表现是**静默**的：
 * 一切照旧跑，只是「冷 ⇒ 只守绝对地板」那一支永远不再被走到（旧图/旧会话反而更常被拒）。
 * 判据的做法是**同一份历史只换 ts**：冷 ⇒ 提交并如实说是靠冷过的；热 ⇒ 守相对地板、历史原样不动。
 */
describe('★ 冷热守卫的接线（G1-33）：间隔从日志算出来，真喂进闸', () => {
  /** 一次回收：过**绝对**地板（≥2k token）、低于**相对**地板（<5%）——正是冷热那一支管的形态。 */
  const 种出过绝对低于相对的历史 = async (log: EventLog, ts: string): Promise<void> => {
    await seedAt(log, 240, 450, ts) // ≈ 218k 字符 ≈ 54k token
    // 保留窗口贴着历史尾 ⇒ 只推出 20 条消息（≈2.3k token）⇒ 占比 ≈4%
  }

  it('★ 前缀**已冷**（末条 assistant 早于 5min 窗）⇒ 低于相对地板也提交，且判决明说是「靠缓存已冷」过的', async () => {
    const log = await tempLog()
    await 种出过绝对低于相对的历史(log, '2026-09-13T00:00:00.000Z')
    const verdict = await compactSession(log, { keepMessages: 460, summary: '短摘要' })
    const ev = log.snapshot()
      .filter((e): e is Extract<SessionEvent, { type: 'compaction/reclaim' }> => e.type === 'compaction/reclaim')
      .at(-1)
    expect(ev, '裁决要留痕').toBeDefined()
    expect(ev!.reclaimedTokens, '这条要落在「过绝对地板」那一档').toBeGreaterThanOrEqual(MIN_RECLAIM_TOKENS)
    expect(ev!.reclaimRatio, '这条要落在「低于相对地板」那一档（不然测不到冷热支）').toBeLessThan(MIN_RECLAIM_RATIO)
    expect(verdict.committed, '冷 ⇒ 前缀反正要重建，回收量小也是纯收益').toBe(true)
    expect(verdict.reason, '不许冒充「回收够多」：如实说是靠冷过的').toBe('reclaim-cache-cold')
  })

  it('★ **同一份历史**、前缀还热（末条 assistant 就在刚才）⇒ 守相对地板、拒；历史逐条不动', async () => {
    const log = await tempLog()
    await 种出过绝对低于相对的历史(log, new Date().toISOString())
    const before = log.snapshot().length
    const verdict = await compactSession(log, { keepMessages: 460, summary: '短摘要' })
    expect(verdict.committed, '热前缀：占比不够就是「花钱买负收益」').toBe(false)
    expect(verdict.reason).toBe('below-reclaim-floor')
    expect(log.snapshot().some((e) => e.type === 'compaction/summary'), '历史没被改写').toBe(false)
    expect(log.snapshot().length, '只多了那一条裁决诊断').toBe(before + 1)
  })
})
