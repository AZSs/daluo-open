import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../../src/session/event-log.ts'
import {
  activeGoal,
  createCompletionGuardStep,
  describeGoalIncomplete,
  goalUnconfirmed,
  DEFAULT_COMPLETION_NUDGES,
} from '../../../src/session/scheduler/steps/completion-guard.ts'
import type { Goal } from '../../../src/session/event/schema.ts'

/**
 * 显式完成契约（spec/a2-plan-goal.md A2b）。
 *
 * 要锁死的性质：①无目标/已表态/计划中 → 放行（不设契约、不产生额外 LLM 往返）；
 * ②有活跃目标 → 文本出口不算完成，提醒并回归 request；③提醒有上限，超限**如实结束**
 * （不谎报完成——runner 据同一判据补 stopReason）。
 */

const dirs: string[] = []
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-completion-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一条含 session/created（+可选 goal/planMode）的日志。 */
async function makeLog(opts: { goal?: Goal; planMode?: boolean } = {}): Promise<EventLog> {
  const log = await EventLog.create(await tempFile())
  const base = (seq: number) => ({ sessionId: 's1', seq, ts: '2026-09-12T00:00:00.000Z' })
  await log.append({ ...base(1), type: 'session/created' })
  let seq = 2
  if (opts.goal) {
    const g = opts.goal
    await log.append({
      ...base(seq++),
      type: 'goal/set',
      goalId: g.goalId,
      objective: g.objective,
      status: g.status,
      ...(g.criteria ? { criteria: g.criteria } : {}),
    })
  }
  if (opts.planMode) await log.append({ ...base(seq), type: 'plan/mode', active: true })
  return log
}

/** 纠正消息（[system 纠正] 前缀的 user 事件）条数。 */
function correctionCount(log: EventLog): number {
  return log.snapshot().filter((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]')).length
}

describe('goalUnconfirmed / activeGoal（判据：step 与 runner 共用）', () => {
  it('无目标 → 不构成未确认完成（问答/闲聊不受影响）', () => {
    expect(goalUnconfirmed(undefined, false)).toBe(false)
    expect(activeGoal(undefined)).toBeUndefined()
  })

  it('active → 未确认完成；completed/blocked 视为已显式表态', () => {
    const active: Goal = { goalId: 'g1', objective: '修 bug', status: 'active' }
    expect(goalUnconfirmed(active, false)).toBe(true)
    expect(activeGoal(active)).toBe(active)
    expect(goalUnconfirmed({ ...active, status: 'completed' }, false)).toBe(false)
    expect(goalUnconfirmed({ ...active, status: 'blocked' }, false)).toBe(false)
  })

  it('计划模式中不算未确认完成（计划中本就还没进入执行）', () => {
    const active: Goal = { goalId: 'g1', objective: '修 bug', status: 'active' }
    expect(goalUnconfirmed(active, true)).toBe(false)
  })
})

describe('completion-guard step', () => {
  it('无目标 → end（no-goal），不产生纠正消息', async () => {
    const log = await makeLog()
    const step = createCompletionGuardStep()
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'no-goal' })
    expect(correctionCount(log)).toBe(0)
  })

  it('目标已 completed / blocked → end（放行，不提醒）', async () => {
    for (const status of ['completed', 'blocked'] as const) {
      const log = await makeLog({ goal: { goalId: 'g1', objective: '修 bug', status } })
      expect(await createCompletionGuardStep().run({}, log)).toEqual({ next: 'end', reason: `goal-${status}` })
      expect(correctionCount(log)).toBe(0)
    }
  })

  it('计划模式 + 活跃目标 → end（goal-active-planning），不提醒', async () => {
    const log = await makeLog({ goal: { goalId: 'g1', objective: '修 bug', status: 'active' }, planMode: true })
    expect(await createCompletionGuardStep().run({}, log)).toEqual({ next: 'end', reason: 'goal-active-planning' })
    expect(correctionCount(log)).toBe(0)
  })

  it('★ 活跃目标 → 回归 request + append 纠正消息（点名目标与两种显式表态）', async () => {
    const log = await makeLog({ goal: { goalId: 'g1', objective: '实现 divide', status: 'active' } })
    const step = createCompletionGuardStep()
    expect(await step.run({}, log)).toEqual({ next: 'request', reason: 'goal-incomplete-nudged-1' })
    expect(correctionCount(log)).toBe(1)
    const nudged = log.snapshot().find((e) => e.type === 'message/user')
    expect(nudged?.type === 'message/user' ? nudged.content : '').toContain('实现 divide')
    expect(nudged?.type === 'message/user' ? nudged.content : '').toContain('status=completed')
    expect(nudged?.type === 'message/user' ? nudged.content : '').toContain('status=blocked')
  })

  it('★ 提醒有上限：超限如实 end（goal-incomplete-abandoned），不无限回环', async () => {
    const log = await makeLog({ goal: { goalId: 'g1', objective: '修 bug', status: 'active' } })
    const step = createCompletionGuardStep()
    for (let i = 1; i <= DEFAULT_COMPLETION_NUDGES; i++) {
      expect(await step.run({}, log)).toMatchObject({ next: 'request', reason: `goal-incomplete-nudged-${i}` })
    }
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'goal-incomplete-abandoned' })
    expect(correctionCount(log)).toBe(DEFAULT_COMPLETION_NUDGES) // 放弃后不再追加
  })

  it('maxNudges=0 → 一次都不提醒（直接如实收尾）', async () => {
    const log = await makeLog({ goal: { goalId: 'g1', objective: '修 bug', status: 'active' } })
    const step = createCompletionGuardStep({ maxNudges: 0 })
    expect(await step.run({}, log)).toEqual({ next: 'end', reason: 'goal-incomplete-abandoned' })
    expect(correctionCount(log)).toBe(0)
  })

  it('next 可配（默认 request）——回退目标不是硬编码', async () => {
    const log = await makeLog({ goal: { goalId: 'g1', objective: '修 bug', status: 'active' } })
    const step = createCompletionGuardStep({ next: 'custom' })
    expect(await step.run({}, log)).toMatchObject({ next: 'custom' })
  })
})

describe('describeGoalIncomplete（未确认完成时写进返回文本的说明）', () => {
  it('点名目标 + 说明两种显式表态 + 明确「完成未被确认」', () => {
    const text = describeGoalIncomplete({ goalId: 'g1', objective: '实现 divide', status: 'active' })
    expect(text).toContain('实现 divide')
    expect(text).toContain('完成未被确认')
    expect(text).toContain('status=completed')
    expect(text).toContain('status=blocked')
  })
})
