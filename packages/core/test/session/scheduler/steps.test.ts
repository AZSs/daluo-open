import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import { Scheduler, type Step } from '../../../src/session/scheduler/scheduler.ts'
import {
  detectTextLoop,
  extractTextRuns,
} from '../../../src/session/scheduler/steps/text-loop.ts'
import type { SessionEvent } from '../../../src/session/event/schema.ts'

/** steps 组合场景：detect 命中 → recover → 游标回归 → 二次 detect 未命中 → end。 */

const dirs: string[] = []
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-steps-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** append 一条 assistant 文本（seq 自动续）。 */
async function appendAssistantText(log: EventLog, text: string): Promise<void> {
  const event: SessionEvent = {
    sessionId: 's1',
    seq: log.snapshot().length + 1,
    ts: '2026-09-07T00:00:00.000Z',
    type: 'message/assistant',
    content: [{ type: 'text', text }],
  }
  await log.append(event)
}

describe('detect-text-loop 读真实 EventLog', () => {
  it('日志含连续重复 → detectTextLoop(extractTextRuns(state)) 命中', async () => {
    const log = await EventLog.create(await tempFile())
    await log.append({
      sessionId: 's1',
      seq: 1,
      ts: '2026-09-07T00:00:00.000Z',
      type: 'session/created',
    })
    for (let i = 0; i < 3; i++) await appendAssistantText(log, '我建议先写个工具')
    await appendAssistantText(log, '这次不同了')

    const runs = extractTextRuns(log.state.messages)
    expect(detectTextLoop(runs, 3)).toBe(false) // 尾部 3 条含不同文本 → 未命中

    const log2 = await EventLog.create(await tempFile())
    await log2.append({
      sessionId: 's1',
      seq: 1,
      ts: '2026-09-07T00:00:00.000Z',
      type: 'session/created',
    })
    for (let i = 0; i < 3; i++) await appendAssistantText(log2, '我建议先写个工具')

    const runs2 = extractTextRuns(log2.state.messages)
    expect(detectTextLoop(runs2, 3)).toBe(true) // 连续 3 条重复 → 命中
  })
})

describe('steps 组合：命中 → recover → 游标回归 → 未命中 → end', () => {
  it('detect 首次命中回 recover，recover 回 request，二次 detect 未命中结束', async () => {
    const log = await EventLog.create(await tempFile())
    await log.append({
      sessionId: 's1',
      seq: 1,
      ts: '2026-09-07T00:00:00.000Z',
      type: 'session/created',
    })
    // 预置连续 3 条重复，让首次 detect 命中
    for (let i = 0; i < 3; i++) await appendAssistantText(log, '我建议先写个工具')

    const order: string[] = []

    const request: Step = {
      id: 'request',
      run: async (_ctx, l) => {
        order.push('request')
        await appendAssistantText(l, '恢复后的新回复') // 打破重复
        return { next: 'detect' }
      },
    }

    const detect: Step = {
      id: 'detect',
      run: async (_ctx, l) => {
        order.push('detect')
        const hit = detectTextLoop(extractTextRuns(l.state.messages), 3)
        return hit ? { next: 'recover', reason: 'text-loop' } : { next: 'end' }
      },
    }

    const recover: Step = {
      id: 'recover',
      run: async () => {
        order.push('recover')
        return { next: 'request' } // 游标回归
      },
    }

    const sched = new Scheduler([request, detect, recover], 'detect')
    await sched.run(log)

    // 游标回归可验证：detect(首次,命中) → recover → request(append新回复) → detect(未命中) → end
    expect(order).toEqual(['detect', 'recover', 'request', 'detect'])
    // recover 追加了恢复行为（此处以 append 新回复演示）后 log 尾部不再重复
    expect(log.snapshot()).toHaveLength(5) // created + 3 重复 + 恢复后 1 新回复
  })
})
