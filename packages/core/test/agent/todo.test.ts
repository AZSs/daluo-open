import { describe, expect, it, afterEach, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

import { createTodoWriteTool, renderTodos, todoPresentTitle } from '../../src/agent/tools/todo.ts'
import type { Todo } from '../../src/session/event/schema.ts'

/** todo_write 工具（spec/todo.md）：整表替换 append todo/update 事件 + 回显清单；非法载荷 error。 */

const todo = (id: string, content: string, status: Todo['status']): Todo => ({ id, content, status })

describe('todoPresentTitle（工具行的自述标题，spec/tool-registry.md 的 present 约定）', () => {
  it('计数 + 进行中的那一条 + 并列的 +N；缺项不编', () => {
    expect(todoPresentTitle({
      todos: [
        { id: '1', content: 'a', status: 'completed' },
        { id: '2', content: 'b', status: 'in_progress' },
        { id: '3', content: 'c', status: 'pending' },
      ],
    })).toEqual({ title: '更新任务清单：1/3 已完成 · b', kind: 'todo' })
    // 并列进行中：第一条进正文，其余作 +N（dsh TodoRow 的 summarySuffix 同款：那是"几件事同时在跑"的线索）
    expect(todoPresentTitle({
      todos: [
        { id: '1', content: 'a', status: 'in_progress' },
        { id: '2', content: 'b', status: 'in_progress' },
      ],
    }).title).toBe('更新任务清单：0/2 已完成 · a +1')
    // 没有进行中的 ⇒ 只有计数（不写 ' · '）
    expect(todoPresentTitle({ todos: [{ id: '1', content: 'a', status: 'completed' }] }).title).toBe('更新任务清单：1/1 已完成')
    // 空/坏入参：如实给 0/0，不抛（present 是呈现层，不该让一次渲染炸掉整条链）
    expect(todoPresentTitle({ todos: [] }).title).toBe('更新任务清单：0/0 已完成')
    expect(todoPresentTitle({}).title).toBe('更新任务清单：0/0 已完成')
    expect(todoPresentTitle({ todos: 'nope' as unknown as unknown[] }).title).toBe('更新任务清单：0/0 已完成')
    expect(todoPresentTitle({}).kind).toBe('todo')
  })

  it('present 挂在工具上，且**纯**（present 会落日志：不纯的话重放就对不上）', () => {
    const tool = createTodoWriteTool(async () => { /* 不落盘：只验声明 */ })
    expect(tool.present, '任务工具必须带 present（页面靠它给行标题）').toBeDefined()
    const first = tool.present?.({ todos: [{ id: '1', content: 'x', status: 'pending' }] })
    const second = tool.present?.({ todos: [{ id: '1', content: 'x', status: 'pending' }] })
    expect(first).toEqual(second) // 同入参同出参（不读时钟/随机/外部状态）
  })
})

describe('renderTodos（回显）', () => {
  it('三态标记 + 空清单', () => {
    expect(renderTodos([
      todo('a', '读文件', 'pending'),
      todo('b', '改 bug', 'in_progress'),
      todo('c', '跑测试', 'completed'),
    ])).toBe('[ ] 读文件\n[→] 改 bug\n[x] 跑测试')
    expect(renderTodos([])).toBe('(清单为空)')
  })
})

describe('todo_write 工具', () => {
  it('合法 todos → append todo/update 事件 + 回显清单', async () => {
    let appended: Todo[] | undefined
    const tool = createTodoWriteTool(async (todos) => { appended = todos })
    const out = await tool.run({ todos: [todo('a', 'x', 'pending')] })
    expect(out).toEqual({ kind: 'success', output: '[ ] x' })
    expect(appended).toEqual([todo('a', 'x', 'pending')])
  })

  it('缺 id / 缺 content / 非法 status → error result（不 append）', async () => {
    let calls = 0
    const tool = createTodoWriteTool(async () => { calls += 1 })
    expect(await tool.run({ todos: [{ content: 'x', status: 'pending' }] })).toMatchObject({ kind: 'error' })
    expect(await tool.run({ todos: [{ id: 'a', status: 'pending' }] })).toMatchObject({ kind: 'error' })
    expect(await tool.run({ todos: [{ id: 'a', content: 'x', status: 'done' }] })).toMatchObject({ kind: 'error' })
    expect(calls).toBe(0) // 非法载荷不落事件
  })

  it('todos 非数组 → error', async () => {
    const tool = createTodoWriteTool(async () => {})
    expect(await tool.run({ todos: 'not-array' })).toMatchObject({ kind: 'error' })
  })
})

/** todo_write 跨轮持久化 E2E：回合1 写 todo → 回合2 restore 后 state.todos 仍在（决定性断言）。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-todo-'))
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

describe('todo_write 跨轮持久化（真 AgentRunner）', () => {
  it('回合1 写 todo → 回合2 restore 后 state.todos 仍在（事件日志真相）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const runner = new AgentRunner()

    const t1 = llmWith([
      { toolCalls: [{ id: 'c1', type: 'function', name: 'todo_write', arguments: JSON.stringify({ todos: [{ id: 'a', content: '读文件', status: 'pending' }] }) }] },
      { content: '清单已写' },
    ])
    await runner.run({ prompt: '规划', sessionId: 's1', logFile, llm: t1, decision })

    // 回合2：restore 后 todo 仍在
    const t2 = llmWith([{ content: '继续' }])
    await runner.run({ prompt: '继续', sessionId: 's1', logFile, llm: t2, decision })

    const log = await EventLog.restore(logFile)
    expect(log.state.todos).toEqual([{ id: 'a', content: '读文件', status: 'pending' }])
    // 日志含 todo/update 事件（真相）
    expect(log.snapshot().some((e) => e.type === 'todo/update')).toBe(true)
    await decision.fiber.dispose()
  })
})
