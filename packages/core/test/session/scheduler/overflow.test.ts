import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import { Scheduler, type Step } from '../../../src/session/scheduler/scheduler.ts'
import {
  compactStep,
  detectOverflowStep,
} from '../../../src/session/scheduler/steps/overflow.ts'

/** overflow 恢复 step（spec/scheduler.md 决策 3/4：ctx 注入信号驱动，非 if 硬编码）。 */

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

  it('ctx.overflow 触发 → compact → 回 request（游标回归，request 执行两次）', async () => {
    const log = await EventLog.create(await tempFile())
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
  })
})
