import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { createWorkflowTool, nodeLogFileName, renderResults, resolveWorkflowMaxConcurrency, 续跑结果自日志, WORKFLOW_MAX_CONCURRENCY_ENV } from '../../src/agent/tools/workflow.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import type { EventBody } from '../../src/agent/tools/subagent.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { 写子会话日志 } from './workflow-log-fixture.ts'

/** workflow 工具（spec/workflow.md）：声明式 DAG 编排——事件溯源 + 失败传播 + 单层防线。 */

describe('createWorkflowTool（单元，stub runSubagent/annotate）', () => {
  it('合法 DAG（2 并行 + 1 依赖）→ 事件序列 workflow/start → subagent×N → workflow/end + 汇总', async () => {
    const events: { type: string; workflowId?: string; subagentId?: string }[] = []
    const annotate = async (e: EventBody) => { events.push(e as never) }
    const runSubagent = async ({ prompt, logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string; tools?: readonly unknown[] }) => {
      await 写子会话日志(logFile, sessionId ?? 'child')
      return { reply: `REPLY(${prompt})`, logFile, sessionId: sessionId ?? 'x' }
    }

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
    const runSubagent = async ({ prompt, sessionId, logFile }: { prompt: string; sessionId?: string; logFile: string }) => {
      提示[sessionId ?? '?'] = prompt
      await 写子会话日志(logFile, sessionId ?? 'child')
      return { reply: sessionId?.endsWith('/a') ? '上游结论：X=42' : '下游完成', logFile, sessionId: sessionId ?? 'x' }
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
    const runSubagent = async ({ prompt, sessionId, logFile }: { prompt: string; sessionId?: string; logFile: string }) => {
      提示[sessionId ?? '?'] = prompt
      await 写子会话日志(logFile, sessionId ?? 'child')
      return { reply: sessionId?.endsWith('/a') ? 'X'.repeat(9_000) : 'ok', logFile, sessionId: sessionId ?? 'x' }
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
    const runSubagent = async ({ sessionId, signal, logFile }: { prompt: string; sessionId?: string; signal?: AbortSignal; logFile: string }) => {
      收到.push(signal)
      await 写子会话日志(logFile, sessionId ?? 'child')
      return { reply: `ok:${sessionId ?? ''}`, logFile, sessionId: sessionId ?? 'x' }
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
    const runSubagent = async ({ sessionId, logFile }: { prompt: string; sessionId?: string; logFile: string }) => {
      跑过.push(sessionId ?? '?')
      await 写子会话日志(logFile, sessionId ?? 'child')
      return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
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
      runSubagent: async ({ sessionId, logFile }: { sessionId?: string; prompt: string; logFile: string }) => {
        if (sessionId) seen.push(sessionId)
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    await tool.run({ nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }] })
    expect(seen.length).toBe(2)
    expect(seen.every((s) => s.startsWith('wf-') && s.includes('/'))).toBe(true)
    // workflowId 必须是**全 UUID**（8 hex=32bit 跨进程撞名时文件名与期望 sessionId 会一起撞）
    expect(seen[0]).toMatch(/^wf-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\//)
  })
})

describe('node 工具声明（⑤：声明语义不静默）', () => {
  const 工具 = (name: string): Tool => ({
    name,
    description: name,
    parameters: { type: 'object', properties: {} },
    readOnly: true,
    run: async () => ({ kind: 'success', output: `ran ${name}` }),
  })

  function 装配(subagentTools: readonly Tool[] | undefined) {
    const received: (readonly Tool[] | undefined)[] = []
    const started: string[] = []
    /** 校验失败必须发生在**任何**编排事件之前（含 workflow/start），不只 subagent/start。 */
    const 事件类型: string[] = []
    const runSubagent = async ({ logFile, sessionId, tools }: {
      prompt: string; logFile: string; sessionId?: string; tools?: readonly Tool[]
    }) => {
      received.push(tools)
      await 写子会话日志(logFile, sessionId ?? 'child')
      return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
    }
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => {
        事件类型.push(e.type)
        if (e.type === 'subagent/start') started.push(e.subagentId)
      },
      runSubagent,
      ...(subagentTools === undefined ? {} : { subagentTools }),
    })
    return { tool, received, started, 事件类型 }
  }

  it('未声明 tools ⇒ 继承全部子代理工具', async () => {
    const { tool, received } = 装配([工具('read'), 工具('edit')])
    const out = await tool.run({ nodes: [{ id: 'a', task: 't' }] })
    expect(out.kind).toBe('success')
    expect(received[0]?.map((t) => t.name)).toEqual(['read', 'edit'])
  })

  it('声明子集 ⇒ 只传这些（按声明顺序，不夹带）', async () => {
    const { tool, received } = 装配([工具('read'), 工具('edit'), 工具('bash')])
    const out = await tool.run({ nodes: [{ id: 'a', task: 't', tools: ['bash', 'read'] }] })
    expect(out.kind).toBe('success')
    expect(received[0]?.map((t) => t.name)).toEqual(['bash', 'read'])
  })

  it('节点 tools 名字归一（T-05）：写 Read 也能解析成 read', async () => {
    const { tool, received } = 装配([工具('read'), 工具('edit')])
    const out = await tool.run({ nodes: [{ id: 'a', task: 't', tools: ['Read'] }] })
    expect(out.kind).toBe('success')
    expect(received[0]?.map((t) => t.name)).toEqual(['read'])
  })

  it('声明空数组 ⇒ 零工具（合法：纯推理/只读任务；不放大成全部工具）', async () => {
    const { tool, received, 事件类型 } = 装配([工具('read')])
    const out = await tool.run({ nodes: [{ id: 'a', task: 't', tools: [] }] })
    expect(out.kind).toBe('success')
    expect(received[0], '子 run 真的拿到 0 个工具').toEqual([])
    expect(事件类型).toContain('workflow/start')
  })

  it('声明了不存在的工具名 ⇒ error 点名（不静默 filter 成零工具空跑）', async () => {
    const { tool, 事件类型 } = 装配([工具('read')])
    const out = await tool.run({ nodes: [{ id: 'a', task: 't', tools: ['read', 'ghost_tool'] }] })
    expect(out.kind).toBe('error')
    expect(out.kind === 'error' ? out.message : '').toContain('ghost_tool')
    expect(事件类型).toEqual([])
  })

  it('tools 含非字符串 ⇒ error（不静默丢掉那一项）', async () => {
    const { tool } = 装配([工具('read')])
    const out = await tool.run({ nodes: [{ id: 'a', task: 't', tools: ['read', 123] }] })
    expect(out.kind).toBe('error')
  })

  it('本载体未装配 subagentTools 却声明 tools ⇒ error（无法解析就不假装继承）', async () => {
    const { tool, 事件类型 } = 装配(undefined)
    const out = await tool.run({ nodes: [{ id: 'a', task: 't', tools: ['read'] }] })
    expect(out.kind).toBe('error')
    expect(out.kind === 'error' ? out.message : '').toContain('subagentTools')
    expect(事件类型).toEqual([])
  })
})

describe('并发可配（S5/D5：装配方 deps.maxConcurrency）', () => {
  it('★ maxConcurrency: 2 ⇒ 实测最大并发 = 2（5 个独立 node）', async () => {
    let 在跑 = 0
    let 峰值 = 0
    let 调用次数 = 0
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      maxConcurrency: 2,
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        调用次数 += 1
        在跑 += 1
        峰值 = Math.max(峰值, 在跑)
        await new Promise((r) => setTimeout(r, 15))
        在跑 -= 1
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({
      nodes: Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, task: `t${i}` })),
      dependsOn: {},
    })
    expect(out.kind).toBe('success')
    expect(峰值, '受装配方上限约束').toBe(2)
    expect(调用次数, '5 个 node 都真跑了（不是静默 skip 伪装成功）').toBe(5)
    expect(out.kind === 'success' ? String(out.output).match(/\[completed\]/g)?.length : 0).toBe(5)
  })

  it('非法 maxConcurrency（0 / NaN / null）⇒ error 且**不落任何编排事件**（校验前移）', async () => {
    for (const maxConcurrency of [0, Number.NaN, null] as unknown[]) {
      const events: EventBody[] = []
      let 派过 = 0
      const tool = createWorkflowTool({
        annotate: async (e: EventBody) => { events.push(e) },
        subagentTools: [],
        maxConcurrency: maxConcurrency as number,
        runSubagent: async () => { 派过 += 1; return { reply: 'x', logFile: 'x', sessionId: 'x' } },
      })
      const out = await tool.run({ nodes: [{ id: 'a', task: 't' }] })
      expect(out.kind, String(maxConcurrency)).toBe('error')
      expect(out.kind === 'error' ? out.message : '').toContain('maxConcurrency')
      expect(events, '非法并发不许留半截 workflow/start').toEqual([])
      expect(派过).toBe(0)
    }
  })

  it('env 解析：合法数字 / 空串 = 未配置 / 非法 fail loud（不静默回落 8）', () => {
    expect(resolveWorkflowMaxConcurrency(undefined)).toBeUndefined()
    expect(resolveWorkflowMaxConcurrency('')).toBeUndefined()
    expect(resolveWorkflowMaxConcurrency('2')).toBe(2)
    expect(() => resolveWorkflowMaxConcurrency('0')).toThrow(WORKFLOW_MAX_CONCURRENCY_ENV)
    expect(() => resolveWorkflowMaxConcurrency('abc')).toThrow(WORKFLOW_MAX_CONCURRENCY_ENV)
  })
})

describe('subagent/report 结构化（S10/D2）', () => {
  it('成功 report 带 status/usage/cost/attempt；失败带 failureKind', async () => {
    const events: EventBody[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        await 写子会话日志(logFile, sessionId ?? 'child')
        return {
          reply: 'ok',
          logFile,
          sessionId: sessionId ?? 'x',
          usage: { promptTokens: 5, completionTokens: 6 },
          cost: { total: 0.25, currency: 'CNY' },
        }
      },
    })
    expect((await tool.run({ nodes: [{ id: 'a', task: 't' }] })).kind).toBe('success')
    const report = events.find((e) => e.type === 'subagent/report')
    expect(report).toMatchObject({
      status: 'completed',
      usage: { promptTokens: 5, completionTokens: 6 },
      cost: { total: 0.25, currency: 'CNY' },
      attempt: 1,
    })
  })

  it('子代理抛错 ⇒ report status=failed + failureKind=subagent-error', async () => {
    const events: EventBody[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      runSubagent: async () => { throw new Error('boom') },
    })
    await tool.run({ nodes: [{ id: 'a', task: 't' }] })
    expect(events.find((e) => e.type === 'subagent/report')).toMatchObject({
      status: 'failed', failureKind: 'subagent-error', attempt: 1,
    })
  })
})

describe('断点续跑（S13，工具层）', () => {
  it('★ deps.resumeFrom 的 completed node 不派子代理，其产出进下游 prompt', async () => {
    const 提示: Record<string, string> = {}
    const 派过: string[] = []
    const events: EventBody[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      resumeFrom: () => ({ a: { status: 'completed', result: 'A-已完成的结论' } }),
      runSubagent: async ({ prompt, logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        派过.push(sessionId ?? '?')
        提示[sessionId ?? '?'] = prompt
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }], dependsOn: { b: ['a'] } })
    expect(out.kind).toBe('success')
    expect(派过.some((id) => id.endsWith('/a')), 'a 已完成，不重跑').toBe(false)
    expect(提示[派过.find((id) => id.endsWith('/b'))!]).toContain('A-已完成的结论')
    const end = events.find((e) => e.type === 'workflow/end') as unknown as { results: { nodeId: string; status: string }[] }
    expect(end.results.find((r) => r.nodeId === 'a')).toMatchObject({ status: 'completed' })
  })
})

describe('波次进事件（S12）与 deps 契约（S14）', () => {
  it('★ workflow/start 带 waves（按最终图 + 并发上限）', async () => {
    const events: EventBody[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      maxConcurrency: 2,
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    await tool.run({ nodes: [{ id: 'a', task: 't' }, { id: 'b', task: 't' }, { id: 'c', task: 't' }] })
    const start = events.find((e) => e.type === 'workflow/start')
    expect(start?.type === 'workflow/start' ? start.waves : undefined).toEqual([['a', 'b'], ['c']])
  })

  it('cwd 透传给子 run（S14；messageInbox 刻意不共享父闭包——那会被 node 抢父 steer）', async () => {
    const 收到: { cwd?: string; inbox?: unknown }[] = []
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      cwd: '/tmp/session-cwd',
      runSubagent: async ({ logFile, sessionId, cwd, messageInbox }: {
        prompt: string; logFile: string; sessionId?: string; cwd?: string; messageInbox?: () => unknown
      }) => {
        收到.push({ cwd, inbox: messageInbox })
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    await tool.run({ nodes: [{ id: 'a', task: 't' }] })
    expect(收到[0]?.cwd).toBe('/tmp/session-cwd')
    expect(收到[0]?.inbox, '不传父 inbox，子 run 用自己日志的缺省收件箱').toBeUndefined()
  })

  it('续跑结果自日志：取最后一条 workflow/end 的 completed（无 result 的不取）', () => {
    const events = [
      { type: 'workflow/end', results: [{ nodeId: 'old', status: 'completed', result: '旧' }] },
      { type: 'workflow/end', results: [
        { nodeId: 'a', status: 'completed', result: 'A' },
        { nodeId: 'b', status: 'failed', result: 'B' },
        { nodeId: 'c', status: 'completed' },
      ] },
    ] as unknown as Parameters<typeof 续跑结果自日志>[0]
    expect(续跑结果自日志(events)).toEqual({ a: { status: 'completed', result: 'A' } })
  })
})

describe('节点级重试 + 中断（S8）', () => {
  it('★ retries: 1 且首次抛错 ⇒ 共跑 2 次，最终 completed；report 带 attempt 1/2', async () => {
    const attempts: number[] = []
    const events: EventBody[] = []
    let 次 = 0
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        次 += 1
        attempts.push(次)
        if (次 === 1) throw new Error('网络抖动')
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 't', retries: 1 }] })
    expect(out.kind).toBe('success')
    expect(attempts).toEqual([1, 2])
    const reports = events.filter((e) => e.type === 'subagent/report')
    expect(reports.map((r) => (r.type === 'subagent/report' ? [r.attempt, r.status] : null))).toEqual([
      [1, 'failed'],
      [2, 'completed'],
    ])
    const end = events.find((e) => e.type === 'workflow/end') as unknown as { results: { nodeId: string; status: string }[] }
    expect(end.results[0]?.status).toBe('completed')
  })

  it('unverified 不重试（取不到证据，重试也不会变）', async () => {
    let 次 = 0
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async ({ sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        次 += 1
        return { reply: 'ok', logFile: join(tmpdir(), `daluo-missing-${sessionId ?? 'x'}.jsonl`), sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 't', retries: 2 }] })
    expect(次, 'unverified 不再尝试').toBe(1)
    expect(out.kind === 'success' ? String(out.output) : '').toContain('unverified')
  })

  it('★ nodeSignal 只停该 node：b 被单独中断，a 照常完成（workflow 级 signal 不被污染）', async () => {
    const 控制器 = new AbortController()
    控制器.abort()
    const 收到: Record<string, boolean | undefined> = {}
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      nodeSignal: (nodeId) => (nodeId === 'b' ? 控制器.signal : undefined),
      runSubagent: async ({ logFile, sessionId, signal }: { prompt: string; logFile: string; sessionId?: string; signal?: AbortSignal }) => {
        收到[sessionId ?? '?'] = signal?.aborted
        if (signal?.aborted === true) throw new Error('被节点级 signal 停止')
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 't' }, { id: 'b', task: 't' }] })
    expect(out.kind).toBe('success')
    expect(收到[Object.keys(收到).find((k) => k.endsWith('/a'))!], 'a 的 signal 不该被 b 的停污染').not.toBe(true)
    expect(收到[Object.keys(收到).find((k) => k.endsWith('/b'))!]).toBe(true)
    const text = out.kind === 'success' ? String(out.output) : ''
    expect(text).toContain('✓ a')
    expect(text).toContain('✗ b')
  })

  it('retries 超上限（>10）⇒ error（fail loud，不进无限重试）', async () => {
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async () => { throw new Error('不该跑') },
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 't', retries: 11 }] })
    expect(out.kind).toBe('error')
    expect(out.kind === 'error' ? out.message : '').toContain('retries')
  })
})

describe('写集冲突自动加边（S7，工具层）', () => {
  it('★ 两个 node 声明写同一文件 ⇒ workflow/start 的 dependsOn 带自动边，后走的 node 等前面的', async () => {
    const events: EventBody[] = []
    const 顺序: string[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        顺序.push(sessionId ?? '?')
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({
      nodes: [
        { id: 'a', task: 't', writes: ['src/x.ts'] },
        { id: 'b', task: 't', writes: ['src/x.ts'] },
      ],
    })
    expect(out.kind).toBe('success')
    const start = events.find((e) => e.type === 'workflow/start')
    expect(start?.type === 'workflow/start' ? start.dependsOn : undefined).toMatchObject({ b: ['a'] })
    expect(顺序[0], 'b 必须等 a 先跑').toContain('/a')
  })

  it('★ 自动边真的让 b 等 a（手动闸，不靠微任务序）', async () => {
    let 放行a: () => void = () => {}
    const a闸 = new Promise<void>((r) => { 放行a = r })
    let b开跑 = false
    let a开跑 = false
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        if (sessionId?.endsWith('/a')) { a开跑 = true; await a闸 }
        if (sessionId?.endsWith('/b')) b开跑 = true
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    const 跑 = tool.run({
      nodes: [
        { id: 'a', task: 't', writes: ['src/x.ts'] },
        { id: 'b', task: 't', writes: ['src/x.ts'] },
      ],
    })
    await new Promise((r) => setTimeout(r, 30))
    expect(a开跑).toBe(true)
    expect(b开跑, 'a 未结算前 b 不许起跑（自动边 = 真依赖）').toBe(false)
    放行a()
    expect((await 跑).kind).toBe('success')
    expect(b开跑).toBe(true)
  })
})

describe('node 声明面（S3/D4：model / writes / retries）', () => {
  it('model 透传子 run 的 roleModel，并进 workflow/start', async () => {
    const 收到: (string | undefined)[] = []
    const events: EventBody[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId, roleModel }: { prompt: string; logFile: string; sessionId?: string; roleModel?: string }) => {
        收到.push(roleModel)
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 't', model: 'model-x' }] })
    expect(out.kind).toBe('success')
    expect(收到).toEqual(['model-x'])
    const start = events.find((e) => e.type === 'workflow/start')
    expect(start?.type === 'workflow/start' ? start.nodes[0]?.model : undefined).toBe('model-x')
  })

  it('writes/retries 原样进 workflow/start（S7/S8 的数据来源）', async () => {
    const events: EventBody[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 't', writes: ['src/a.ts'], retries: 2 }] })
    expect(out.kind).toBe('success')
    const start = events.find((e) => e.type === 'workflow/start')
    const node = start?.type === 'workflow/start' ? start.nodes[0] : undefined
    expect(node?.writes).toEqual(['src/a.ts'])
    expect(node?.retries).toBe(2)
  })

  it('非法 model / writes / retries ⇒ error，且不落任何编排事件、不派子代理', async () => {
    const cases = [
      { model: '' },
      { model: 1 },
      { writes: 'src/a.ts' },
      { writes: [''] },
      { retries: -1 },
      { retries: 1.5 },
      { retries: '2' },
    ]
    for (const extra of cases) {
      const events: EventBody[] = []
      let 派过 = 0
      const tool = createWorkflowTool({
        annotate: async (e: EventBody) => { events.push(e) },
        subagentTools: [],
        runSubagent: async () => { 派过 += 1; throw new Error('不该派子代理') },
      })
      const out = await tool.run({ nodes: [{ id: 'a', task: 't', ...extra }] })
      expect(out.kind, JSON.stringify(extra)).toBe('error')
      expect(events, '校验失败不落事件').toEqual([])
      expect(派过).toBe(0)
    }
  })

  it('tools: [] / model / writes / retries 经事件契约往返不丢（SessionEvent.parse）', async () => {
    const { SessionEvent } = await import('../../src/session/event/schema.ts')
    const 解析 = SessionEvent.parse({
      sessionId: 's', seq: 1, ts: new Date().toISOString(), type: 'workflow/start', workflowId: 'w',
      nodes: [{ id: 'a', task: 't', tools: [], model: 'm', writes: ['src/**'], retries: 1 }],
      dependsOn: {},
    })
    if (解析.type !== 'workflow/start') throw new Error('类型收窄')
    expect(解析.nodes[0]).toMatchObject({ tools: [], model: 'm', writes: ['src/**'], retries: 1 })
  })

  it('显式 undefined 的 tools 等价「未声明」（JSON 不会产生，但 SDK 直调可能）', async () => {
    const received: (readonly Tool[] | undefined)[] = []
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [{
        name: 'read', description: 'stub', parameters: { type: 'object', properties: {} }, readOnly: true,
        run: async () => ({ kind: 'success', output: 'x' }),
      }],
      runSubagent: async ({ logFile, sessionId, tools }: { prompt: string; logFile: string; sessionId?: string; tools?: readonly Tool[] }) => {
        received.push(tools)
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    expect((await tool.run({ nodes: [{ id: 'a', task: 't', tools: undefined }] })).kind).toBe('success')
    expect(received[0]?.map((t) => t.name)).toEqual(['read'])
  })
})

describe('node 交付证据门（⑥：空日志 ≠ 只读交付）', () => {
  it('子会话日志零事件 ⇒ node unverified（D3），下游级联 skipped（不把空日志当只读放行）', async () => {
    const events: EventBody[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      // 关键：RunOutput 指向一个根本不存在的日志（真实里等于「子 run 什么都没落」）
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        void logFile
        return { reply: '我说我做完了', logFile: join(tmpdir(), `daluo-missing-${sessionId ?? 'x'}.jsonl`), sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }], dependsOn: { b: ['a'] } })
    expect(out.kind).toBe('success')
    const end = events.find((e) => e.type === 'workflow/end') as unknown as { results: { nodeId: string; status: string; result?: string }[] }
    expect(end.results.find((r) => r.nodeId === 'a')?.status).toBe('unverified')
    expect(end.results.find((r) => r.nodeId === 'a')?.result ?? '').toContain('没有任何事件')
    expect(end.results.find((r) => r.nodeId === 'b')?.status).toBe('skipped')
    const report = events.find((e) => e.type === 'subagent/report')
    expect(report).toMatchObject({ status: 'unverified' })
    expect(report?.type === 'subagent/report' ? report.result : '').toContain('__evidence_unverified__')
  })

  it('★ 证据读的是 runSubagent **返回的** logFile（注入方写别处也核得到）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-logfile-'))
    try {
      const 真实日志 = join(dir, 'real-child.jsonl')
      // 在「返回的那条路径」上放一份**坏日志**：读它必然报错 ⇒ node failed。
      // 旧实现读的是工具自己拼的路径（不存在）⇒ 空日志 ⇒ 误判 completed，测试即红。
      await writeFile(真实日志, 'not-json\n', 'utf8')
      const events: EventBody[] = []
      const tool = createWorkflowTool({
        annotate: async (e: EventBody) => { events.push(e) },
        subagentTools: [],
        runSubagent: async ({ sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
          return { reply: '我说我干完了', logFile: 真实日志, sessionId: sessionId ?? 'x' }
        },
      })
      const out = await tool.run({ nodes: [{ id: 'a', task: 'ta' }, { id: 'b', task: 'tb' }], dependsOn: { b: ['a'] } })
      expect(out.kind).toBe('success')
      const end = events.find((e) => e.type === 'workflow/end') as unknown as { results: { nodeId: string; status: string; result?: string }[] }
      const a = end.results.find((r) => r.nodeId === 'a')
      expect(a?.status).toBe('failed')
      expect(a?.result ?? '').toContain('corrupt')
      expect(end.results.find((r) => r.nodeId === 'b')?.status, '证据读失败也走级联 skipped').toBe('skipped')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('只读 node（日志有事件、无文件改动）⇒ completed（不误伤探索型 node）', async () => {
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: '看完了', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 'ta' }] })
    expect(out.kind === 'success' ? String(out.output) : '').toContain('✓ a [completed]')
  })

  it('★ 证据归属：返回的日志属于别的 sessionId ⇒ failed（撞名场景不许假绿）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-wf-owner-'))
    try {
      const 别人的日志 = join(dir, 'other-session.jsonl')
      await 写子会话日志(别人的日志, 'wf-other/other-node')
      const events: EventBody[] = []
      const tool = createWorkflowTool({
        annotate: async (e: EventBody) => { events.push(e) },
        subagentTools: [],
        runSubagent: async ({ sessionId }: { prompt: string; logFile: string; sessionId?: string }) => ({
          reply: '别人的证据',
          logFile: 别人的日志,
          sessionId: sessionId ?? 'x',
        }),
      })
      const out = await tool.run({ nodes: [{ id: 'a', task: 'ta' }] })
      expect(out.kind).toBe('success')
      const end = events.find((e) => e.type === 'workflow/end') as unknown as { results: { nodeId: string; status: string; result?: string }[] }
      const a = end.results.find((r) => r.nodeId === 'a')
      expect(a?.status).toBe('failed')
      expect(a?.result ?? '').toContain('别的会话')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('runSubagent 返回空/缺失 logFile ⇒ 兜底读自拼路径并 fail loud（不 TypeError，理由点名路径）', async () => {
    const events: EventBody[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      runSubagent: async ({ sessionId }: { prompt: string; logFile: string; sessionId?: string }) => ({
        reply: '没给日志路径',
        logFile: undefined as never, // 类型外但运行时可能（注入方/旧实现）
        sessionId: sessionId ?? 'x',
      }),
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 'ta' }] })
    expect(out.kind).toBe('success')
    const end = events.find((e) => e.type === 'workflow/end') as unknown as { results: { nodeId: string; status: string; result?: string }[] }
    const a = end.results.find((r) => r.nodeId === 'a')
    expect(a?.status).toBe('unverified')
    expect(a?.result ?? '').toContain('没有任何事件')
    expect(a?.result ?? '', '理由必须点名读的是哪份路径').toMatch(/\.jsonl/)
    expect(a?.result ?? '').not.toContain('TypeError')
  })
})

describe('parseSpec 的原型安全（①，工具级）', () => {
  it('dependsOn 的 __proto__ 键经 tool.run ⇒ fail loud 且不误报「有环」', async () => {
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async () => ({ reply: 'x', logFile: 'x', sessionId: 'x' }),
    })
    const dependsOn = JSON.parse('{"__proto__":["a"]}') as Record<string, string[]>
    const out = await tool.run({ nodes: [{ id: 'a', task: 't' }], dependsOn })
    expect(out.kind).toBe('error')
    const message = out.kind === 'error' ? out.message : ''
    expect(message).toContain('__proto__')
    expect(message).not.toContain('环')
  })
})

describe('结果回显的确定性（③ B1）', () => {
  it('★ 插入顺序（=完成时序）不同 ⇒ 回显逐字相同且按 id 码点序', () => {
    const 完成晚的 = Object.create(null) as Record<string, { status: 'completed'; result?: string }>
    完成晚的.z = { status: 'completed', result: 'z' }
    完成晚的.a = { status: 'completed', result: 'a' }
    const 完成早的 = Object.create(null) as Record<string, { status: 'completed'; result?: string }>
    完成早的.a = { status: 'completed', result: 'a' }
    完成早的.z = { status: 'completed', result: 'z' }
    const 一 = renderResults(完成晚的 as never)
    const 二 = renderResults(完成早的 as never)
    expect(一).toBe(二)
    expect(一.indexOf('a [completed]')).toBeLessThan(一.indexOf('z [completed]'))
  })

  it('localeCompare 的坑：大小写/中文混排也必须走码点序（与 workflow/end 同口径）', () => {
    const r = Object.create(null) as Record<string, { status: 'completed' }>
    r['中文'] = { status: 'completed' }
    r['B'] = { status: 'completed' }
    r['a'] = { status: 'completed' }
    const out = renderResults(r as never)
    // 码点序：'B'(66) < 'a'(97) < '中'(20013)
    expect(out.indexOf('B [completed]')).toBeLessThan(out.indexOf('a [completed]'))
    expect(out.indexOf('a [completed]')).toBeLessThan(out.indexOf('中文 [completed]'))
  })
})

describe('边界①：会话骨架 / stopReason（工具层）', () => {
  it('★ 只落 session/created 的 node ⇒ unverified，下游 skipped', async () => {
    const events: EventBody[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        const log = await EventLog.create(logFile)
        await log.append({ sessionId: sessionId ?? 'child', seq: log.nextSeq(), ts: new Date().toISOString(), type: 'session/created' })
        return { reply: '我没干活', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    await tool.run({ nodes: [{ id: 'a', task: 't' }, { id: 'b', task: 't' }], dependsOn: { b: ['a'] } })
    const end = events.find((e) => e.type === 'workflow/end') as unknown as { results: { nodeId: string; status: string; result?: string }[] }
    expect(end.results.find((r) => r.nodeId === 'a')?.status).toBe('unverified')
    expect(end.results.find((r) => r.nodeId === 'a')?.result ?? '').toContain('会话骨架')
    expect(end.results.find((r) => r.nodeId === 'b')?.status).toBe('skipped')
  })

  it('★ 子 run 带 stopReason（budget-turns）⇒ unverified，不能当 completed', async () => {
    const events: EventBody[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: '被预算截断', logFile, sessionId: sessionId ?? 'x', stopReason: 'budget-turns' as const }
      },
    })
    await tool.run({ nodes: [{ id: 'a', task: 't' }] })
    const end = events.find((e) => e.type === 'workflow/end') as unknown as { results: { nodeId: string; status: string; result?: string }[] }
    expect(end.results[0]?.status).toBe('unverified')
    expect(end.results[0]?.result ?? '').toContain('budget-turns')
  })
})

describe('边界②：平铺 DAG / 末波的 verify 也要执行', () => {
  function 平铺工具(runCommand: (command: string) => Promise<{ kind: 'success'; output: string } | { kind: 'error'; message: string }>) {
    return createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      runCommand,
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
  }

  it('★ 平铺 DAG（全部无依赖）的 verify 真跑：不过 ⇒ 两个 node 终态 failed', async () => {
    let 跑过 = 0
    const tool = 平铺工具(async () => { 跑过 += 1; return { kind: 'error', message: '测试红了' } })
    const out = await tool.run({
      nodes: [
        { id: 'a', task: 't', verify: 'npx vitest run' },
        { id: 'b', task: 't', verify: 'npx vitest run' },
      ],
    })
    expect(跑过, '同一命令去重后真跑（含有界复评）').toBeGreaterThan(0)
    const text = out.kind === 'success' ? String(out.output) : ''
    expect(text).toContain('✗ a')
    expect(text).toContain('✗ b')
    expect(text).toContain('末波波间门未通过')
  })

  it('★ 不同命令一红一绿 ⇒ 只把声明红命令的 node 判 failed（不整波连坐）', async () => {
    const tool = 平铺工具(async (command) =>
      command.includes('vitest')
        ? { kind: 'error', message: '测试红了' }
        : { kind: 'success', output: '3 passed 0 failed' })
    const out = await tool.run({
      nodes: [
        { id: 'a', task: 't', verify: 'npx vitest run' },
        { id: 'b', task: 't', verify: 'npm run typecheck' },
      ],
    })
    const text = out.kind === 'success' ? String(out.output) : ''
    expect(text).toContain('✗ a')
    expect(text).toContain('✓ b')
  })

  it('平铺 DAG 的 verify 通过 ⇒ 仍 completed（不误伤）', async () => {
    const tool = 平铺工具(async () => ({ kind: 'success', output: '3 passed 0 failed' }))
    const out = await tool.run({
      nodes: [
        { id: 'a', task: 't', verify: 'npx vitest run' },
        { id: 'b', task: 't', verify: 'npx vitest run' },
      ],
    })
    const text = out.kind === 'success' ? String(out.output) : ''
    expect(text).toContain('✓ a')
    expect(text).toContain('✓ b')
  })
})

describe('边界②×S13：resume 的 node 不重跑上一轮 verify', () => {
  it('★ 上游 a 已 resume（verify 红）⇒ a 保持 completed，只验本轮执行的 b', async () => {
    const 跑过命令: string[] = []
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      resumeFrom: () => ({ a: { status: 'completed', result: 'A-old' } }),
      runCommand: async (command) => {
        跑过命令.push(command)
        return command.includes('vitest')
          ? { kind: 'error', message: '红' }
          : { kind: 'success', output: '3 passed 0 failed' }
      },
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: 'ok', logFile, sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({
      nodes: [
        { id: 'a', task: 't', verify: 'npx vitest run' },
        { id: 'b', task: 't', verify: 'npm run typecheck' },
      ],
      dependsOn: { b: ['a'] },
    })
    const text = out.kind === 'success' ? String(out.output) : ''
    expect(text, 'a 上一轮已完成，不因上一轮 verify 在本轮翻红').toContain('✓ a')
    expect(text).toContain('✓ b')
    expect(跑过命令, '不重跑 a 的 verify').not.toContain('npx vitest run')
  })
})

describe('边界③：fatal 也要补 workflow/end', () => {
  it('★ resumeFrom 抛错 ⇒ 也要补 workflow/end（全 skipped）', async () => {
    const events: EventBody[] = []
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => { events.push(e) },
      subagentTools: [],
      resumeFrom: () => { throw new Error('resume log 读坏了') },
      runSubagent: async () => { throw new Error('不该跑') },
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 't' }] })
    expect(out.kind).toBe('error')
    expect(events.map((e) => e.type)).toEqual(['workflow/start', 'workflow/end'])
    const end = events[1] as unknown as { results: { nodeId: string; status: string; result?: string }[] }
    expect(end.results[0]).toMatchObject({ nodeId: 'a', status: 'skipped' })
    expect(end.results[0]?.result ?? '').toContain('编排致命错误')
  })

  it('★ annotate 在 subagent/start 抛错 ⇒ 工具 error，但日志有 workflow/end（不再是半截轨迹）', async () => {
    const events: EventBody[] = []
    let 已抛 = false
    const tool = createWorkflowTool({
      annotate: async (e: EventBody) => {
        // 真实 annotate 失败 = 事件没落盘；这里先抛再不 push，模拟真实半截轨迹
        if (e.type === 'subagent/start' && !已抛) { 已抛 = true; throw new Error('annotate fatal') }
        events.push(e)
      },
      subagentTools: [],
      runSubagent: async () => { throw new Error('不该走到这里') },
    })
    const out = await tool.run({ nodes: [{ id: 'a', task: 't' }] })
    expect(out.kind).toBe('error')
    expect(events.map((e) => e.type)).toEqual(['workflow/start', 'workflow/end'])
    const end = events[1] as unknown as { results: { nodeId: string; status: string; result?: string }[] }
    expect(end.results[0]).toMatchObject({ nodeId: 'a', status: 'skipped' })
    expect(end.results[0]?.result ?? '').toContain('编排致命错误')
  })
})

describe('node 子会话日志命名（④：sanitize 不许撞名）', () => {
  /**
   * `api/v1` 与 `api_v1` 都 sanitize 成 `api_v1` ⇒ 同一个 `.jsonl`：同批撞 WriterBusyError
   * （文案甩给「另一个进程」），跨批 `EventLog.restore` 重放别人的日志 ⇒ 证据门读到上一个 node
   * 的验证通过。文件名必须对**原 id** 单射；这里直接钉注入函数，再钉工具链路。
   */
  it('原 id 只差一个非法字符 ⇒ 文件名必须不同（且保留可读前缀）', () => {
    const a = nodeLogFileName('wf-abc/api/v1')
    const b = nodeLogFileName('wf-abc/api_v1')
    expect(a).not.toBe(b)
    expect(a.endsWith('.jsonl')).toBe(true)
    expect(a).toMatch(/^wf-abc_api_v1-[0-9a-f]+\.jsonl$/)
    expect(b).toMatch(/^wf-abc_api_v1-[0-9a-f]+\.jsonl$/)
  })

  it('孤立代理项不许零成本撞名（utf8 会把 \uD800/\uD801 都编成 EF BF BD）', () => {
    expect(nodeLogFileName('wf-1/a\uD800')).not.toBe(nodeLogFileName('wf-1/a\uD801'))
    expect(nodeLogFileName('wf-1/a\uD800')).not.toBe(nodeLogFileName('wf-1/a\uFFFD'))
  })

  it('★ attempt 是结构化哈希参数：node a 的第 2 次 ≠ node「a#attempt-2」的第 1 次', () => {
    expect(nodeLogFileName('wf/a', 2)).not.toBe(nodeLogFileName('wf/a#attempt-2', 1))
    expect(nodeLogFileName('wf/a', 1)).not.toBe(nodeLogFileName('wf/a', 2))
  })

  it('确定性：文件名 = 原 id 的 sha256(utf16le) 前 10 位（golden，挡随机/时间戳实现）', () => {
    const id = 'wf-abc/api/v1'
    const 期望 = createHash('sha256').update(JSON.stringify([id, 1]), 'utf16le').digest('hex').slice(0, 10)
    expect(nodeLogFileName(id)).toBe(`wf-abc_api_v1-${期望}.jsonl`)
    expect(nodeLogFileName(id)).toBe(nodeLogFileName(id))
  })

  it('一批刁钻 id 两两不撞（含「伪造摘要后缀」的形状）', () => {
    const ids = [
      'wf-1/api/v1',
      'wf-1/api_v1',
      'wf-1/api_v1-deadbeef',
      'wf-1/api v1',
      'wf-1/api_v1 ',
      'wf-1/a/b/c',
      'wf-1/a_b_c',
      'wf-1/中文',
      'wf-1/😀',
      'wf-1/100%',
      'wf-1/a..b',
    ]
    const names = ids.map((id) => nodeLogFileName(id))
    expect(new Set(names).size).toBe(ids.length)
  })

  it('★ 同一条 DAG 里 api/v1 与 api_v1 拿到**两份不同**的子会话日志（不再互相重放）', async () => {
    const 收到的日志: string[] = []
    const tool = createWorkflowTool({
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async ({ logFile, sessionId }: { prompt: string; logFile: string; sessionId?: string }) => {
        收到的日志.push(logFile)
        await 写子会话日志(logFile, sessionId ?? 'child')
        return { reply: `ok:${sessionId ?? ''}`, logFile, sessionId: sessionId ?? 'x' }
      },
    })
    const out = await tool.run({ nodes: [{ id: 'api/v1', task: 'ta' }, { id: 'api_v1', task: 'tb' }], dependsOn: {} })
    expect(out.kind).toBe('success')
    expect(收到的日志.length).toBe(2)
    expect(new Set(收到的日志).size, '两个 node 必须各写各的日志').toBe(2)
    expect(out.kind === 'success' ? String(out.output) : '').toContain('✓ api/v1 [completed]')
    expect(out.kind === 'success' ? String(out.output) : '').toContain('✓ api_v1 [completed]')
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
