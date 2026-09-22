import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { foldSession } from '../../src/session/fold.ts'
import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { compactSession } from '../../src/session/compaction.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * reclaim 闸的**裁决出口**（`spec/compaction.md` 演进；工作流② 自审后续「拒绝不可见」）。
 *
 * **缺陷对象**：闸算出了 `committed / reason / estimate`，但**生产路径只用了 `committed`**
 * （`request-step.ts` 的 `if (!verdict.committed) break`）⇒ 产物里根本看不出
 * 「这次为什么没压、差点多少」——而闸的主张正是「回收不够就不值得炸热前缀」，
 * 那就必须留下**判断的痕迹**（闸偏宽/偏严、拒绝的跨轮代价也要吃这个数据）。
 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-rc-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

/** 种一段**够长**的历史（否则闸永远拒，测不出「提交」那一半）。 */
async function seed(log: EventLog, rounds: number, filler = 400): Promise<void> {
  let seq = log.nextSeq()
  for (let i = 0; i < rounds; i += 1) {
    await log.append({ sessionId: SID, seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: `问题${i}` } as SessionEvent)
    seq += 1
    await log.append({
      sessionId: SID, seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
      content: [{ type: 'text', text: 'x'.repeat(filler) }],
    } as SessionEvent)
    seq += 1
  }
}

/** 首事件之前 `log.state.sessionId` 还是 undefined（真实流程由 CLI 在首事件里给），判据用字面量。 */
const SID = 's1'

async function makeLog(): Promise<EventLog> {
  const log = await EventLog.create(await tempLogFile())
  await log.append({ sessionId: SID, seq: log.nextSeq(), ts: '2026-09-07T00:00:00.000Z', type: 'session/created' } as SessionEvent)
  return log
}

/** 取日志里的裁决事件（0 或 1 条）。 */
function reclaimEvents(log: EventLog): Extract<SessionEvent, { type: 'compaction/reclaim' }>[] {
  return log.snapshot().filter((e): e is Extract<SessionEvent, { type: 'compaction/reclaim' }> => e.type === 'compaction/reclaim')
}

describe('★ reclaim 闸的裁决出口（工作流② 自审后续）', () => {
  it('★ **拒绝**也要留痕：事件带 reason 与 estimate 全部数字（「为什么没压」看得见）', async () => {
    const log = await makeLog()
    // 历史很短 ⇒ 折叠省不下多少 ⇒ 闸必拒（below-reclaim-floor）
    await seed(log, 2, 20)
    const verdict = await compactSession(log, { keepMessages: 1 })
    expect(verdict.committed).toBe(false)

    const [ev] = reclaimEvents(log)
    expect(ev, '拒绝必须有裁决事件').toBeDefined()
    expect(ev!.committed).toBe(false)
    expect(ev!.reason).toBe(verdict.reason)
    expect(ev!.beforeTokens).toBe(verdict.estimate.beforeTokens)
    expect(ev!.afterTokens).toBe(verdict.estimate.afterTokens)
    expect(ev!.reclaimedTokens).toBe(verdict.estimate.reclaimedTokens)
    expect(ev!.changed).toBe(verdict.estimate.changed)
    // **信封本身也要判**：`ignorable: true` 是**跨版本**读的契约（旧版 harness 读到它要跳过，
    // 而不是拒解释整份日志）——fold 那条判据抓不到这个（fold 对本类型本来就是显式 no-op）。
    expect(ev!.ignorable, '诊断事件必须带 ignorable 信封').toBe(true)
  })

  it('★ **提交**也留痕（同一个事件类型，`committed: true` 区分），且数字与裁决一致', async () => {
    const log = await makeLog()
    await seed(log, 40, 400)
    const verdict = await compactSession(log, { keepMessages: 4 })
    expect(verdict.committed, '够长的历史该过闸').toBe(true)

    const [ev] = reclaimEvents(log)
    expect(ev?.committed).toBe(true)
    expect(ev?.reason).toBe('reclaim-above-floor')
    expect(ev?.reclaimedTokens).toBe(verdict.estimate.reclaimedTokens)
    expect(ev!.reclaimedTokens).toBeGreaterThan(0)
  })

  it('★ `force` 通道也如实记原因（`forced`——紧急时放过任何确实变小的候选）', async () => {
    const log = await makeLog()
    await seed(log, 2, 20)
    const verdict = await compactSession(log, { keepMessages: 1, force: true })
    expect(reclaimEvents(log)[0]?.reason).toBe(verdict.reason)
    expect(['forced', 'no-reclaim', 'unchanged']).toContain(verdict.reason)
  })

  it('★ 纯诊断：不进 fold 投影、不改会话消息（模型看不见它）', async () => {
    const log = await makeLog()
    await seed(log, 2, 20)
    const before = foldToLlmMessages(log.state)
    await compactSession(log, { keepMessages: 1 })

    expect(reclaimEvents(log).length).toBe(1)
    // fold 里显式 no-op（本事件带 ignorable；状态逐字段不变）
    const after = foldSession(log.snapshot())
    expect(after.messages.length).toBe(log.state.messages.length)
    expect(foldToLlmMessages(after)).toEqual(foldToLlmMessages(log.state))
    expect(before.length, '拒绝就没动历史').toBe(log.state.messages.length)
  })

  it('★ 记事件**不改变行为**：committed / reason 与只有闸时一模一样', async () => {
    const log = await makeLog()
    await seed(log, 40, 400)
    const committed = await compactSession(log, { keepMessages: 4 })
    expect(committed.committed).toBe(true)
    expect(committed.reason).toBe('reclaim-above-floor')
    // 提交路径上 `compaction/summary` 仍是**唯一**动历史的那个事件
    const types = log.snapshot().map((e) => e.type)
    expect(types.filter((t) => t === 'compaction/summary').length).toBe(1)
    expect(types.filter((t) => t === 'compaction/reclaim').length).toBe(1)
  })
})
