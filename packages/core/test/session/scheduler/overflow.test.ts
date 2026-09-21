import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import { Scheduler, type Step, type StepContext } from '../../../src/session/scheduler/scheduler.ts'
import {
  compactStep,
  detectOverflowStep,
  describeCompactionStop,
} from '../../../src/session/scheduler/steps/overflow.ts'

/** overflow 恢复 step（spec/scheduler.md 决策 3/4）：detect-overflow 读 ctx 信号；compact step 跑真 compactSession（演进，需 sessionId）。 */

const dirs: string[] = []
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-of-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/**
 * 有 session 的日志（append session/created + 一段**真够长**的历史）。
 *
 * **为什么要种子历史**（G1-32 reclaim 闸）：compact step 现在要过闸——候选必须证明
 * 「回收 > 重建热前缀的成本」，小历史折叠了也不省（摘要加回来反而更长）⇒ 会被闸拦下。
 * 用一条 `user` 当夹具的旧写法是在测「压缩无条件发生」，那正是本笔要废掉的行为。
 */
async function sessionLog(): Promise<EventLog> {
  const log = await EventLog.create(await tempFile())
  await log.append({ sessionId: 's1', seq: 1, ts: new Date().toISOString(), type: 'session/created' })
  let seq = 2
  for (let i = 0; i < 30; i += 1) {
    await log.append({ sessionId: 's1', seq, ts: new Date().toISOString(), type: 'message/user', content: `第${i}轮：${'u'.repeat(600)}` })
    seq += 1
    await log.append({
      sessionId: 's1', seq, ts: new Date().toISOString(), type: 'message/assistant',
      content: [{ type: 'text', text: `答${i}：${'a'.repeat(600)}` }],
    })
    seq += 1
  }
  await log.append({ sessionId: 's1', seq, ts: new Date().toISOString(), type: 'message/user', content: '目标：做个工具' })
  return log
}

describe('overflow step（注入信号）', () => {
  it('ctx 无 overflow → detect-overflow 直达 tool-dispatch', async () => {
    const log = await EventLog.create(await tempFile())
    const order: string[] = []

    const done: Step = {
      id: 'tool-dispatch',
      run: async () => {
        order.push('tool-dispatch')
        return { next: 'end' }
      },
    }
    const detect = detectOverflowStep()

    const sched = new Scheduler([detect, done], 'detect-overflow')
    await sched.run(log) // 无 overflow ctx
    expect(order).toEqual(['tool-dispatch'])
  })

  it('ctx.overflow 触发 → compact（真跑）→ 回 request（游标回归，request 执行两次）', async () => {
    const log = await sessionLog() // compact step 现在真 compactSession，需 sessionId
    let requests = 0

    const request: Step = {
      id: 'request',
      run: async () => {
        requests += 1
        // 首次回 detect-overflow（触发 overflow）→ compact → 回归 request；
        // 第二次 request 结束。断言 requests===2 即证回归发生。
        return requests === 2 ? { next: 'end' } : { next: 'detect-overflow' }
      },
    }
    const detect = detectOverflowStep({ nextOnOverflow: 'compact' })
    const compact = compactStep({ next: 'request' })

    const sched = new Scheduler([request, detect, compact], 'request')
    await sched.run(log, { overflow: { triggered: true } })

    expect(requests).toBe(2) // compact 回归后 request 又跑了一次
    // compact step 真跑：日志含 compaction/summary
    expect(log.snapshot().some((e) => e.type === 'compaction/summary')).toBe(true)
  })
})

describe('compact step（真实 compaction 引擎）', () => {
  it('有 session → 真 append compaction/summary 且 next=request', async () => {
    const log = await sessionLog()
    const step = compactStep()
    const out = await step.run({}, log)
    expect(out.next).toBe('request')
    expect(out.reason).toBe('compacted-1')
    expect(log.snapshot().some((e) => e.type === 'compaction/summary')).toBe(true)
  })

  it('无 sessionId → compactSession 拒绝（/日志无 sessionId/）', async () => {
    const log = await EventLog.create(await tempFile())
    const step = compactStep()
    await expect(step.run({}, log)).rejects.toThrow(/日志无 sessionId/)
  })

  it('compact 后重置自动记忆去重/预算（镜像 request-step 预算压缩路径）', async () => {
    const log = await sessionLog()
    const step = compactStep()
    const ms = { injected: new Set(['k1', 'k2']), used: 2 }
    await step.run({ memorySession: ms }, log)
    expect(ms.injected.size).toBe(0)
    expect(ms.used).toBe(0)
  })

  /**
   * ★ 裁决必须被消费（G1-32 自审 S1）：`compactSession` 现在会过 reclaim 闸，**可能什么都没压**
   * ——此前 compactStep 丢掉返回值、无条件 `compacted += 1`，于是「压不动」被报成「已连续压缩 3 次」，
   * 而日志里 `compaction/summary` **0 条**：文案与事实相反，判据（`runner-overflow` 的恒溢出那条）
   * 还在为这句假话背书。
   */
  it('★ 压缩被闸拒绝 ⇒ 如实停（不计入「已压缩 N 次」、不谎报、日志无压缩事件）', async () => {
    // 极小历史（1 条 user）：折叠成 [摘要]+保留窗口 只会**更长** ⇒ 无条件 reject（连 force 都不提交）
    const log = await EventLog.create(await tempFile())
    await log.append({ sessionId: 's1', seq: 1, ts: new Date().toISOString(), type: 'session/created' })
    await log.append({ sessionId: 's1', seq: 2, ts: new Date().toISOString(), type: 'message/user', content: '短' })

    const step = compactStep()
    const ctx: StepContext = {}
    const out = await step.run(ctx, log)
    expect(out.next, '压不动就别再回 request 原样重发') .toBe('end')
    expect(out.reason).toBe('compaction-ineffective')
    expect(ctx.compactionStop).toMatchObject({ attempts: 0 })
    expect(log.snapshot().some((e) => e.type === 'compaction/summary'), '一条压缩事件都没有').toBe(false)
    // 终止文案不许说「已连续压缩 N 次」（那是没发生的事）
    const text = describeCompactionStop(ctx.compactionStop!)
    expect(text).not.toContain('已连续压缩 1 次')
    expect(text, '要说清「压不动」而不是「压了 3 次」').toContain('回收不足')
  })

  it('★ 熔断：超过 maxCompactions → 优雅停（end + ctx.compactionStop），不再 throw', async () => {
    const log = await sessionLog()
    const step = compactStep({ maxCompactions: 3 })
    const ctx: StepContext = {}
    // 3 次压缩成功（keep 8 → 4 → 2，minKeep 下限恰好可达）
    expect((await step.run(ctx, log)).reason).toBe('compacted-1')
    expect((await step.run(ctx, log)).reason).toBe('compacted-2')
    expect((await step.run(ctx, log)).reason).toBe('compacted-3')
    // 第 4 次 → 熔断：end（不是 throw）+ 置 ctx.compactionStop 供 runner 生成 stopReason
    const out = await step.run(ctx, log)
    expect(out).toEqual({ next: 'end', reason: 'compaction-failed' })
    expect(ctx.compactionStop).toEqual({ attempts: 3 })
  })

  it('★ 默认熔断阈值 = 3（对齐 claudecode/codex/sirius 的 3 次）', async () => {
    const log = await sessionLog()
    const step = compactStep()
    const ctx: StepContext = {}
    expect((await step.run(ctx, log)).reason).toBe('compacted-1')
    expect((await step.run(ctx, log)).reason).toBe('compacted-2')
    expect((await step.run(ctx, log)).reason).toBe('compacted-3')
    expect((await step.run(ctx, log)).next).toBe('end') // 第 4 次才熔断
  })

  it('keepMessages 逐次减半（ctx.compactBudget.keepMessages 优先）+ minKeep 下限', async () => {
    const log = await sessionLog()
    const step = compactStep({ maxCompactions: 3 })
    const ctx = { compactBudget: { keepMessages: 8 } }
    await step.run(ctx, log)
    await step.run(ctx, log)
    await step.run(ctx, log)
    const keeps = log
      .snapshot()
      .filter((e) => e.type === 'compaction/summary')
      .map((e) => (e.type === 'compaction/summary' ? e.keepMessages : undefined))
    expect(keeps).toEqual([8, 4, 2])

    // minKeepMessages 下限（默认 2 → 3）
    const log2 = await sessionLog()
    const step2 = compactStep({ maxCompactions: 3, minKeepMessages: 3 })
    const ctx2 = { compactBudget: { keepMessages: 8 } }
    await step2.run(ctx2, log2)
    await step2.run(ctx2, log2)
    await step2.run(ctx2, log2)
    const keeps2 = log2
      .snapshot()
      .filter((e) => e.type === 'compaction/summary')
      .map((e) => (e.type === 'compaction/summary' ? e.keepMessages : undefined))
    expect(keeps2).toEqual([8, 4, 3])
  })
})
