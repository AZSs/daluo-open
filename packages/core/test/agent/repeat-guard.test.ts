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
  DEFAULT_CLASS_STOP,
  DEFAULT_REPEAT_STOP_THRESHOLD,
  GOAL_CLASS_STOP,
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

/** 同工具、**参数每轮都不同** → exact 链每轮重置，但 class 链持续增长（决策 9 的射程）。 */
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

/** 两个工具**交替**、参数也每次都变 → exact 链与 class 链双双重置（真正的「零误伤」对照）。 */
function alternatingToolsForeverLlm(): { llm: LlmClient; calls: () => number } {
  let n = 0
  const fetchMock = vi.fn(async () => {
    n += 1
    const name = n % 2 === 0 ? 'stub_action' : 'stub_other'
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: `第 ${n} 轮`,
          tool_calls: [{ id: `c-${n}`, type: 'function', function: { name, arguments: `{"x":${n}}` } }],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), calls: () => n }
}

const stubOther: Tool = { ...stubAction, name: 'stub_other' }

/** shell 型 stub（class 档只对 shell 计数，决策 9.1）：命令 program 固定 → 同类链增长。 */
const stubShell: Tool = {
  name: 'stub_shell',
  readOnly: false,
  shell: true,
  description: 'shell stub',
  parameters: { type: 'object', properties: { command: { type: 'string' } }, required: [] },
  async run() { return { kind: 'success', output: 'ok' } },
}

/** 同 program（node）、参数各不相同的 shell 调用永远重复 —— class 档的射程。 */
function shellSameProgramForeverLlm(): { llm: LlmClient; calls: () => number } {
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
          tool_calls: [{
            id: `c-${n}`,
            type: 'function',
            function: { name: 'stub_shell', arguments: JSON.stringify({ command: `node test${n}.mjs` }) },
          }],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), calls: () => n }
}

/** 只读探索（非 shell）：变参连调**不该**被 class 档拦（真跑 13 连 grep 的回归）。 */
function readExploreForeverLlm(): { llm: LlmClient; calls: () => number } {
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
          tool_calls: [{
            id: `c-${n}`,
            type: 'function',
            function: { name: 'stub_read', arguments: JSON.stringify({ path: `/f${n}.ts` }) },
          }],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), calls: () => n }
}

const stubReadOnly: Tool = {
  name: 'stub_read',
  readOnly: true,
  description: 'read-only stub',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: [] },
  async run() { return { kind: 'success', output: 'ok' } },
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

  it('链长达到熔断档 → 走向 end + 置 repeatStop（含 kind/工具名/次数/阈值）', async () => {
    const ctx = { repeatTracker: withStreak(DEFAULT_REPEAT_STOP_THRESHOLD) } as Parameters<ReturnType<typeof createRepeatGuardStep>['run']>[0]
    const out = await createRepeatGuardStep().run(ctx, {} as EventLog)
    expect(out.next).toBe('end')
    expect(out.reason).toBe('repeat-loop-abandoned')
    expect(ctx.repeatStop).toEqual({
      kind: 'exact',
      toolName: 'stub_action',
      count: DEFAULT_REPEAT_STOP_THRESHOLD,
      stopAt: DEFAULT_REPEAT_STOP_THRESHOLD,
    })
    expect(REPEAT_GUARD_STEP_ID).toBe('repeat-guard')
  })

  it('★ class 档（shell 同 program 变参）达 classStop → end + kind=class（含 className）', async () => {
    const t = new RepeatCallTracker()
    for (let i = 0; i < DEFAULT_CLASS_STOP; i++) {
      t.observe('stub_shell', { command: `node test${i}.mjs` }, { shell: true }) // 参数各不相同，program 相同
    }
    const ctx = { repeatTracker: t } as Parameters<ReturnType<typeof createRepeatGuardStep>['run']>[0]
    const out = await createRepeatGuardStep().run(ctx, {} as EventLog)
    expect(out.next).toBe('end')
    expect(ctx.repeatStop).toEqual({
      kind: 'class',
      className: 'stub_shell:node',
      toolName: 'stub_shell',
      count: DEFAULT_CLASS_STOP,
      stopAt: DEFAULT_CLASS_STOP,
    })
  })

  it('★ 决策 9.1：非 shell 变参连调 30 次 → class 档**不**熔断（只读探索是进展，不是打转）', async () => {
    const t = new RepeatCallTracker()
    for (let i = 0; i < 30; i++) t.observe('stub_read', { path: `/f${i}.ts` })
    const ctx = { repeatTracker: t } as Parameters<ReturnType<typeof createRepeatGuardStep>['run']>[0]
    const out = await createRepeatGuardStep().run(ctx, {} as EventLog)
    expect(out.next).toBe('budget-guard') // 直通，不停
    expect(ctx.repeatStop).toBeUndefined()
  })

  it('★ class 档在**活跃目标**下放宽（classStopGoal）：20 次不停，24 次才停', async () => {
    const goalLog = { state: { goal: { status: 'active' } } } as unknown as EventLog
    const at20 = new RepeatCallTracker()
    for (let i = 0; i < 20; i++) at20.observe('stub_shell', { command: `node test${i}.mjs` }, { shell: true })
    const ctx20 = { repeatTracker: at20 } as Parameters<ReturnType<typeof createRepeatGuardStep>['run']>[0]
    expect((await createRepeatGuardStep({ next: 'denial-guard' }).run(ctx20, goalLog)).next).toBe('denial-guard')
    expect(ctx20.repeatStop).toBeUndefined()

    const at24 = new RepeatCallTracker()
    for (let i = 0; i < GOAL_CLASS_STOP; i++) at24.observe('stub_shell', { command: `node test${i}.mjs` }, { shell: true })
    const ctx24 = { repeatTracker: at24 } as Parameters<ReturnType<typeof createRepeatGuardStep>['run']>[0]
    expect((await createRepeatGuardStep().run(ctx24, goalLog)).next).toBe('end')
    expect(ctx24.repeatStop?.stopAt).toBe(GOAL_CLASS_STOP)
  })

  it('精确档**不**随目标放宽（完全相同参数 12 次无论有无目标都停）', async () => {
    const goalLog = { state: { goal: { status: 'active' } } } as unknown as EventLog
    const t = new RepeatCallTracker()
    for (let i = 0; i < DEFAULT_REPEAT_STOP_THRESHOLD; i++) t.observe('stub_action', { x: 1 })
    const ctx = { repeatTracker: t } as Parameters<ReturnType<typeof createRepeatGuardStep>['run']>[0]
    const out = await createRepeatGuardStep().run(ctx, goalLog)
    expect(out.next).toBe('end')
    expect(ctx.repeatStop?.kind).toBe('exact')
  })

  it('非法 stopAt / classStopAt（<2 / 非整数）→ 构造时 fail loud', () => {
    expect(() => createRepeatGuardStep({ stopAt: 1 })).toThrow(/stopAt/)
    expect(() => createRepeatGuardStep({ stopAt: 2.5 })).toThrow(/stopAt/)
    expect(() => createRepeatGuardStep({ classStopAt: 1 })).toThrow(/classStopAt/)
    expect(() => createRepeatGuardStep({ classStopAtGoal: 2.5 })).toThrow(/classStopAtGoal/)
  })

  it('两档同到 → 报 exact（更具体、更可解释）', async () => {
    const t = new RepeatCallTracker()
    for (let i = 0; i < DEFAULT_REPEAT_STOP_THRESHOLD; i++) t.observe('stub_action', { x: 1 })
    const ctx = { repeatTracker: t } as Parameters<ReturnType<typeof createRepeatGuardStep>['run']>[0]
    await createRepeatGuardStep().run(ctx, {} as EventLog)
    expect(ctx.repeatStop?.kind).toBe('exact')
  })
})

describe('describeRepeatStop', () => {
  it('exact 说明点名工具 + 连续次数 + 阈值（调用方/用户看得懂为什么停）', () => {
    const text = describeRepeatStop({ kind: 'exact', toolName: 'stub_action', count: 12, stopAt: 12 })
    expect(text).toContain('stub_action')
    expect(text).toContain('12')
    expect(text).toMatch(/无进展|死循环/)
  })

  it('class 说明点名**类**（同工具变参也能看懂）', () => {
    const text = describeRepeatStop({ kind: 'class', className: 'bash:rm', toolName: 'bash', count: 16, stopAt: 16 })
    expect(text).toContain('bash:rm')
    expect(text).toContain('16')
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

  it('★ class 档：同工具**变参**永远重复 + 无预算 → repeat-loop（kind=class），停在 class 档附近', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm, calls } = shellSameProgramForeverLlm()
    const result = await new AgentRunner().run({
      prompt: '一直干',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [stubShell],
    })
    expect(result.stopReason).toBe('repeat-loop')
    expect(result.reply).toContain('stub_shell:node') // 说明里点名工具与类
    expect(calls()).toBeLessThanOrEqual(DEFAULT_CLASS_STOP + 1)
    await decision.fiber.dispose()
  }, 60_000)

  it('★ 决策 9.1 回归：只读变参探索（真跑 59 连 grep 的形态）→ 不被 repeat 拦，由预算兜', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm, calls } = readExploreForeverLlm()
    const result = await new AgentRunner().run({
      prompt: '探索仓库',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [stubReadOnly],
      budget: { maxTurns: 25 }, // 25 > exactStop 12、> classStop 16：若闸误开就会先停
    })
    expect(result.stopReason).toBe('budget-turns') // 真被预算停，不是被 repeat 误停
    expect(calls()).toBe(25)
    await decision.fiber.dispose()
  }, 60_000)

  it('零误伤：两个工具交替 + 参数每次不同 → 两档都不触发，由预算兜住', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm } = alternatingToolsForeverLlm()
    const result = await new AgentRunner().run({
      prompt: '一直干',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [stubAction, stubOther],
      budget: { maxTurns: 20 },
    })
    expect(result.stopReason).toBe('budget-turns')
    expect(result.reply).toContain('已达运行预算')
    await decision.fiber.dispose()
  }, 60_000)

  it('★ 活跃目标下 class 档放宽：同工具变参 20 次不停（预算兜），无目标则 16 次就停', async () => {
    // 无目标对照（也即**目标模式缺省关的普通会话**）：20 次变参 → class 档 16 先到 → repeat-loop
    const plain = await tempLogFile()
    const d1 = new Context()
    const r1 = await new AgentRunner().run({
      prompt: '一直干', sessionId: 's1', logFile: plain, llm: shellSameProgramForeverLlm().llm,
      decision: d1, tools: [stubShell], budget: { maxTurns: 20 },
    })
    expect(r1.stopReason).toBe('repeat-loop')
    await d1.fiber.dispose()

    // 活跃目标：阈值放宽到 24 → 20 次不到线，由预算停在 21
    const goalLogFile = await tempLogFile()
    const d2 = new Context()
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      const isGoal = n === 1
      const body = isGoal
        ? { name: 'goal', arguments: JSON.stringify({ operation: 'create', objective: '把 x 做完' }) }
        : { name: 'stub_shell', arguments: JSON.stringify({ command: `node test${n}.mjs` }) }
      return new Response(JSON.stringify({
        choices: [{
          index: 0, finish_reason: 'tool_calls',
          message: { role: 'assistant', content: `第 ${n} 轮`, tool_calls: [{ id: `c-${n}`, type: 'function', function: body }] },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const r2 = await new AgentRunner().run({
      prompt: '一直干', sessionId: 's2', logFile: goalLogFile, decision: d2, tools: [stubShell],
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      budget: { maxTurns: 21 },
      // 目标模式开：`goal` 工具才在（2026-09-16 起缺省关）。**放宽的前提是会话里真有活跃目标**——
      // 现在目标只能由模型/用户建立（不再从 prompt 代建），所以对照与实验的差别就是「有没有建目标」。
      requireGoalCompletion: true,
    })
    expect(r2.stopReason).toBe('budget-turns') // 20 次类重复没触发熔断（goal 放宽生效）
    await d2.fiber.dispose()
  }, 60_000)

  it('★ 产品缺省预算（maxTurns 200）下打转也不崩：步数护栏必须高于业务闸（此前 250 轮撞 1000 步抛错）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    // 用「两工具交替」构造**任何熔断都不该管**的打转 → 只有预算能停它（这才验到步数护栏序）
    const { llm, calls } = alternatingToolsForeverLlm()
    const result = await new AgentRunner().run({
      prompt: '一直干',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [stubAction, stubOther],
      budget: { ...DEFAULT_SESSION_BUDGET },
    })
    expect(result.stopReason).toBe('budget-turns')
    expect(calls()).toBe(DEFAULT_SESSION_BUDGET.maxTurns)
    await decision.fiber.dispose()
  }, 120_000)
})

/**
 * 等待语义的 E2E（2026-10-22，GitHub issue #1；`spec/repeat-reminder.md` 决策 10）。
 *
 * 与上一组的**唯一**差别是 stub 自报 `unchanged: true`：同工具、同参数、永远重复，
 * 一次都不该熔断。对照组（不自报）就停在阈值上——所以这条判据测的是「自报」这一件事。
 */
describe('runner E2E：等待语义不被重复门误杀（issue #1）', () => {
  const 等待stub: Tool = {
    ...stubAction,
    name: 'stub_action',
    async run() { return { kind: 'success', output: 'still running', unchanged: true as const } },
  }

  it('★ 同参永远重复但每次都自报在等 → 不被 repeat 拦，由预算兜（对照：不自报则 repeat-loop）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm, calls } = sameCallForeverLlm()
    const result = await new AgentRunner().run({
      prompt: '等部署完成',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [等待stub],
      // 20 > exactStop 12：若等待豁免没生效，第 12 次就会被熔断
      budget: { maxTurns: 20 },
    })
    expect(result.stopReason, '等待该由预算收尾，不是被重复门掐').toBe('budget-turns')
    expect(calls()).toBe(20)
    await decision.fiber.dispose()
  }, 60_000)

  it('★ unchanged 要真的落到事件上（不挂在会被结果预算换掉的 output 里）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm } = sameCallForeverLlm()
    await new AgentRunner().run({
      prompt: '等部署完成',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [等待stub],
      budget: { maxTurns: 3 },
    })
    const log = await EventLog.restore(logFile)
    const 结果 = log.snapshot().filter((e) => e.type === 'tool/result')
    expect(结果.length).toBeGreaterThan(0)
    expect(结果.every((e) => (e as { unchanged?: boolean }).unchanged === true)).toBe(true)
    await decision.fiber.dispose()
  }, 60_000)
})
