import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import type { Tool } from '../../src/agent/tool.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'
import {
  DEFAULT_PLAN_KICK_TURNS,
  DEFAULT_PLAN_MAX_TURNS,
  DEFAULT_PLAN_NUDGE_TURNS,
  describePlanStop,
  planTurnsSinceEnter,
  createPlanGuardStep,
} from '../../src/session/scheduler/steps/plan-guard.ts'

/**
 * plan 模式**收敛压力**（spec/plan-mode.md 演进节）。
 *
 * 真跑事故（2026-09-14，opencode 6095 文件仓库）：模型**第 3 轮就自主 enter_plan_mode**、
 * 护栏也对（写类调用 0 次），但 60 轮预算烧完**一次 exit_plan_mode 都没调**——计划没产出，
 * 60 轮 assistant 文本 **0 段**。根因：所有「该收尾了」的压力都在**文本出口**，纯 tool-call
 * 循环永远走不到那儿（与 f028d16 修的「只调工具的 run 所有结束闸都够不着」同一个根）。
 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-planguard-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const ev = (o: Record<string, unknown>): SessionEvent => ({ sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', ...o } as unknown as SessionEvent)
const assistant = () => ev({ type: 'message/assistant', content: [] })
const enter = () => ev({ type: 'plan/mode', active: true })
const exit = () => ev({ type: 'plan/mode', active: false })

describe('planTurnsSinceEnter（纯逻辑：从事件序列算计划轮数）', () => {
  it('plan 未激活 → 0（不看事件）', () => {
    expect(planTurnsSinceEnter([enter(), assistant(), assistant()], false)).toBe(0)
  })

  it('从未 enter → 0（防误停：定不了就不计）', () => {
    expect(planTurnsSinceEnter([assistant(), assistant()], true)).toBe(0)
  })

  it('只数**最近一次 enter 之后**的 assistant（exit 后归零，再次 enter 重新计）', () => {
    const events = [
      enter(), assistant(), assistant(), // 进入后 2 轮
      exit(), assistant(), // 退出后的轮次不计
      enter(), assistant(), assistant(), assistant(), // 再次进入后 3 轮
    ]
    expect(planTurnsSinceEnter(events, true)).toBe(3)
  })
})

describe('describePlanStop', () => {
  it('说明点名「未收敛 + 未提交计划」与具体轮数上限', () => {
    const t = describePlanStop({ turns: 20, maxTurns: 20 })
    expect(t).toContain('未收敛')
    expect(t).toContain('20')
  })
})

/** 只读 stub（非 shell）——模拟真跑里 59 次 grep 那种探索型调用。 */
const stubRead: Tool = {
  name: 'stub_read',
  readOnly: true,
  description: 'read-only exploration stub',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: [] },
  async run() { return { kind: 'success', output: 'ok' } },
}

/** 第 1 轮进 plan，之后**永远只读探索**（永不 exit）——事故场景。 */
function planForeverLlm(): { llm: LlmClient; calls: () => number } {
  let n = 0
  const fetchMock = vi.fn(async () => {
    n += 1
    const first = n === 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: `c-${n}`,
            type: 'function',
            function: first
              ? { name: 'enter_plan_mode', arguments: '{}' }
              : { name: 'stub_read', arguments: JSON.stringify({ path: `/f${n}.ts` }) },
          }],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), calls: () => n }
}

describe('runner E2E：计划模式收敛（事故回归）', () => {
  it('★ 进 plan 后无限只读探索 → 两档提醒 + 到 20 轮优雅停（plan-unconverged），不再烧到预算', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm, calls } = planForeverLlm()
    const result = await new AgentRunner().run({
      prompt: '探索这个仓库并给出实施计划',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [stubRead],
      budget: { maxTurns: 60 }, // 上限远高于 plan 档：证明停的是 plan-guard 而不是预算
    })
    expect(result.stopReason).toBe('plan-unconverged')
    expect(result.reply).toContain('未收敛')
    // 20 个**计划轮**就停（不是 60 烧到预算）：进入那轮（第 1 轮）的 assistant 在 enter 事件之前，
    // 故不计入 → 停在第 21 次请求
    expect(calls()).toBe(DEFAULT_PLAN_MAX_TURNS + 1)
    const log = await EventLog.restore(logFile)
    const corrections = log.snapshot().filter((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]'))
    // 8、14 两条提醒 + 16 的 kick 说明（kick 是有意加的第二层机制，spec/plan-mode.md 演进节）
    expect(corrections).toHaveLength(DEFAULT_PLAN_NUDGE_TURNS.length + 1)
    expect(String((corrections[0] as { content: string }).content)).toContain('exit_plan_mode')
    expect(log.state.planMode).toBe(true) // 确实没提交计划（guard 不替它 exit）
    await decision.fiber.dispose()
  }, 90_000)

  it('对照：进 plan 后按时 exit → 收尾为 plan-submitted、无提醒（零误伤）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let n = 0
    const fetchMock = vi.fn(async () => {
      n += 1
      const body = n === 1
        ? { name: 'enter_plan_mode', arguments: '{}' }
        : n <= 4
          ? { name: 'stub_read', arguments: JSON.stringify({ path: `/f${n}.ts` }) }
          : n === 5
            ? { name: 'exit_plan_mode', arguments: JSON.stringify({ plan: '改 A、再改 B，跑测试验证' }) }
            : null
      return new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: body ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: body ? null : '计划已提交：改 A、再改 B，跑测试验证。',
            ...(body ? { tool_calls: [{ id: `c-${n}`, type: 'function', function: body }] } : {}),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const result = await new AgentRunner().run({
      prompt: '探索并给出计划，然后收尾',
      sessionId: 's1',
      logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
      tools: [stubRead],
      budget: { maxTurns: 60 },
      planOnly: true, // 「只要计划」才收尾（spec/plan-mode.md 演进节：非 planOnly 只结束计划阶段、继续实现）
    })
    // 交了计划 → run 正常收尾（`plan-submitted`；spec/plan-mode.md 决策 3 改判：exit 结束回合）。
    // 本用例要防的是**误伤**：不该出现 plan-unconverged、也不该发提醒。
    expect(result.stopReason).toBe('plan-submitted')
    const log = await EventLog.restore(logFile)
    expect(log.state.planMode).toBe(false)
    expect(log.snapshot().filter((e) => e.type === 'message/user' && e.content.startsWith('[system 纠正]'))).toHaveLength(0)
    await decision.fiber.dispose()
  }, 90_000)
})

/**
 * 确定性 kick（spec/plan-mode.md 演进节）：plan 轮到 kickAt 时，**下一个 request 收走探索工具**
 * （只留 concludesTurn 的 exit_plan_mode）+ 注入说明，逼模型产出。**只 kick 一轮**。
 *
 * 为什么不是「对齐 Tianshu」：实读纠正——它的 `no-tool` 指「连续无工具输出」，与我们的形态相反；
 * 其 `shouldKick` 自带注释承认判据数学不可达、901 帧发火率 0.0%（死代码）。本机制是确定性分层。
 */
describe('plan-guard：kick 档（确定性，非模糊分数）', () => {
  it('★ turns === kickAt → 置 planKick + 注入 kick 说明（只置一次）', async () => {
    const log = await EventLog.create(await tempLogFile())
    const ns: { n: number } = { n: 0 }
    // 造一个「进 plan 后已探索 kickAt 轮」的真日志
    const push = async (event: Record<string, unknown>): Promise<void> => {
      await log.append({ sessionId: 's1', seq: log.snapshot().length + 1, ts: '2026-09-14T00:00:00.000Z', ...event } as never)
    }
    await push({ type: 'session/created' })
    await push({ type: 'plan/mode', active: true })
    for (let i = 0; i < DEFAULT_PLAN_KICK_TURNS; i++) await push({ type: 'message/assistant', content: [] })
    const ctx: Record<string, unknown> = {}
    const out = await createPlanGuardStep().run(ctx as never, log)
    expect(ctx.planKick).toBe(true)
    expect(out.reason).toBe('plan-kick')
    const kickNote = log.snapshot().filter((e) => e.type === 'message/user' && String(e.content).includes('不提供探索工具'))
    expect(kickNote).toHaveLength(1)
    // kick 那一刻要带质量清单（锚点 + 五条自检）——「写计划的那一刻」是最有效的注入点
    const text = kickNote[0]?.type === 'message/user' ? kickNote[0].content : ''
    expect(text).toMatch(/行号/)
    expect(text).toMatch(/未核实/)
    expect(text).toMatch(/自检/)
    void ns
  })

  it('未到 kickAt → 不置 planKick（零打扰）', async () => {
    const log = await EventLog.create(await tempLogFile())
    const push = async (event: Record<string, unknown>): Promise<void> => {
      await log.append({ sessionId: 's1', seq: log.snapshot().length + 1, ts: '2026-09-14T00:00:00.000Z', ...event } as never)
    }
    await push({ type: 'session/created' })
    await push({ type: 'plan/mode', active: true })
    for (let i = 0; i < DEFAULT_PLAN_KICK_TURNS - 1; i++) await push({ type: 'message/assistant', content: [] })
    const ctx: Record<string, unknown> = {}
    await createPlanGuardStep().run(ctx as never, log)
    expect(ctx.planKick).toBeUndefined()
  })

  it('★ E2E：kick 轮的工具面只剩 exit_plan_mode（不含 read/grep），且该轮带说明', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const seenTools: unknown[] = []
    let n = 0
    const fetchMock = vi.fn(async (_u: string, init: { body?: string }) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: unknown[] }
      seenTools.push(body.tools?.length ?? 0)
      n += 1
      const isToolTurn = n < DEFAULT_PLAN_KICK_TURNS + 2
      return new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: isToolTurn ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: isToolTurn ? null : '## 计划\n1. 改 A 文件\n2. 跑测试验证',
            ...(isToolTurn
              ? { tool_calls: [{ id: `c${n}`, type: 'function', function: n === 1 ? { name: 'enter_plan_mode', arguments: '{}' } : { name: 'stub_read', arguments: JSON.stringify({ path: `/f${n}.ts` }) } }] }
              : {}),
          },
        }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const result = await new AgentRunner().run({
      prompt: '先探索再给计划', sessionId: 's1', logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
      tools: [stubRead],
      budget: { maxTurns: 40 },
    })
    // kick 前有探索工具（>1）；kick 轮只剩 1 个（exit_plan_mode）
    expect(seenTools[0]).toBeGreaterThan(1)
    expect(seenTools).toContain(1)
    // 收尾：模型产出文本（kick 逼出来的计划）
    expect(result.reply).toContain('## 计划')
    await decision.fiber.dispose()
  }, 60_000)
})
