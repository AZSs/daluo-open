import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { compactSession } from '../../src/session/compaction.ts'
import {
  MIN_RECLAIM_TOKENS,
  reclaimCooldown,
  RECLAIM_COOLDOWN_GROWTH_TOKENS,
} from '../../src/session/reclaim-gate.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 拒绝后的**跨轮冷却**（`spec/compaction.md` 演进；工作流② 自审后续「拒绝无跨轮冷却」）。
 *
 * **缺陷对象**：闸拒了之后下一轮还会再试，而摘要那次 LLM 调用是**在闸之前**付的
 * （候选要先产出才能估回收量）⇒ 每轮白烧一次（实测 4 轮 3 次）。
 * 判据的核心是**钱**：第二次调用**一个摘要函数都不该被调**。
 */

const SID = 's1'
const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cd-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

async function makeLog(): Promise<EventLog> {
  const log = await EventLog.create(await tempLogFile())
  await log.append({ sessionId: SID, seq: log.nextSeq(), ts: '2026-09-07T00:00:00.000Z', type: 'session/created' } as SessionEvent)
  return log
}

/** 种历史（`filler` 控规模）。 */
async function seed(log: EventLog, rounds: number, filler: number): Promise<void> {
  let seq = log.nextSeq()
  for (let i = 0; i < rounds; i += 1) {
    await log.append({ sessionId: SID, seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: `问${i}:${'u'.repeat(filler)}` } as SessionEvent)
    seq += 1
    await log.append({
      sessionId: SID, seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
      content: [{ type: 'text', text: `答${i}:${'a'.repeat(filler)}` }],
    } as SessionEvent)
    seq += 1
  }
}

const 裁决事件 = (log: EventLog): Extract<SessionEvent, { type: 'compaction/reclaim' }>[] =>
  log.snapshot().filter((e): e is Extract<SessionEvent, { type: 'compaction/reclaim' }> => e.type === 'compaction/reclaim')

describe('reclaimCooldown（纯函数）', () => {
  it('★ 上次**拒绝** ⇒ 冷却到「又长了一层绝对地板」；越过门槛就放行', () => {
    const last = { committed: false, beforeTokens: 10_000, seq: 42 }
    expect(reclaimCooldown({ last, currentTokens: 10_000 }).cooling, '没长 ⇒ 冷却').toBe(true)
    expect(reclaimCooldown({ last, currentTokens: 11_999 }).cooling).toBe(true)
    expect(reclaimCooldown({ last, currentTokens: 12_000 }).cooling, '正好到门槛 ⇒ 放行').toBe(false)
    const 冷却中 = reclaimCooldown({ last, currentTokens: 10_500 })
    expect(冷却中.cooling === true ? 冷却中.untilTokens : 0).toBe(10_000 + RECLAIM_COOLDOWN_GROWTH_TOKENS)
    expect(冷却中.cooling === true ? 冷却中.sinceSeq : 0).toBe(42)
  })

  it('★ 上次**提交** ⇒ 不冷却；没有上一次 ⇒ 不冷却', () => {
    expect(reclaimCooldown({ last: { committed: true, beforeTokens: 10_000, seq: 1 }, currentTokens: 10_000 }).cooling).toBe(false)
    expect(reclaimCooldown({ last: undefined, currentTokens: 1 }).cooling).toBe(false)
  })

  it('★ `force`（紧急恢复）**绕过**冷却——替代方案是 API 直接失败', () => {
    const last = { committed: false, beforeTokens: 10_000, seq: 1 }
    expect(reclaimCooldown({ last, currentTokens: 10_000, force: true }).cooling).toBe(false)
  })

  it('门槛可注入（判据用小值；缺省 = 绝对地板）', () => {
    const last = { committed: false, beforeTokens: 100, seq: 1 }
    expect(reclaimCooldown({ last, currentTokens: 139, growthTokens: 40 }).cooling, '差一点 ⇒ 仍冷却').toBe(true)
    expect(reclaimCooldown({ last, currentTokens: 140, growthTokens: 40 }).cooling, '正好到门槛 ⇒ 放行').toBe(false)
    expect(RECLAIM_COOLDOWN_GROWTH_TOKENS).toBe(MIN_RECLAIM_TOKENS)
  })
})

describe('★ 端到端：冷却**真的省掉**那次摘要调用（工作流② 自审后续）', () => {
  it('★ 第一次拒绝后，第二次连摘要函数都不调（省钱是这条的全部意义）', async () => {
    const log = await makeLog()
    await seed(log, 6, 400) // 历史很小 ⇒ 必拒（below-reclaim-floor）
    const summarize = vi.fn(async () => '短摘要')

    const 一 = await compactSession(log, { keepMessages: 1, summarize })
    expect(一.committed).toBe(false)
    expect(summarize).toHaveBeenCalledTimes(1)

    // 同一份历史（没长）再来一次：**不该再付钱**
    const 二 = await compactSession(log, { keepMessages: 1, summarize })
    expect(二.committed).toBe(false)
    expect(二.reason).toBe('cooling-down')
    expect(summarize, '冷却期间一个摘要调用都不该发生').toHaveBeenCalledTimes(1)

    // 冷却这件事本身也留痕（可解释：还要长到多少才值得再试）
    const evs = 裁决事件(log)
    expect(evs.length).toBe(2)
    expect(evs[1]!.reason).toBe('cooling-down')
    expect(evs[1]!.coolingUntilTokens).toBe(evs[0]!.beforeTokens + MIN_RECLAIM_TOKENS)
  })

  it('★ 历史真的长过门槛 ⇒ 放行再试（冷却不是「永远不试」）', async () => {
    const log = await makeLog()
    await seed(log, 6, 400)
    const summarize = vi.fn(async () => '短摘要')
    await compactSession(log, { keepMessages: 1, summarize })
    // 用**极小门槛**模拟「历史已经长了一层地板」（判据不靠真种 2k token 的历史）
    await seed(log, 2, 400)
    const 三 = await compactSession(log, { keepMessages: 1, summarize, cooldownGrowthTokens: 1 })
    expect(三.reason, '越过门槛 ⇒ 真的再试一次').not.toBe('cooling-down')
    expect(summarize).toHaveBeenCalledTimes(2)
  })

  it('★ force 通道在冷却期间照样试（紧急恢复不该被冷却挡住）', async () => {
    const log = await makeLog()
    await seed(log, 6, 400)
    const summarize = vi.fn(async () => '短摘要')
    await compactSession(log, { keepMessages: 1, summarize })
    const forced = await compactSession(log, { keepMessages: 1, summarize, force: true })
    expect(forced.reason).not.toBe('cooling-down')
    expect(summarize).toHaveBeenCalledTimes(2)
  })
})
