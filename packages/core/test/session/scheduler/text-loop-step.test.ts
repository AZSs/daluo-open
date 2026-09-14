import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import { detectTextLoopStep } from '../../../src/session/scheduler/steps/detect-text-loop.ts'
import { recoverTextLoopStep } from '../../../src/session/scheduler/steps/recover-text-loop.ts'

/**
 * textLoop 两个 step 的直测（spec/scheduler.md 演进：接真实主链后不再只是「机制就位」）。
 * 检测断言读**真实 EventLog**——step 的判据来自 fold 态，不是注入的模拟值。
 */

const dirs: string[] = []
async function tempLog(): Promise<EventLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-text-loop-step-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'session/created' })
  return log
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** append 一条 assistant 文本（seq 自动续）。 */
async function appendAssistantText(log: EventLog, text: string): Promise<void> {
  await log.append({
    sessionId: 's1',
    seq: log.snapshot().length + 1,
    ts: '2026-09-14T00:00:00.000Z',
    type: 'message/assistant',
    content: [{ type: 'text', text }],
  })
}

describe('detect-text-loop step', () => {
  it('尾部连续 3 段相同 → 回 recover-text-loop', async () => {
    const log = await tempLog()
    for (let i = 0; i < 3; i++) await appendAssistantText(log, '我已经把改动完成了')
    const outcome = await detectTextLoopStep().run({}, log)
    expect(outcome).toMatchObject({ next: 'recover-text-loop', reason: 'text-loop' })
  })

  it('尾部文本各异 → 走 nextOnMiss（缺省 completion-guard：文本出口的下一道闸）', async () => {
    const log = await tempLog()
    await appendAssistantText(log, '第一轮：先读文件')
    await appendAssistantText(log, '第二轮：改了实现')
    await appendAssistantText(log, '第三轮：跑测试验证')
    expect(await detectTextLoopStep().run({}, log)).toEqual({ next: 'completion-guard' })
  })

  it('装配方给 nextOnMiss 时按装配走（未装完成契约 → end）', async () => {
    const log = await tempLog()
    await appendAssistantText(log, '改了实现')
    const step = detectTextLoopStep({ nextOnMiss: 'end' })
    expect(await step.run({}, log)).toEqual({ next: 'end' })
  })
})

describe('recover-text-loop step', () => {
  it('命中后 append [system 纠正] 并回 request（游标回归）', async () => {
    const log = await tempLog()
    const outcome = await recoverTextLoopStep().run({}, log)
    expect(outcome).toEqual({ next: 'request', reason: 'text-loop-recovered-1' })
    const user = log.snapshot().filter((e) => e.type === 'message/user')
    expect(user).toHaveLength(1)
    expect((user[0] as { content: string }).content).toContain('[system 纠正]')
  })

  it('恢复超过上限 → 放弃自愈 end（防 detect→recover→request 无限回环）', async () => {
    const log = await tempLog()
    const step = recoverTextLoopStep({ maxRecoveries: 2 })
    expect(await step.run({}, log)).toMatchObject({ next: 'request' })
    expect(await step.run({}, log)).toMatchObject({ next: 'request' })
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'text-loop-abandoned' })
    // 超限那次不再 append 纠正（不再打扰模型）
    expect(log.snapshot().filter((e) => e.type === 'message/user')).toHaveLength(2)
  })
})
