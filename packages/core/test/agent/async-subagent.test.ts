import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { createSubagentTool } from '../../src/agent/tools/subagent.ts'
import { subagentStopTool } from '../../src/agent/tools/agent-query.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { createTaskListTool } from '../../src/agent/tools/task-list.ts'
import { asyncAgentRegistry, MAX_CONCURRENT_SUBAGENTS_ENV } from '../../src/agent/async-agent.ts'
import { createSendMessageTool } from '../../src/agent/tools/agent-message.ts'
import { resetAsyncAgentRegistry } from '../../src/agent/async-agent.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import type { EventBody } from '../../src/agent/tools/subagent.ts'

/** subagent run_in_background + 查询/停止（spec/async-subagent.md）：异步 spawn + 查询 + 停止。
 * 注：查询已于 2026-09-13 归一到 `task_list`（`task=subagent:<id>`）——本文件随之改用它。 */
// registry 是模块级单例且测试会 reset —— 工具在调用点构造
const mkTaskList = (): Tool => createTaskListTool({ subagents: asyncAgentRegistry() })

beforeEach(() => resetAsyncAgentRegistry())
afterEach(() => resetAsyncAgentRegistry())

const subagentIdOf = (output: string): string => {
  const m = output.match(/sub-[a-f0-9]+/)
  if (!m) throw new Error(`未找到 subagentId：${output}`)
  return m[0]
}

describe('subagent run_in_background + task_list（子代理明细）/subagent_stop', () => {
  it('run_in_background → annotate start（不 annotate report）+ 返回 agentId；query 查到结果', async () => {
    const events: { type: string; subagentId?: string }[] = []
    const annotate = async (e: EventBody) => { events.push(e as never) }
    const runSubagent = async ({ prompt }: { prompt: string; logFile: string }) => ({ reply: `REPLY(${prompt})`, logFile: 'x', sessionId: 'x' })
    const tool = createSubagentTool({ annotate, runSubagent, subagentTools: [] })

    const out = await tool.run({ task: '探索', run_in_background: true })
    expect(out.kind).toBe('success')
    const text = String(out.kind === 'success' ? out.output : '')
    expect(text).toContain('已启动异步子代理')
    const subagentId = subagentIdOf(text)

    // 只 annotate start（发起），不 annotate report（结果经 query 回主）
    expect(events.map((e) => e.type)).toEqual(['subagent/start'])
    expect(events[0]?.subagentId).toBe(subagentId)

    // 等后台完成 → query 查到结果
    await new Promise((r) => setTimeout(r, 30))
    const q = await mkTaskList().run({ task: `subagent:${subagentId}` })
    const qtext = String(q.kind === 'success' ? q.output : '')
    expect(qtext).toContain('已完成')
    expect(qtext).toContain('REPLY(探索)')
  })

  it('subagent_stop 停止运行中任务；query 查不存在 → 提示', async () => {
    const tool = createSubagentTool({
      annotate: async () => {},
      runSubagent: async () => {
        await new Promise((r) => setTimeout(r, 100))
        return { reply: 'x', logFile: 'x', sessionId: 'x' }
      },
    })
    const out = await tool.run({ task: '长任务', run_in_background: true })
    const subagentId = subagentIdOf(String(out.kind === 'success' ? out.output : ''))
    const stop = await subagentStopTool.run({ agent_id: subagentId })
    expect(String(stop.kind === 'success' ? stop.output : '')).toContain('已停止')
    const missing = await mkTaskList().run({ task: 'subagent:sub-nonexist' })
    expect(String(missing.kind === 'success' ? missing.output : '')).toContain('不存在')
  })
})

describe('subagent_send（resume 续写）', () => {
  it('续跑已完成子代理（同 logFile，上下文保留）+ reply 更新', async () => {
    const seenLogFiles: string[] = []
    const runSubagent = async ({ prompt, logFile }: { prompt: string; logFile: string }) => {
      seenLogFiles.push(logFile)
      return { reply: `REPLY(${prompt})`, logFile: 'x', sessionId: 'x' }
    }
    const subagentTool = createSubagentTool({ annotate: async () => {}, runSubagent, subagentTools: [] })
    const sendTool = createSendMessageTool(runSubagent)

    const out = await subagentTool.run({ task: '探索 A', run_in_background: true })
    const subagentId = subagentIdOf(String(out.kind === 'success' ? out.output : ''))
    await new Promise((r) => setTimeout(r, 20)) // 等完成

    const send = await sendTool.run({ agent_id: subagentId, message: '继续看 B' })
    expect(send.kind).toBe('success')
    expect(String(send.kind === 'success' ? send.output : '')).toContain('REPLY(继续看 B)')
    // 同 logFile 续跑（spawn 的持久 logFile === send 的 logFile）
    expect(seenLogFiles.length).toBe(2)
    expect(seenLogFiles[0]).toBe(seenLogFiles[1])
  })

  it('不存在 / 缺 message → error；运行中 → send 入队（消息邮箱，非 error 非阻塞）', async () => {
    const sendTool = createSendMessageTool(async () => ({ reply: 'x', logFile: 'x', sessionId: 'x' }))
    expect(await sendTool.run({ agent_id: 'sub-nonexist', message: 'x' })).toMatchObject({ kind: 'error' })
    expect(await sendTool.run({ agent_id: 'sub-x', message: '' })).toMatchObject({ kind: 'error' })

    // 运行中 → 消息入队（非 error、不阻塞等子代理跑完）
    const subagentTool = createSubagentTool({
      annotate: async () => {},
      runSubagent: async () => {
        await new Promise((r) => setTimeout(r, 100))
        return { reply: 'x', logFile: 'x', sessionId: 'x' }
      },
    })
    const out = await subagentTool.run({ task: '长任务', run_in_background: true })
    const subagentId = subagentIdOf(String(out.kind === 'success' ? out.output : ''))
    const sent = await sendTool.run({ agent_id: subagentId, message: '改方向' })
    expect(sent.kind).toBe('success')
    expect(String(sent.kind === 'success' ? sent.output : '')).toContain('已投递')
  })
})

describe('stop 真 abort 的底层链路（signal 贯穿 AgentRunner → request-step → fetch）', () => {
  it('外部 signal abort → fetch 收到 abort 且 run 静默结束（不落错误事件）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-abort-'))
    try {
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      let fetchAborted = false
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        await new Promise<void>((_resolve, reject) => {
          const onAbort = (): void => {
            fetchAborted = true
            reject(new DOMException('Aborted', 'AbortError'))
          }
          if (init.signal?.aborted) {
            onAbort()
            return
          }
          init.signal?.addEventListener('abort', onAbort, { once: true })
        })
        throw new Error('unreachable')
      })
      const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
      const controller = new AbortController()

      const runner = new AgentRunner()
      const runPromise = runner.run({ prompt: '读文件', sessionId: 's1', logFile, llm, decision, signal: controller.signal })

      // 等 fetch 真正被调用（挂起在 signal 上）再 abort——固定 sleep 在全量并发下会 flaky
      for (let i = 0; i < 200 && fetchMock.mock.calls.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 5))
      }
      expect(fetchMock.mock.calls.length).toBeGreaterThan(0)
      controller.abort()

      const result = await runPromise
      // fetch 真收到 abort（不是继续跑完）
      expect(fetchAborted).toBe(true)
      // 静默结束：无 assistant 回复、无错误事件
      expect(result.reply).toBe('')
      const log = await (await import('../../src/session/event-log.ts')).EventLog.restore(logFile)
      const types = log.snapshot().map((e) => e.type)
      // 2026-09-17 翻面：request 前先记 prompt/system（决策 49）；**没有错误事件**这条没变
      // 2026-09-21 翻面：多一条 context/injected（决策 7：动态块落日志；实测顺序在 prompt/system **之后**）
      expect(types).toEqual(['session/created', 'message/user', 'prompt/system', 'context/injected'])
      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('运行中续写 messageInbox（request step 每轮 request 前取消息 append 为 user）', () => {
  it('messageInbox 第二轮返回消息 → 第二轮 request 把它作为 user 消息发给 LLM', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-inbox-'))
    try {
      const logFile = join(dir, 's.jsonl')
      const target = join(dir, 'data.txt')
      await writeFile(target, 'DATA', 'utf8')
      const decision = new Context()
      let callCount = 0
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        const r = callCount === 0
          ? { toolCalls: [{ id: 'call_1', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: target }) }] }
          : { content: '读了' }
        callCount += 1
        return new Response(JSON.stringify({
          choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
        }), { status: 200 })
      })
      const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

      // messageInbox：第一轮 undefined（无消息），第二轮 '改方向'（运行中投递）
      const inbox: ({ content: string } | undefined)[] = [undefined, { content: '改方向' }]
      const runner = new AgentRunner()
      await runner.run({
        prompt: '读文件', sessionId: 's1', logFile, llm, decision,
        tools: [readFileTool],
        messageInbox: () => inbox.shift(),
      })

      // 第二轮 request 的 body 含 '改方向'（append 为 user 消息，子代理看到新指令）
      const secondBody = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string)
      const secondUsers = secondBody.messages.filter((m: { role: string }) => m.role === 'user').map((m: { content: string }) => m.content)
      expect(secondUsers).toContain('改方向')
      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

/**
 * 后台子代理并发上限（G5-04）。上游口径：超限**明说**（claudecode 报 `Concurrent subagent limit reached`）。
 * 本仓的两条落地要求：①超限是 **error 结果**（不是抛——工具错误必须是结果，回 LLM 决策）；
 * ②**不留半截任务**（不能在 annotate 了 `subagent/start` 之后才发现起不来）。
 */
describe('★ 后台子代理并发上限（G5-04）', () => {
  function withEnv(value: string | undefined, body: () => Promise<void>): Promise<void> {
    const 旧 = process.env[MAX_CONCURRENT_SUBAGENTS_ENV]
    if (value === undefined) delete process.env[MAX_CONCURRENT_SUBAGENTS_ENV]
    else process.env[MAX_CONCURRENT_SUBAGENTS_ENV] = value
    resetAsyncAgentRegistry() // 让单例按新 env 重建
    return body().finally(() => {
      if (旧 === undefined) delete process.env[MAX_CONCURRENT_SUBAGENTS_ENV]
      else process.env[MAX_CONCURRENT_SUBAGENTS_ENV] = 旧
      resetAsyncAgentRegistry()
    })
  }

  it('★ 超限 → error 结果（不是抛）+ 不留半截任务（无多余 subagent/start、registry 不新增）', async () => {
    await withEnv('1', async () => {
      const events: { type: string }[] = []
      const tool = createSubagentTool({
        annotate: async (e) => {
          events.push(e as never)
        },
        runSubagent: async () => {
          await new Promise((r) => setTimeout(r, 50))
          return { reply: 'x', logFile: 'x', sessionId: 'x' }
        },
        subagentTools: [],
      })
      const first = await tool.run({ task: '一', run_in_background: true })
      expect(first.kind).toBe('success')
      const second = await tool.run({ task: '二', run_in_background: true })
      expect(second.kind, '超限要变成 error 结果（工具错误是结果，不是崩溃）').toBe('error')
      const msg = second.kind === 'error' ? second.message : ''
      expect(msg).toContain('并发上限')
      expect(msg, '文案要可行动').toContain('subagent_stop')
      expect(events.filter((e) => e.type === 'subagent/start').length, '只留第一个的发起记录').toBe(1)
      expect(asyncAgentRegistry().runningCount()).toBe(1)
    })
  })

  it('★ 上限只约束后台：占满后**前台**子代理照样能跑，且不占槽', async () => {
    await withEnv('1', async () => {
      const events: { type: string }[] = []
      const tool = createSubagentTool({
        annotate: async (e) => {
          events.push(e as never)
        },
        runSubagent: async ({ prompt }: { prompt: string }) => {
          // 后台那个永不 settle（保持 running、稳稳占住唯一的槽）；前台那个立刻回
          if (prompt === '后台占满') return await new Promise(() => {})
          await new Promise((r) => setTimeout(r, 5))
          return { reply: `REPLY(${prompt})`, logFile: 'x', sessionId: 'x' }
        },
        subagentTools: [],
      })
      const bg = await tool.run({ task: '后台占满', run_in_background: true })
      expect(bg.kind).toBe('success')
      expect(asyncAgentRegistry().runningCount()).toBe(1)
      // 前台：内联跑，不经过 registry
      const fg = await tool.run({ task: '前台' })
      expect(fg.kind, '前台不该被后台的上限挡住').toBe('success')
      expect(String(fg.kind === 'success' ? fg.output : '')).toContain('REPLY(前台)')
      expect(asyncAgentRegistry().runningCount(), '前台既不占槽也不被限').toBe(1)
      expect(events.filter((e) => e.type === 'subagent/start').length).toBe(2) // 前后台各一条
    })
  })
})
