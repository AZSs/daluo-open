import { describe, expect, it, vi } from 'vitest'

import {
  BUDGET_TIME_WARNING_RATIO,
  budgetOutputFields,
  createBudgetGuardStep,
  sessionBudgetFromEnv,
  verifyBudgetFromEnv,
  type BudgetState,
} from '../src/agent/budget.ts'
import type { Step, StepContext } from '../src/session/scheduler/scheduler.ts'

/**
 * **时长预算的可观测性**（`spec/budget-duration-observability.md`，2026-12-02，下游审查清单 #6）：
 * `maxDurationMs` 是回合边界判据不是闹钟——旋钮名要说清「预算」，停止时回报实际耗时与超限，快到时预警一次。
 * 这里是 core 那一半（纯函数 + 守卫 step）；HTTP 面与 CLI 面各有自己的判据。
 */

const 假日志 = {} as unknown as Parameters<Step['run']>[1] // 守卫 step 不碰日志

function state(over: Partial<BudgetState> = {}): BudgetState {
  return { limits: { maxTurns: 200, maxDurationMs: 1000 }, turns: 0, tokens: 0, startedAt: Date.now() - 850, ...over }
}

describe('时长预算的可观测性（core，spec/budget-duration-observability.md）', () => {
  it('[AC-1] ★ 主会话时长预算：新名与旧名同效；两个都设且不同 ⇒ 抛错点名两个旋钮；相同 ⇒ 照常', () => {
    expect(sessionBudgetFromEnv({ DALUO_SESSION_DURATION_BUDGET_MINUTES: '5' }).maxDurationMs).toBe(300_000)
    expect(sessionBudgetFromEnv({ DALUO_SESSION_MAX_MINUTES: '5' }).maxDurationMs).toBe(300_000)
    expect(sessionBudgetFromEnv({ DALUO_SESSION_DURATION_BUDGET_MINUTES: '5', DALUO_SESSION_MAX_MINUTES: '5' }).maxDurationMs).toBe(300_000)
    expect(() => sessionBudgetFromEnv({ DALUO_SESSION_DURATION_BUDGET_MINUTES: '5', DALUO_SESSION_MAX_MINUTES: '7' }))
      .toThrow(/DALUO_SESSION_DURATION_BUDGET_MINUTES/)
    expect(() => sessionBudgetFromEnv({ DALUO_SESSION_DURATION_BUDGET_MINUTES: '5', DALUO_SESSION_MAX_MINUTES: '7' }))
      .toThrow(/DALUO_SESSION_MAX_MINUTES/)
    expect(() => sessionBudgetFromEnv({ DALUO_SESSION_DURATION_BUDGET_MINUTES: 'x' })).toThrow(/DALUO_SESSION_DURATION_BUDGET_MINUTES/)
    // 不设 = 不限（与改动前一致）
    expect(sessionBudgetFromEnv({}).maxDurationMs).toBeUndefined()
  })

  it('[AC-2] ★ budget-time 停止：输出带 budgetMs / elapsedMs（≥ 上限）/ budgetOverrunMs（= elapsedMs − budgetMs）', () => {
    const f = budgetOutputFields(state({ startedAt: Date.now() - 1500 }), 'budget-time')
    expect(f.budgetMs).toBe(1000)
    expect(f.elapsedMs).toBeGreaterThanOrEqual(1000)
    expect(f.budgetOverrunMs).toBe(f.elapsedMs! - 1000)
  })

  it('[AC-3] ★ 正常结束（非预算停）：带 elapsedMs 与 budgetMs，不带 budgetOverrunMs', () => {
    for (const reason of [undefined, 'budget-turns']) {
      const f = budgetOutputFields(state(), reason)
      expect(f.elapsedMs).toBeGreaterThanOrEqual(0)
      expect(f.budgetMs).toBe(1000)
      expect('budgetOverrunMs' in f, String(reason)).toBe(false)
    }
  })

  it('[AC-4] ★ 预警恰好一次：已用 ≥ 80% 且未超 ⇒ onBudgetWarning 一次（limitMs / elapsedMs / remainingMs / threshold 0.8）；之后不再；没设时长预算 ⇒ 永不', async () => {
    const onWarning = vi.fn()
    const step = createBudgetGuardStep({ onWarning })
    const ctx = { budgetState: state() } as unknown as StepContext // 已用 850ms ≥ 800
    expect(await step.run(ctx, 假日志)).toEqual({ next: 'request' })
    expect(onWarning).toHaveBeenCalledTimes(1)
    const w = onWarning.mock.calls[0]![0] as { limitMs: number; elapsedMs: number; remainingMs: number; threshold: number }
    expect(w).toMatchObject({ limitMs: 1000, threshold: BUDGET_TIME_WARNING_RATIO })
    expect(w.threshold).toBe(0.8)
    expect(w.elapsedMs).toBeGreaterThanOrEqual(800)
    expect(w.remainingMs).toBe(Math.max(0, 1000 - w.elapsedMs))
    // 同一个 run 的后续边界：不再触发
    expect(await step.run(ctx, 假日志)).toEqual({ next: 'request' })
    expect(onWarning).toHaveBeenCalledTimes(1)
    // 超限那一步：走 end，不再多报一次预警
    expect(await step.run({ budgetState: state({ startedAt: Date.now() - 1500 }) } as unknown as StepContext, 假日志)).toEqual({ next: 'end', reason: 'budget-time' })
    expect(onWarning).toHaveBeenCalledTimes(1)
    // 没到 80%：不触发
    const 早 = vi.fn()
    await createBudgetGuardStep({ onWarning: 早 }).run({ budgetState: state({ startedAt: Date.now() - 100 }) } as unknown as StepContext, 假日志)
    expect(早).not.toHaveBeenCalled()
    // 没设时长预算：永不触发；没给回调：照常工作
    const 无 = vi.fn()
    const 无时限 = { budgetState: state({ limits: { maxTurns: 200 }, startedAt: Date.now() - 10_000 }) } as unknown as StepContext
    await createBudgetGuardStep({ onWarning: 无 }).run(无时限, 假日志)
    await createBudgetGuardStep().run(ctx, 假日志)
    expect(无).not.toHaveBeenCalled()
  })

  it('[AC-8] ★ 验证者时长预算：新名与旧名同效；两个都设且不同 ⇒ 抛错点名两个旋钮', () => {
    expect(verifyBudgetFromEnv({ DALUO_VERIFY_DURATION_BUDGET_MINUTES: '30' }).maxDurationMs).toBe(1_800_000)
    expect(verifyBudgetFromEnv({ DALUO_VERIFY_MAX_MINUTES: '30' }).maxDurationMs).toBe(1_800_000)
    expect(() => verifyBudgetFromEnv({ DALUO_VERIFY_DURATION_BUDGET_MINUTES: '30', DALUO_VERIFY_MAX_MINUTES: '5' }))
      .toThrow(/DALUO_VERIFY_DURATION_BUDGET_MINUTES/)
    expect(() => verifyBudgetFromEnv({ DALUO_VERIFY_DURATION_BUDGET_MINUTES: '30', DALUO_VERIFY_MAX_MINUTES: '5' }))
      .toThrow(/DALUO_VERIFY_MAX_MINUTES/)
    expect(verifyBudgetFromEnv({}).maxDurationMs).toBe(600_000) // 缺省 10 分钟不变
  })

  it('[AC-9] ★ 没设时长预算：输出里没有 budgetMs / budgetOverrunMs（不写 0），elapsedMs 仍给出', () => {
    const f = budgetOutputFields(state({ limits: { maxTurns: 200 }, startedAt: Date.now() - 300 }), 'budget-time')
    expect(f.elapsedMs).toBeGreaterThanOrEqual(300)
    expect('budgetMs' in f).toBe(false)
    expect('budgetOverrunMs' in f).toBe(false)
    expect(budgetOutputFields(undefined)).toEqual({})
  })
})
