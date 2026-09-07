import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Scheduler, type Step, type StepOutcome } from '../../../src/session/scheduler/scheduler.ts'
import { EventLog } from '../../../src/session/event-log.ts'

/** 声明式 steps 调度器 v1 — outcome 驱动游标（spec: spec/scheduler.md）。 */

const dirs: string[] = []
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-sched-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function recordingStep(id: string, order: string[], outcome: StepOutcome): Step {
  return {
    id,
    run: async () => {
      order.push(id)
      return outcome
    },
  }
}

describe('Scheduler.run 推进机制', () => {
  it('注册 steps + initial → run 逐 step 推进到 end', async () => {
    const order: string[] = []
    const log = {} as EventLog
    const sched = new Scheduler(
      [
        recordingStep('a', order, { next: 'b' }),
        recordingStep('b', order, { next: 'c' }),
        recordingStep('c', order, { next: 'end' }),
      ],
      'a',
    )

    const result = await sched.run(log)
    expect(order).toEqual(['a', 'b', 'c'])
    expect(result.endedAt).toBe('c')
  })

  it('单 step 直接 end', async () => {
    const order: string[] = []
    const log = {} as EventLog
    const sched = new Scheduler([recordingStep('only', order, { next: 'end' })], 'only')

    const result = await sched.run(log)
    expect(order).toEqual(['only'])
    expect(result.endedAt).toBe('only')
  })

  it('step 可动态注册（register 后可用）', async () => {
    const order: string[] = []
    const log = {} as EventLog
    const sched = new Scheduler([recordingStep('a', order, { next: 'b' })], 'a')
    sched.register(recordingStep('b', order, { next: 'end' }))

    await sched.run(log)
    expect(order).toEqual(['a', 'b'])
  })

  it('游标回归：a→b→a→end（循环=游标回归，非 for 计数）', async () => {
    const order: string[] = []
    const log = {} as EventLog
    let backToA = false
    const sched = new Scheduler(
      [
        {
          id: 'a',
          run: async () => {
            order.push('a')
            // 第二次进 a 时结束；否则回 b（模拟 textLoop 恢复后再请求的游标回归）
            if (backToA) return { next: 'end' }
            return { next: 'b' }
          },
        },
        {
          id: 'b',
          run: async () => {
            order.push('b')
            backToA = true
            return { next: 'a' }
          },
        },
      ],
      'a',
    )

    const result = await sched.run(log)
    expect(order).toEqual(['a', 'b', 'a'])
    expect(result.endedAt).toBe('a')
    expect(result.steps).toBe(3)
  })

  it('outcome 指向未注册 step → throw', async () => {
    const log = {} as EventLog
    const sched = new Scheduler([recordingStep('a', [], { next: 'missing' })], 'a')
    await expect(sched.run(log)).rejects.toThrow(/未注册/)
  })

  it('注册重复 step id → throw', async () => {
    const sched = new Scheduler([recordingStep('a', [], { next: 'end' })], 'a')
    expect(() => sched.register(recordingStep('a', [], { next: 'end' }))).toThrow(/已注册/)
  })

  it('初始 step 未注册 → 构造 throw', () => {
    expect(() => new Scheduler([], 'nope')).toThrow(/未注册/)
  })

  it('死循环护栏：step 永不 end → 超限 throw', async () => {
    const log = {} as EventLog
    const sched = new Scheduler([recordingStep('loop', [], { next: 'loop' })], 'loop')
    await expect(sched.run(log)).rejects.toThrow(/死循环/)
  })
})

describe('steps 组合（含 EventLog 事件驱动）', () => {
  it('step 可经 EventLog append 事件（run 后 log.snapshot 反映）', async () => {
    const log = await EventLog.create(await tempFile())

    const step: Step = {
      id: 'seed',
      run: async (_ctx, l) => {
        await l.append({
          sessionId: 's1',
          seq: 1,
          ts: '2026-09-07T00:00:00.000Z',
          type: 'session/created',
        })
        return { next: 'end' }
      },
    }
    const sched = new Scheduler([step], 'seed')
    await sched.run(log)
    expect(log.snapshot()).toHaveLength(1)
    expect(log.state.sessionId).toBe('s1')
  })
})
