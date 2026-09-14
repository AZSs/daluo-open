import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import type { Tool } from '../../src/agent/tool.ts'
import {
  DEFAULT_REPEAT_STOP_THRESHOLD,
  RepeatCallTracker,
  describeRepeatStop,
} from '../../src/agent/repeat-reminder.ts'
import { REPEAT_GUARD_STEP_ID, createRepeatGuardStep } from '../../src/session/scheduler/steps/repeat-guard.ts'
import { DEFAULT_SESSION_BUDGET } from '../../src/agent/budget.ts'

/**
 * 重复调用**熔断**（spec/repeat-reminder.md 决策「advisory → 有界熔断」）。
 *
 * 背景事故（2026-09-14 实测复现）：mock LLM 永远回同一个 tool_call + 工具集只有 1 个
 * 非只读 stub + 无预算 → LLM 被调 **250 次**后 `Scheduler: 超过 1000 步仍未结束` **抛异常**，
 * 整个 run 崩掉（调用方拿不到 stopReason）。三条旧防线都不在这：repeat-reminder 只提醒不否决、
 * denial-guard 数的是策略拒绝、budget-guard 要装配 budget 才生效。
 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-repeat-guard-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const stubAction: Tool = {
  name: 'stub_action',
  readOnly: false,
  description: 'non-readonly stub',
  parameters: { type: 'object', properties: { x: { type: 'number' } }, required: [] },
  async run() {
    return { kind: 'success', output: 'ok' }
  },
}

/** 永远返回**同一个** tool_call（同工具 + 同参数）——即事故场景。 */
function sameCallForeverLlm(): { llm: LlmClient; calls: () => number } {
  let n = 0
  const fetchMock = vi.fn(async () => {
    n += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: `第 ${n} 轮`,
          tool_calls: [{ id: `c-${n}`, type: 'function', function: { name: 'stub_action', arguments: '{"x":1}' } }],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), calls: () => n }
}

/** 参数每轮都不同 → 链每轮重置（模拟「不是完全相同重复」的打转）。 */
function varyingCallForeverLlm(): { llm: LlmClient; calls: () => number } {
  let n = 0
  const fetchMock = vi.fn(async () => {
    n += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: `第 ${n} 轮`,
          tool_calls: [{ id: `c-${n}`, type: 'function', function: { name: 'stub_action', arguments: `{"x":${n}}` } }],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), calls: () => n }
}

describe('RepeatCallTracker 链长度（熔断判据的输入）', () => {
  it('连续相同调用 → 链长递增；换参数/换工具 → 重置', () => {
    const t = new RepeatCallTracker()
    expect(t.lastChain()).toBeUndefined()
    t.observe('stub_action', { x: 1 })
    t.observe('stub_action', { x: 1 })
    expect(t.lastChain()).toEqual({ toolName: 'stub_action', count: 2 })
    t.observe('stub_action', { x: 2 })
    expect(t.lastChain()).toEqual({ toolName: 'stub_action', count: 1 })
    t.observe('other', { x: 2 })
    expect(t.lastChain()).toEqual({ toolName: 'other', count: 1 })
  })
})

describe('repeat-guard step（原则③：分支是 Step 不是 if）', () => {
  const withStreak = (count: number): RepeatCallTracker => {
    const t = new RepeatCallTracker()
    for (let i = 0; i < count; i++) t.observe('stub_action', { x: 1 })
    return t
  }

  it('无 tracker / 链长未到熔断档 → 直通（不置 repeatStop）', async () => {
    const ctx = {} as Parameters<ReturnType<typeof createRepeatGuardStep>['run']>[0]
    expect((await createRepeatGuardStep({ next: 'denial-guard' }).run(ctx, {} as EventLog)).next).toBe('denial-guard')

    const ctx2 = { repeatTracker: withStreak(DEFAULT_REPEAT_STOP_THRESHOLD - 1) } as typeof ctx
    const out = await createRepeatGuardStep({ next: 'denial-guard' }).run(ctx2, {} as EventLog)
    expect(out.next).toBe('denial-guard')
    expect(ctx2.repeatStop).toBeUndefined()
  })

  it('链长达到熔断档 → 走向 end + 置 repeatStop（含工具名/次数/阈值）', async () => {
    const ctx = { repeatTracker: withStreak(DEFAULT_REPEAT_STOP_THRESHOLD) } as Parameters<ReturnType<typeof createRepeatGuardStep>['run']>[0]
    const out = await createRepeatGuardStep().run(ctx, {} as EventLog)
    expect(out.next).toBe('end')
    expect(out.reason).toBe('repeat-loop-abandoned')
    expect(ctx.repeatStop).toEqual({ toolName: 'stub_action', count: DEFAULT_REPEAT_STOP_THRESHOLD, stopAt: DEFAULT_REPEAT_STOP_THRESHOLD })
    expect(REPEAT_GUARD_STEP_ID).toBe('repeat-guard')
  })

  it('非法 stopAt（<2 / 非整数）→ 构造时 fail loud', () => {
    expect(() => createRepeatGuardStep({ stopAt: 1 })).toThrow(/stopAt/)
    expect(() => createRepeatGuardStep({ stopAt: 2.5 })).toThrow(/stopAt/)
  })
})

describe('describeRepeatStop', () => {
  it('说明点名工具 + 连续次数 + 阈值（调用方/用户看得懂为什么停）', () => {
    const text = describeRepeatStop({ toolName: 'stub_action', count: 12, stopAt: 12 })
    expect(text).toContain('stub_action')
    expect(text).toContain('12')
    expect(text).toMatch(/无进展|死循环/)
  })
})

describe('runner E2E：无进展打转优雅收尾（事故场景回归）', () => {
  it('★ 同一工具同参数永远重复 + 无预算 → 不抛异常，repeat-loop 优雅停（此前 250 次后 Scheduler 抛错）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm, calls } = sameCallForeverLlm()
    const result = await new AgentRunner().run({
      prompt: '一直干',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [stubAction],
    })
    // 优雅收尾：有结构化 stopReason + 返回文本写明原因
    expect(result.stopReason).toBe('repeat-loop')
    expect(result.reply).toContain('stub_action')
    expect(result.reply).toContain(String(DEFAULT_REPEAT_STOP_THRESHOLD))
    // 真停住了：LLM 调用次数被熔断在阈值附近（不再是 250）
    expect(calls()).toBeLessThanOrEqual(DEFAULT_REPEAT_STOP_THRESHOLD + 1)
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().filter((e) => e.type === 'message/assistant').length).toBeLessThanOrEqual(
      DEFAULT_REPEAT_STOP_THRESHOLD + 1,
    )
    await decision.fiber.dispose()
  }, 60_000)

  it('参数每轮不同（不是完全相同重复）→ 熔断不误开；由预算兜住', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm } = varyingCallForeverLlm()
    const result = await new AgentRunner().run({
      prompt: '一直干',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [stubAction],
      budget: { maxTurns: 5 },
    })
    expect(result.stopReason).toBe('budget-turns')
    expect(result.reply).toContain('已达运行预算')
    await decision.fiber.dispose()
  }, 60_000)

  it('★ 产品缺省预算（maxTurns 200）下打转也不崩：步数护栏必须高于业务闸（此前 250 轮撞 1000 步抛错）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm, calls } = varyingCallForeverLlm()
    const result = await new AgentRunner().run({
      prompt: '一直干',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [stubAction],
      budget: { ...DEFAULT_SESSION_BUDGET },
    })
    expect(result.stopReason).toBe('budget-turns')
    expect(calls()).toBe(DEFAULT_SESSION_BUDGET.maxTurns)
    await decision.fiber.dispose()
  }, 120_000)
})
