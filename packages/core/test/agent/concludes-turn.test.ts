import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { createExitPlanModeTool } from '../../src/agent/tools/plan.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * `concludesTurn`（spec/tool-registry.md 演进节 + spec/plan-mode.md 决策 3 改判）：
 * **调用它即结束本回合**。动机（实测）：`exit_plan_mode` 原设计只 append 事件 + 返回 tool_result，
 * **回合照跑** ⇒ 「交计划」在协议上没有任何后果。上游六家的 plan 出口都是「阻塞问用户」或「结束回合」，
 * **没有一家是「翻个状态继续跑」**。
 *
 * 收尾语义：run 的 `reply` 取**该工具的产出**（计划文本）而不是最后一段 assistant 文本——
 * 实测里模型可能全程零文本；`stopReason` 置 `'plan-submitted'`。
 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-conclude-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 非只读 stub：用来触发完成契约（`declarationMissing`）——让「无未完成文案」这条断言可证伪。 */
const stubAction: Tool = {
  name: 'stub_action',
  readOnly: false,
  description: 'non-readonly stub',
  parameters: { type: 'object', properties: {}, required: [] },
  async run() { return { kind: 'success', output: 'ok' } },
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

function llmWith(responses: { toolCalls?: LlmToolCall[]; content?: string }[]): { llm: LlmClient; calls: () => number } {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}),
        },
      }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), calls: () => i }
}

describe('Tool.concludesTurn 契约', () => {
  it('exit_plan_mode 声明 concludesTurn；enter_plan_mode / read_file 不声明', async () => {
    const { createEnterPlanModeTool } = await import('../../src/agent/tools/plan.ts')
    expect(createExitPlanModeTool(async () => undefined).concludesTurn).toBe(true)
    expect(createEnterPlanModeTool(async () => undefined).concludesTurn).toBeUndefined()
    expect(readFileTool.concludesTurn).toBeUndefined()
  })
})

describe('runner E2E：交计划即收尾（事故回归）', () => {
  it('★ exit_plan_mode → run 立刻结束：reply = 计划文本、stopReason = plan-submitted、不再继续探索', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const PLAN = '## 计划\n1. 改 packages/opencode/src/tool/registry.ts\n2. 跑 bun test registry.test.ts 验证'
    const { llm, calls } = llmWith([
      { toolCalls: [call('c1', 'enter_plan_mode', {})] },
      // **动过手**（非只读工具）→ 完成契约会判 declarationMissing（goal-incomplete）。
      // 这样「成功收尾不得追加未完成文案」才是可证伪的（否则该断言在空集上恒真）。
      { toolCalls: [call('c2', 'stub_action', {})] },
      { toolCalls: [call('c3', 'exit_plan_mode', { plan: PLAN })] },
      // 第 4 轮**不该被请求**（收尾了）——故意给一个会继续探索的响应来证伪
      { toolCalls: [call('c4', 'read_file', { path: '/nope' })] },
    ])
    const result = await new AgentRunner().run({
      prompt: '先探索再给计划', sessionId: 's1', logFile, llm, decision,
      tools: [readFileTool, stubAction],
      budget: { maxTurns: 20 },
      planOnly: true, // 「只要计划」才收尾（spec/plan-mode.md 演进节：非 planOnly 只结束计划阶段、继续实现）
    })
    expect(result.stopReason).toBe('plan-submitted')
    expect(result.reply).toBe(PLAN) // 产出即计划（不依赖模型产出文本）
    // 成功收尾**不得**追加「完成未被确认」之类的异常文案（首版漏了 notice 分支，真跑里露出来了）
    expect(result.reply).not.toContain('未被确认')
    expect(calls()).toBe(3) // 第 4 轮没发生
    const log = await EventLog.restore(logFile)
    expect(log.state.planMode).toBe(false) // 已退出计划模式
    await decision.fiber.dispose()
  }, 30_000)

  it('对照：不含 concludesTurn 工具的批次 → 照常回 request（既有循环不变）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm, calls } = llmWith([
      { toolCalls: [call('c1', 'read_file', { path: join(await tempLogFile(), 'x.ts') })] },
      { content: '读完了' },
    ])
    const result = await new AgentRunner().run({
      prompt: '读一下', sessionId: 's1', logFile, llm, decision, tools: [readFileTool],
    })
    expect(result.stopReason).toBeUndefined()
    expect(result.reply).toBe('读完了')
    expect(calls()).toBe(2)
    await decision.fiber.dispose()
  }, 30_000)
})

describe('planOnly 门：非「只要计划」时 exit 只结束计划阶段（继续实现）', () => {
  it('★ 交计划后**继续**：模型可接着调写类工具（对齐 claudecode 批准后 start coding）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const PLAN = '## 计划\n1. 改 x.mjs'
    const { llm, calls } = llmWith([
      { toolCalls: [call('c1', 'enter_plan_mode', {})] },
      { toolCalls: [call('c2', 'exit_plan_mode', { plan: PLAN })] },
      // 非 planOnly ⇒ 回合继续 → 这一轮必须真的发生（写类调用）
      { toolCalls: [call('c3', 'stub_action', {})] },
      { content: '实现完成' },
    ])
    const result = await new AgentRunner().run({
      prompt: '先计划再实现',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [stubAction],
      budget: { maxTurns: 10 },
      // 完成契约与本用例主旨（planOnly 门）正交，隔离掉以免它的纠正往返干扰计数
      requireGoalCompletion: false,
      // 不传 planOnly
    })
    expect(calls()).toBe(4) // 交计划后没有收尾：继续实现（c3）→ 收尾文本
    expect(result.stopReason).toBeUndefined() // 不是「计划已提交」型收尾
    expect(result.reply).toBe('实现完成')
    const log = await EventLog.restore(logFile)
    expect(log.state.planMode).toBe(false) // 计划阶段确实结束了
    expect(log.snapshot().some((e) => e.type === 'tool/result' && e.toolCallId === 'c3')).toBe(true) // 实现真发生了
    await decision.fiber.dispose()
  }, 30_000)
})

/**
 * 计划提交后 → **实现指令**（spec/plan-mode.md 演进节，2026-09-14）。
 *
 * **动机（真跑实测）**：非 planOnly 时「交计划后回合继续」在机制上成立，但实测里模型**并不真的去实现**——
 * 两轮 auto 档真跑（opencode 6095 文件）：Run 2 交计划后又跑了 23 轮 / 41 次工具调用（26 bash + 15 read_file）、
 * **写工具调用 0 次**。与「18 次真跑交计划 0 次」同型：卡点在控制流——「交了计划」**不产生可感知的后果**。
 * 上游（claudecode）在批准后有一轮明确指令（*You can now start coding.*），我们此前没有这一轮。
 */
describe('计划提交后 → 实现指令（非 planOnly）', () => {
  /** 记录每轮请求体，用来断言注入的上下文块。 */
  function llmCapturing(responses: { toolCalls?: LlmToolCall[]; content?: string }[]) {
    const bodies: string[] = []
    let i = 0
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body ?? ''))
      const r = responses[Math.min(i, responses.length - 1)]!
      i += 1
      return new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: r.content ?? null,
            ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}),
          },
        }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), bodies }
  }

  // 注：**作用域是「一次交计划」**——标记由 exit_plan_mode 每次调用置位；模型重复调用会重复注入
  // （探针实测某跑调 3 次）。这里钉的是「同一交计划之后不逐轮重复刷」。
  it('★ 交计划后的下一次请求带「开始实现」指令；且不逐轮重复（一次交计划只注入一轮）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const PLAN = '## 计划\n1. 改 x.mjs'
    const { llm, bodies } = llmCapturing([
      { toolCalls: [call('c1', 'enter_plan_mode', {})] },   // 请求 1
      { toolCalls: [call('c2', 'exit_plan_mode', { plan: PLAN })] }, // 请求 2
      { toolCalls: [call('c3', 'stub_action', {})] },       // 请求 3 ← 应带实现指令
      { toolCalls: [call('c4', 'stub_action', {})] },       // 请求 4 ← 不该再带
      { content: '实现完成' },                               // 请求 5
    ])
    const result = await new AgentRunner().run({
      prompt: '先计划再实现', sessionId: 's1', logFile, llm, decision,
      tools: [stubAction], budget: { maxTurns: 10 }, requireGoalCompletion: false,
    })
    expect(bodies[1]).toContain('exit_plan_mode') // 沙盘：请求 2 尚在计划模式（工具面含 exit）
    expect(bodies[2]).toContain('计划已提交')      // ★ 实现指令在下一次请求里
    expect(bodies[2]).toContain('开始实现')
    expect(bodies[3]).not.toContain('计划已提交')  // ★ 一次性（否则每轮重复刷屏）
    expect(result.reply).toBe('实现完成')
    await decision.fiber.dispose()
  }, 30_000)

  it('对照：planOnly（`--plan`）→ 交计划即收尾，不注入实现指令（产品语义不变）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm, bodies } = llmCapturing([
      { toolCalls: [call('c1', 'enter_plan_mode', {})] },
      { toolCalls: [call('c2', 'exit_plan_mode', { plan: '## 计划' })] },
      { content: '不该被请求' },
    ])
    const result = await new AgentRunner().run({
      prompt: '只要计划', sessionId: 's1', logFile, llm, decision,
      tools: [stubAction], budget: { maxTurns: 10 }, requireGoalCompletion: false, planOnly: true,
    })
    expect(result.stopReason).toBe('plan-submitted')
    expect(bodies.length).toBe(2) // 没有第 3 轮请求
    expect(bodies.every((b) => !b.includes('开始实现'))).toBe(true)
    await decision.fiber.dispose()
  }, 30_000)
})
