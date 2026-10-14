import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { createWorkflowTool } from '../../src/agent/tools/workflow.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import type { EventBody } from '../../src/agent/tools/subagent.ts'

/** workflow 工具（spec/workflow.md）：声明式 DAG 编排——事件溯源 + 失败传播 + 单层防线。 */

describe('createWorkflowTool（单元，stub runSubagent/annotate）', () => {
  it('合法 DAG（2 并行 + 1 依赖）→ 事件序列 workflow/start → subagent×N → workflow/end + 汇总', async () => {
    const events: { type: string; workflowId?: string; subagentId?: string }[] = []
    const annotate = async (e: EventBody) => { events.push(e as never) }
    const runSubagent = async ({ prompt }: { prompt: string; logFile: string; tools?: readonly unknown[] }) =>
      ({ reply: `REPLY(${prompt})`, logFile: 'x', sessionId: 'x' })

    const tool = createWorkflowTool({ annotate, runSubagent, subagentTools: [] })
    const out = await tool.run({
      nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }, { id: 'c', task: 'tc' }],
      dependsOn: { c: ['a'] },
    })

    expect(out.kind).toBe('success')
    const types = events.map((e) => e.type)
    expect(types[0]).toBe('workflow/start')
    expect(types[types.length - 1]).toBe('workflow/end')
    const starts = events.filter((e) => e.type === 'subagent/start')
    const reports = events.filter((e) => e.type === 'subagent/report')
    expect(starts.length).toBe(3) // a/b/c 都执行
    expect(reports.length).toBe(3)
    // subagentId 规范名寻址：workflowId/nodeId
    const workflowId = events[0]?.workflowId
    expect(starts.map((e) => e.subagentId)).toContain(`${workflowId}/a`)
    expect(starts.map((e) => e.subagentId)).toContain(`${workflowId}/c`)
  })

  /**
   * `G5-18`：`dependsOn` 不只是 barrier —— **上游产出要进下游的 prompt**。
   *
   * 此前依赖边只用来「等」，下游拿不到上游产出，而工具描述与 `WORKFLOW_PROMPT` 都写着「上游产出喂下游」：
   * 声明与实现不符（本仓最忌讳的「功能名有了、能力没有」）。判据打在**真正发给下游的那份 prompt** 上。
   */
  it('★ 依赖边是数据管道：下游 prompt 带**上游产出**；无依赖的 node 不被注入', async () => {
    const 提示: Record<string, string> = {}
    const annotate = async (): Promise<void> => {}
    const runSubagent = async ({ prompt, sessionId }: { prompt: string; sessionId?: string }) => {
      提示[sessionId ?? '?'] = prompt
      return { reply: sessionId?.endsWith('/a') ? '上游结论：X=42' : '下游完成', logFile: 'x', sessionId: 'x' }
    }
    const tool = createWorkflowTool({ annotate, runSubagent, subagentTools: [] })
    const out = await tool.run({
      nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }],
      dependsOn: { b: ['a'] },
    })
    expect(out.kind).toBe('success')
    const 全 = Object.values(提示)
    const 上游那次 = 全.find((p) => p.startsWith('ta'))!
    const 下游那次 = 全.find((p) => p.startsWith('tb'))!
    expect(上游那次, '没有依赖 ⇒ 一个字都不加').not.toContain('上游产出')
    expect(下游那次, '上游产出进了下游 prompt').toContain('上游结论：X=42')
    expect(下游那次, '点名是哪个 node 给的（可回子会话日志）').toContain('- a：')
    expect(下游那次, '说清这是输入而不是让你复述').toContain('当输入用')
  })

  it('★ 上游产出超上限 ⇒ 如实截断 + 报原文长度 + 指路（不静默截）', async () => {
    const 提示: Record<string, string> = {}
    const annotate = async (): Promise<void> => {}
    const runSubagent = async ({ prompt, sessionId }: { prompt: string; sessionId?: string }) => {
      提示[sessionId ?? '?'] = prompt
      return { reply: sessionId?.endsWith('/a') ? 'X'.repeat(9_000) : 'ok', logFile: 'x', sessionId: 'x' }
    }
    const tool = createWorkflowTool({ annotate, runSubagent, subagentTools: [] })
    await tool.run({ nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }], dependsOn: { b: ['a'] } })
    const 下游那次 = Object.values(提示).find((p) => p.startsWith('tb'))!
    expect(下游那次).toContain('截断：原文 9000 字符')
    expect(下游那次.length).toBeLessThan(9_000)
  })

  /**
   * `G5-21` 的中断那半：编排是最长的工具调用，父 run 被叫停时 **node 的子 run 必须也停**
   * （此前 `run(input)` 根本不接 signal ⇒ 用户按了停止、父 run 收尾了，已开跑的 node 仍然一路跑完）。
   * 判据：同一个 signal 对象真的透到了每个 node；且**已中止的 signal 不会让编排再往外派新 node**。
   */
  it('★ 中断传播：node 收到同一个 signal；已中止 ⇒ 不再派新 node', async () => {
    const 收到: (AbortSignal | undefined)[] = []
    const annotate = async (): Promise<void> => {}
    const runSubagent = async ({ sessionId, signal }: { prompt: string; sessionId?: string; signal?: AbortSignal }) => {
      收到.push(signal)
      return { reply: `ok:${sessionId ?? ''}`, logFile: 'x', sessionId: 'x' }
    }
    const tool = createWorkflowTool({ annotate, runSubagent, subagentTools: [] })
    const 控制器 = new AbortController()
    await tool.run({ nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }], dependsOn: {} }, 控制器.signal)
    expect(收到.length, '两个 node 都跑了').toBe(2)
    for (const s of 收到) expect(s, '透的是同一个 signal 对象（不是新造的、也不是 undefined）').toBe(控制器.signal)
  })

  it('★ 已中止的 signal：编排**不派** node（不在被叫停之后继续烧 token）', async () => {
    const 跑过: string[] = []
    const annotate = async (): Promise<void> => {}
    const runSubagent = async ({ sessionId }: { prompt: string; sessionId?: string }) => {
      跑过.push(sessionId ?? '?')
      return { reply: 'ok', logFile: 'x', sessionId: 'x' }
    }
    const tool = createWorkflowTool({ annotate, runSubagent, subagentTools: [] })
    const 控制器 = new AbortController()
    控制器.abort()
    const out = await tool.run({ nodes: [{ id: 'a', task: 'ta' }], dependsOn: {} }, 控制器.signal)
    expect(跑过.length, '一个都没派').toBe(0)
    expect(out.kind === 'success' ? String(out.output) : '', '如实说清为什么没跑').toContain('中断')
  })

  it('依赖失败 → 下游 skipped（不跑子代理），workflow/end 记录 skipped', async () => {
    const events: { type: string }[] = []
    const annotate = async (e: EventBody) => { events.push(e as never) }
    const runSubagent = async ({ prompt }: { prompt: string; logFile: string }) =>
      prompt === 'ta' ? { reply: '__fail__', logFile: 'x', sessionId: 'x' } : { reply: 'ok', logFile: 'x', sessionId: 'x' }

    // 让 a 失败：注入会抛错的 runSubagent
    const failingRun = async ({ prompt }: { prompt: string; logFile: string }) => {
      if (prompt === 'ta') throw new Error('a 炸了')
      return { reply: 'ok', logFile: 'x', sessionId: 'x' }
    }
    const tool = createWorkflowTool({ annotate, runSubagent: failingRun, subagentTools: [] })
    const out = await tool.run({
      nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }],
      dependsOn: { b: ['a'] },
    })

    const end = events.find((e) => e.type === 'workflow/end') as unknown as { results: { nodeId: string; status: string }[] }
    expect(end.results.find((r) => r.nodeId === 'a')?.status).toBe('failed')
    expect(end.results.find((r) => r.nodeId === 'b')?.status).toBe('skipped')
    // b 被 skip，无 subagent/start for b
    const startIds = events.filter((e) => e.type === 'subagent/start')
    expect(startIds.length).toBe(1) // 只有 a
    expect(out.kind).toBe('success')
  })

  it('非法 DAG（环）→ error（不落任何事件）', async () => {
    let calls = 0
    const tool = createWorkflowTool({ annotate: async () => { calls += 1 }, runSubagent: async () => ({ reply: 'x', logFile: 'x', sessionId: 'x' }) })
    const out = await tool.run({
      nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }],
      dependsOn: { a: ['b'], b: ['a'] },
    })
    expect(out.kind).toBe('error')
    expect(calls).toBe(0) // 环 → 不落事件
  })

  it('nodes 非数组 / 缺 task → error', async () => {
    const tool = createWorkflowTool({ annotate: async () => {}, runSubagent: async () => ({ reply: 'x', logFile: 'x', sessionId: 'x' }) })
    expect(await tool.run({})).toMatchObject({ kind: 'error' })
    expect(await tool.run({ nodes: [{ id: 'a' }] })).toMatchObject({ kind: 'error' })
  })

  it('dependsOn 含非字符串依赖 → error（不静默丢弃）', async () => {
    let calls = 0
    const tool = createWorkflowTool({ annotate: async () => { calls += 1 }, runSubagent: async () => ({ reply: 'x', logFile: 'x', sessionId: 'x' }) })
    const out = await tool.run({ nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }], dependsOn: { b: [123] } })
    expect(out.kind).toBe('error')
    expect(calls).toBe(0)
  })

  it('node 执行时 sessionId = workflowId/nodeId（规范名传导，防 Date.now 撞号）', async () => {
    const seen: string[] = []
    const tool = createWorkflowTool({
      annotate: async () => {},
      runSubagent: async ({ sessionId }: { sessionId?: string; prompt: string; logFile: string }) => {
        if (sessionId) seen.push(sessionId)
        return { reply: 'ok', logFile: 'x', sessionId: 'x' }
      },
    })
    await tool.run({ nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }] })
    expect(seen.length).toBe(2)
    expect(seen.every((s) => s.startsWith('wf-') && s.includes('/'))).toBe(true)
  })
})

describe('workflow 真 AgentRunner（enableWorkflow + 事件溯源 + 单层防线）', () => {
  it('主代理调 workflow → node 真实跑子代理，主 log 落 workflow/start + subagent + workflow/end', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-e2e-'))
    try {
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      let i = 0
      const fetchMock = vi.fn(async () => {
        const r = [
          { toolCalls: [{ id: 'c1', type: 'function' as const, name: 'workflow', arguments: JSON.stringify({ nodes: [{ id: 'n1', task: '读 a.ts' }] }) }] },
          { content: 'workflow 完成' },
        ][Math.min(i, 1)]!
        i += 1
        return new Response(JSON.stringify({
          choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
        }), { status: 200 })
      })
      const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

      await new AgentRunner().run({ prompt: '编排', sessionId: 's1', logFile, llm, decision, tools: [], enableWorkflow: true })

      const log = await EventLog.restore(logFile)
      const types = log.snapshot().map((e) => e.type)
      expect(types).toContain('workflow/start')
      expect(types).toContain('subagent/start')
      expect(types).toContain('subagent/report')
      expect(types).toContain('workflow/end')
      // 主 log 有 tool/result（workflow 工具返回汇总）
      expect(types).toContain('tool/result')
      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('单层防线：workflow 的 node（子代理）无 workflow 工具 → 未注册', async () => {
    // 子代理 run 由 runSubagent 发起，不传 enableWorkflow → 子代理工具集无 workflow。
    // 这里直接验证：enableWorkflow 只在主 run 注册，子 run 不继承（通过 createWorkflowTool 的 deps.subagentTools 不含 workflow）。
    // 工具级验证：workflow 工具不在 daluoTools 静态数组（工厂装配，同 subagent）。
    const { daluoTools } = await import('../../src/agent/tools/index.ts')
    expect(daluoTools.some((t) => t.name === 'workflow')).toBe(false)
  })

  it('enableWorkflow → system 装配 WORKFLOW_PROMPT（capability 引导接线，防"工具造好但没 prompt 引导"）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-prompt-'))
    try {
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      let capturedSystem = ''
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as { messages: { role: string; content: string }[] }
        capturedSystem = body.messages.find((m) => m.role === 'system')?.content ?? ''
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), { status: 200 })
      })
      const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

      await new AgentRunner().run({ prompt: '编排', sessionId: 's1', logFile, llm, decision, tools: [], enableWorkflow: true })

      expect(capturedSystem).toContain('dependsOn') // WORKFLOW_PROMPT 引导词
      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
