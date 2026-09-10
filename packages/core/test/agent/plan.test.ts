import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { readFileTool, writeFileTool, editTool } from '../../src/agent/tools/index.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { createEnterPlanModeTool, createExitPlanModeTool } from '../../src/agent/tools/plan.ts'
import { createGoalTool } from '../../src/agent/tools/goal.ts'
import type { Goal } from '../../src/session/event/schema.ts'

/** plan 模式 + goal（spec/plan-mode.md + spec/goal.md）：工具 append 事件 + 只读约束 + 跨轮持久化。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-plan-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function llmWith(responses: { toolCalls?: LlmToolCall[]; content?: string }[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

describe('plan 工具对（append plan/mode 事件）', () => {
  it('enter → exit 投影 state.planMode 翻转', async () => {
    let events: { type: string; active?: boolean }[] = []
    const enter = createEnterPlanModeTool(async (e) => { events.push(e) })
    const exit = createExitPlanModeTool(async (e) => { events.push(e) })
    expect(await enter.run({})).toMatchObject({ kind: 'success' })
    expect(await exit.run({ plan: '先读再改' })).toEqual({ kind: 'success', output: '先读再改' })
    expect(events).toEqual([{ type: 'plan/mode', active: true }, { type: 'plan/mode', active: false }])
  })

  it('exit 无 plan → 返回默认文本', async () => {
    const exit = createExitPlanModeTool(async () => {})
    expect(await exit.run({})).toEqual({ kind: 'success', output: '已退出计划模式' })
  })
})

describe('goal 工具（operation 判别）', () => {
  it('create → get → update 状态流转', async () => {
    let stored: Goal | undefined
    const annotate = async (e: { type: 'goal/set'; goalId: string; objective: string; status: Goal['status']; criteria?: string }) => {
      stored = { goalId: e.goalId, objective: e.objective, status: e.status, ...(e.criteria ? { criteria: e.criteria } : {}) }
    }
    const tool = createGoalTool(annotate, () => stored)
    expect(await tool.run({ operation: 'get' })).toEqual({ kind: 'success', output: '(未设定目标)' })
    const created = await tool.run({ operation: 'create', objective: '修复登录', criteria: '全绿' })
    expect(created.kind).toBe('success')
    expect(stored?.objective).toBe('修复登录')
    const got = await tool.run({ operation: 'get' })
    expect(got.kind === 'success' ? got.output : '').toContain('修复登录')
    await tool.run({ operation: 'update', status: 'completed' })
    expect(stored?.status).toBe('completed')
  })

  it('update 未设目标 → error；create 缺 objective → error', async () => {
    const tool = createGoalTool(async () => {}, () => undefined)
    expect(await tool.run({ operation: 'update', status: 'completed' })).toMatchObject({ kind: 'error' })
    expect(await tool.run({ operation: 'create' })).toMatchObject({ kind: 'error' })
  })

  it('非法 operation / 非法 status → error（不 append）', async () => {
    const tool = createGoalTool(async () => {}, () => ({ goalId: 'g1', objective: 'x', status: 'active' }))
    expect(await tool.run({ operation: 'delete' })).toMatchObject({ kind: 'error' })
    expect(await tool.run({ operation: 'update', status: 'done' })).toMatchObject({ kind: 'error' })
  })

  it('get 回显含 status/objective/criteria', async () => {
    const tool = createGoalTool(async () => {}, () => ({ goalId: 'g1', objective: '修复登录', status: 'active', criteria: '全绿' }))
    expect(await tool.run({ operation: 'get' })).toEqual({ kind: 'success', output: '[active] 修复登录（判据：全绿）' })
  })
})

describe('plan 模式只读约束（policy）', () => {
  it('plan 活跃时 write/edit 被 deny；enter/exit/read 放行', async () => {
    const dir = await tempDir()
    const file = join(dir, 'a.ts')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, 'const a = 1\n', 'utf8')
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: [] })) // 挂 policy（plan 只读约束在 policy 里）
    const llm = llmWith([
      { toolCalls: [call('c1', 'enter_plan_mode', {})] },
      { toolCalls: [call('c2', 'write_file', { path: join(dir, 'b.ts'), content: 'x' })] },
      { content: '收到' },
    ])
    await new AgentRunner().run({ prompt: '计划', sessionId: 's1', logFile, llm, decision, tools: [writeFileTool] })
    const log = await EventLog.restore(logFile)
    const w = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c2')
    expect(w?.type === 'tool/result' ? w.output : null).toMatchObject({ error: expect.stringContaining('只读') })
    await decision.fiber.dispose()
  })

  it('plan 活跃时 goal/todo（会话元数据写，非外部副作用）放行；write 仍 deny', async () => {
    const dir = await tempDir()
    const file = join(dir, 'a.ts')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, 'const a = 1\n', 'utf8')
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: [] }))
    const llm = llmWith([
      { toolCalls: [call('c1', 'enter_plan_mode', {})] },
      {
        toolCalls: [
          call('c2', 'goal', { operation: 'create', objective: '修 bug' }),
          call('c3', 'todo_write', { todos: [{ id: 't1', content: '读代码', status: 'pending' }] }),
        ],
      },
      { toolCalls: [call('c4', 'write_file', { path: join(dir, 'b.ts'), content: 'x' })] },
      { content: '收到' },
    ])
    await new AgentRunner().run({ prompt: '计划', sessionId: 's1', logFile, llm, decision, tools: [writeFileTool] })
    const log = await EventLog.restore(logFile)
    const g = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c2')
    const t = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c3')
    const w = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c4')
    expect(g?.type === 'tool/result' ? g.output : null).toBe('已设定目标：修 bug')
    expect(t?.type === 'tool/result' ? t.output : null).toBe('[ ] 读代码')
    expect(w?.type === 'tool/result' ? w.output : null).toMatchObject({ error: expect.stringContaining('只读') })
    await decision.fiber.dispose()
  })
})

describe('plan/goal 跨轮持久化（真 AgentRunner）', () => {
  it('回合1 enter_plan_mode + goal create → 回合2 restore 后 planMode/goal 仍在', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const runner = new AgentRunner()

    const t1 = llmWith([
      {
        toolCalls: [
          call('c1', 'enter_plan_mode', {}),
          call('c2', 'goal', { operation: 'create', objective: '修 bug' }),
        ],
      },
      { content: '计划中' },
    ])
    await runner.run({ prompt: '规划', sessionId: 's1', logFile, llm: t1, decision })

    const t2 = llmWith([{ content: '继续' }])
    await runner.run({ prompt: '继续', sessionId: 's1', logFile, llm: t2, decision })

    const log = await EventLog.restore(logFile)
    expect(log.state.planMode).toBe(true)
    expect(log.state.goal?.objective).toBe('修 bug')
    await decision.fiber.dispose()
  })
})
