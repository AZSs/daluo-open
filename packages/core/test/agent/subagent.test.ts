import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner, makeAnnotator } from '../../src/agent/runner.ts'
import { createSubagentTool, type EventBody } from '../../src/agent/tools/subagent.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/** A3 subagent（spec/a3-subagent.md）：主代理派独立子代理（独立 session）+ 主会话记录 start/report + 单层防递归。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-subagent-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按调用次数返回预置响应序列的 mock LLM（主/子共享——子代理阻塞主，fetch 天然按序）。 */
function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): {
  llm: LlmClient
  fetchMock: ReturnType<typeof vi.fn>
} {
  let callCount = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(callCount, responses.length - 1)]!
    callCount += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls ? { reasoning_content: '测试工具调用思考' } : {}),
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

describe('createSubagentTool（依赖注入单元）', () => {
  it('run 前 annotate subagent/start → 调 runSubagent → run 后 annotate subagent/report → 返回子 reply', async () => {
    const events: EventBody[] = []
    const spawned: { prompt: string }[] = []
    const tool = createSubagentTool({
      annotate: async (e) => { events.push(e) },
      runSubagent: async ({ prompt }) => {
        spawned.push({ prompt })
        return {
          reply: `回复:${prompt}`,
          logFile: '/x/sub.jsonl',
          sessionId: 'x',
          usage: { promptTokens: 3, completionTokens: 4 },
          cost: { total: 0.5, currency: 'CNY' },
        }
      },
    })

    const outcome = await tool.run({ task: '探索 a.ts' })

    expect(outcome).toEqual({ kind: 'success', output: '回复:探索 a.ts' })
    expect(spawned).toEqual([{ prompt: '探索 a.ts' }]) // 子代理跑的是 task
    // 事件顺序：发起在前、结果在后，subagentId 一致
    expect(events.map((e) => e.type)).toEqual(['subagent/start', 'subagent/report'])
    expect(events[0]).toMatchObject({ type: 'subagent/start', task: '探索 a.ts' })
    expect((events[0] as { subagentId: string }).subagentId).toBe((events[1] as { subagentId: string }).subagentId)
    expect((events[1] as { result: string }).result).toBe('回复:探索 a.ts')
    // S10/D2：结构化裁决 + node 级用量（新读者以 status 为准，result 前缀留给老读者）
    expect(events[1]).toMatchObject({
      status: 'completed',
      usage: { promptTokens: 3, completionTokens: 4 },
      cost: { total: 0.5, currency: 'CNY' },
    })
  })

  it('runSubagent 灾难性失败 → 仍落 report（错误摘要，保 start/report 成对）+ 回 error result', async () => {
    const events: EventBody[] = []
    const tool = createSubagentTool({
      annotate: async (e) => { events.push(e) },
      runSubagent: async () => { throw new Error('子代理 LLM 挂了') },
    })

    const outcome = await tool.run({ task: 'x' })

    expect(outcome.kind).toBe('error')
    if (outcome.kind === 'error') expect(outcome.message).toContain('子代理 LLM 挂了')
    expect(events.map((e) => e.type)).toEqual(['subagent/start', 'subagent/report']) // 异常也成对，可审计
    expect((events[1] as { result: string }).result).toContain('__subagent_error__')
    expect(events[1]).toMatchObject({ status: 'failed', failureKind: 'subagent-error' })
  })

  it('input.tools 子集只把命中的工具传给子代理', async () => {
    const received: { tools?: readonly Tool[] }[] = []
    const tool = createSubagentTool({
      annotate: async () => {},
      subagentTools: [readFileTool],
      runSubagent: async ({ tools }) => { received.push({ tools }); return { reply: 'ok', logFile: '/x/s.jsonl', sessionId: 'x' } },
    })

    await tool.run({ task: 'x', tools: ['read', 'ghost'] })

    expect(received[0]?.tools?.map((t) => t.name)).toEqual(['read'])
  })

  it('名字归一（T-05）：模型写 Read 也能命中 read', async () => {
    const received: { tools?: readonly Tool[] }[] = []
    const tool = createSubagentTool({
      annotate: async () => {},
      subagentTools: [readFileTool],
      runSubagent: async ({ tools }) => { received.push({ tools }); return { reply: 'ok', logFile: '/x/s.jsonl', sessionId: 'x' } },
    })
    await tool.run({ task: 'x', tools: ['Read'] })
    expect(received[0]?.tools?.map((t) => t.name)).toEqual(['read'])
  })

  it('★ 显式名单全认不出 ⇒ 零工具，**不许回退成全部**（最小权限）', async () => {
    const received: { tools?: readonly Tool[] }[] = []
    const tool = createSubagentTool({
      annotate: async () => {},
      subagentTools: [readFileTool],
      runSubagent: async ({ tools }) => { received.push({ tools }); return { reply: 'ok', logFile: '/x/s.jsonl', sessionId: 'x' } },
    })
    await tool.run({ task: 'x', tools: ['ghost_only'] })
    expect(received[0]?.tools?.map((t) => t.name)).toEqual([])
  })

  it('显式空名单 ⇒ 零工具（与「没给 = 全部」区分开）', async () => {
    const received: { tools?: readonly Tool[] }[] = []
    const tool = createSubagentTool({
      annotate: async () => {},
      subagentTools: [readFileTool],
      runSubagent: async ({ tools }) => { received.push({ tools }); return { reply: 'ok', logFile: '/x/s.jsonl', sessionId: 'x' } },
    })
    await tool.run({ task: 'x', tools: [] })
    expect(received[0]?.tools).toEqual([])
  })
})

describe('makeAnnotator（串行 append——防并行 subagent 撞 EventLog seq）', () => {
  it('并发 annotate 到同一日志 → seq 单调连续不抛（串行 chain 逐个落盘）', async () => {
    const logFile = join(await tempDir(), 's.jsonl')
    const log = await EventLog.restore(logFile)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-09T00:00:00.000Z', type: 'session/created' })

    const annotate = makeAnnotator(log)
    // 模拟两个 subagent 工具 run 内并发 annotate start
    await Promise.all([
      annotate({ type: 'subagent/start', subagentId: 'sub_a', task: '任务 a' }),
      annotate({ type: 'subagent/start', subagentId: 'sub_b', task: '任务 b' }),
    ])

    const events = log.snapshot()
    expect(events.map((e) => e.type)).toEqual(['session/created', 'subagent/start', 'subagent/start'])
    // seq 单调连续（EventLog.append 会校验 seq——能落成即证明未撞车）
    events.forEach((e, i) => expect(e.seq).toBe(i + 1))
  })
})

describe('AgentRunner enableSubagent E2E', () => {
  const TASK = '读 data.txt 并回报内容'

  it('主代理调 subagent → 子代理（独立 session）跑 read → 结果回主，主 log 记 start/report', async () => {
    const dir = await tempDir()
    const target = join(dir, 'data.txt')
    await writeFile(target, 'ABC_CONTENT', 'utf8')

    const { llm, fetchMock } = sequencedLlm([
      // 主首轮：派子代理
      { toolCalls: [{ id: 'call_main', type: 'function' as const, name: 'subagent', arguments: JSON.stringify({ task: TASK }) }] },
      // 子代理首轮（独立 session，user=TASK）：去读文件
      { toolCalls: [{ id: 'call_sub', type: 'function' as const, name: 'read', arguments: JSON.stringify({ path: target }) }] },
      // 子代理次轮（带 tool/result）：回报
      { content: '读到 ABC_CONTENT' },
      // 主 resume（带 subagent 结果）：汇总
      { content: '汇总：子代理读到 ABC_CONTENT' },
    ])
    const decision = new Context()
    const logFile = join(dir, 'main.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: '派子代理去探索并汇报',
      sessionId: 'main_1',
      logFile,
      llm,
      decision,
      tools: [readFileTool],
      enableSubagent: true,
      // 本用例测子代理机制（独立 session / start-report 成对 / 结果回主）；目标模式有自己的 E2E
      // （goal-completion.test.ts）——主运行派完子代理也要显式表态完成，那是另一条判据。
      requireGoalCompletion: false,
    })

    expect(result.reply).toBe('汇总：子代理读到 ABC_CONTENT')
    expect(fetchMock).toHaveBeenCalledTimes(4) // 主2 + 子2

    // 主 log 事件序列：created/user/assistant(subagent 调用)/start/report/tool/result/assistant
    const log = await EventLog.restore(logFile)
    const types = log.snapshot().map((e) => e.type)
    expect(types).toEqual([
      // 2026-09-17 翻面：request 前先记 prompt/system（决策 49）
      // 2026-09-21 翻面：多一条 context/injected（决策 7：动态块落日志；实测顺序在 prompt/system 之后）
      // 2026-10-14 翻面：工具结果之前多一条 `tool/batch`（G8-33 批边界）
      // 2026-11-19 翻面：工具开始执行前多一条 `tool/intent`（P0-1 执行意图）
      'session/created', 'message/user', 'prompt/system', 'context/injected', 'message/assistant',
      'tool/intent', 'subagent/start', 'subagent/report', 'tool/batch', 'tool/result', 'message/assistant',
    ])
    const start = log.snapshot().find((e) => e.type === 'subagent/start')
    const report = log.snapshot().find((e) => e.type === 'subagent/report')
    expect(start?.type === 'subagent/start' ? start.task : null).toBe(TASK)
    expect((start as { subagentId: string }).subagentId).toBe((report as { subagentId: string }).subagentId)
    expect(report?.type === 'subagent/report' ? report.result : null).toBe('读到 ABC_CONTENT')
    // 子代理独立 session 隔离：子任务文本只进子 log，不进主 log 消息流
    const mainHasTaskUser = log.snapshot().some((e) => e.type === 'message/user' && e.content === TASK)
    expect(mainHasTaskUser).toBe(false)
    // 子代理 logFile 持久化在 SUBAGENTS_DIR（子会话真相保留可审计，不 mkdtemp+rm 丢弃）
    const subagentId = (start as { subagentId: string }).subagentId
    const { SUBAGENTS_DIR } = await import('../../src/agent/async-agent.ts')
    const subLog = await EventLog.restore(join(SUBAGENTS_DIR, `${subagentId}.jsonl`))
    expect(subLog.snapshot().some((e) => e.type === 'message/user' && e.content === TASK)).toBe(true)
    await decision.fiber.dispose()
  })

  it('单层防线：子代理无 subagent 工具（enableSubagent 不继承）→ 调 subagent 得未注册 error', async () => {
    const { llm } = sequencedLlm([
      // 主首轮：派子代理
      { toolCalls: [{ id: 'call_main', type: 'function' as const, name: 'subagent', arguments: JSON.stringify({ task: '主任务' }) }] },
      // 子代理首轮：也想派子代理（应失败——无 subagent 工具）
      { toolCalls: [{ id: 'call_sub', type: 'function' as const, name: 'subagent', arguments: JSON.stringify({ task: '子任务' }) }] },
      // 子代理次轮（看到未注册 error）：收手直接回报
      { content: '我不能再派子代理，自己干完：SUBDONE' },
      // 主 resume：汇总
      { content: '主汇总：SUBDONE' },
    ])
    const decision = new Context()
    const logFile = join(await tempDir(), 'main.jsonl')

    const runner = new AgentRunner()
    const result = await runner.run({
      prompt: '派子代理',
      sessionId: 'main_1',
      logFile,
      llm,
      decision,
      tools: [readFileTool],
      enableSubagent: true,
    })

    expect(result.reply).toContain('SUBDONE')
    const log = await EventLog.restore(logFile)
    const subReport = log.snapshot().find((e) => e.type === 'subagent/report')
    expect(subReport?.type === 'subagent/report' ? subReport.result : null).toContain('我不能再派子代理')
    // 子代理的 tool/result（未注册 subagent error）在主 log 里是看不到的（子独立 log）——主只见子最终 reply
    const mainResult = log.snapshot().find((e) => e.type === 'tool/result')
    // 子代理是**编排类**工具 ⇒ 结果带模型可见的耗时头（`G2-63`，spec/tool-registry.md 演进节）
    const 正文 = String(mainResult?.type === 'tool/result' ? mainResult.output : '')
    expect(正文, '派活是分钟级：模型该知道等了多久').toMatch(/^\[耗时 \d+(\.\d+)?s\]\n/)
    expect(正文).toContain('我不能再派子代理，自己干完：SUBDONE')
    await decision.fiber.dispose()
  })
})
