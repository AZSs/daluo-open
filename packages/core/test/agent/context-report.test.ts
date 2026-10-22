import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { CONTEXT_WARN_BLOCK, CONTEXT_WARN_RATIO } from '../../src/agent/request-step.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { contextThresholdTokens, contextWindowOf } from '../../src/session/context-budget.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * `context/report`：**run 进行中的上下文水位**（GitHub issue #2 后半，2026-10-22）。
 *
 * 缺陷对象：0.1.1 把水位放进了收尾的 `result.context_tokens`，但一条跑两小时的链**中途对宿主完全黑箱**。
 * 宿主能从 `message/assistant.usage` 推**累加**，可那是「花了多少」不是「此刻多满」（`usage` 是累加、
 * 水位是此刻——本仓反复强调不能混的两个字段）。所以判据要钉的正是「每次请求一行、且这一行是此刻水位」。
 *
 * 三条期望值各有**独立来源**（不从被测实现里读）：
 * - `tokens`：mock 的 `usage.prompt_tokens`（测试里写死的数字）；
 * - `window` / `threshold`：`contextWindowOf` / `contextThresholdTokens`（压缩预算那一套，**同一份**）；
 * - 条数：mock 被真调用的次数（fetch 计次），而不是「日志里有几条」。
 */

const tool = (name: string): Tool => ({
  name,
  description: name,
  readOnly: true,
  parameters: { type: 'object', properties: { q: { type: 'string' } } },
  run: async () => ({ kind: 'success', output: 'x' }),
})

/** 造一个 OpenAI 兼容响应（带 usage）。 */
function chatResponse(input: { promptTokens: number; toolCall?: boolean }): Response {
  const message = input.toolCall === true
    ? {
        role: 'assistant',
        content: '继续',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo x' }) } }],
      }
    : { role: 'assistant', content: '好' }
  return new Response(
    JSON.stringify({
      choices: [{ index: 0, finish_reason: input.toolCall === true ? 'tool_calls' : 'stop', message }],
      usage: { prompt_tokens: input.promptTokens, completion_tokens: 5 },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ctxreport-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 预算 = { contextWindowTokens: 200_000, reserveOutputTokens: 20_000, bufferTokens: 13_000, keepMessages: 40 }

describe('context/report：每次请求一行、报的是「此刻水位」而不是累加', () => {
  it('★ 一次请求 ⇒ 一条 report，tokens = provider 实测 prompt，window/threshold 与压缩预算同源', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    // mock 每次回 12_000（写死的独立来源；不是从实现里算的）
    const fetchMock = vi.fn(async () => chatResponse({ promptTokens: 12_000 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    try {
      await new AgentRunner().run({
        prompt: '问一句',
        sessionId: 's1',
        logFile,
        llm,
        decision,
        tools: [tool('bash')],
        compact: 预算,
      })
      const events = (await EventLog.restore(logFile)).snapshot().filter((e) => e.type === 'context/report')
      expect(events, '一次请求一行').toHaveLength(1)
      const e = events[0]!
      if (e.type !== 'context/report') throw new Error('unreachable')
      expect(e.tokens, '期望值 = mock 回的 prompt_tokens').toBe(12_000)
      expect(e.window, '窗口与压缩阈值同源').toBe(contextWindowOf(预算))
      expect(e.threshold).toBe(contextThresholdTokens(预算))
      expect(e.ignorable, '纯遥测：旧版必须能跳过它（不必抬版本头）').toBe(true)
      // 没压缩过 ⇒ 不报 compactions（缺省不带，不是写 0）
      expect('compactions' in e).toBe(false)
    } finally {
      await decision.fiber.dispose()
    }
  })

  it('★ 两轮工具调用（两次请求）⇒ 两条 report，各自报自己那次的水位（不是累加）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let 轮 = 0
    // 第一次要工具、第二次收尾；两次的 prompt_tokens 刻意不同（7_000 / 9_000）
    const fetchMock = vi.fn(async () => {
      轮 += 1
      return 轮 === 1 ? chatResponse({ promptTokens: 7_000, toolCall: true }) : chatResponse({ promptTokens: 9_000 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    try {
      await new AgentRunner().run({
        prompt: '跑一次工具再回答',
        sessionId: 's1',
        logFile,
        llm,
        decision,
        tools: [tool('bash')],
        compact: 预算,
      })
      const events = (await EventLog.restore(logFile)).snapshot().filter((e) => e.type === 'context/report')
      expect(events.map((e) => (e.type === 'context/report' ? e.tokens : -1)), '两次请求两条、各报各的').toEqual([7_000, 9_000])
      expect(fetchMock, '次数与 mock 真被调用的次数一致').toHaveBeenCalledTimes(2)
    } finally {
      await decision.fiber.dispose()
    }
  })

  it('没配压缩预算 ⇒ 仍报 tokens，但不报 window/threshold（不猜窗口）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const fetchMock = vi.fn(async () => chatResponse({ promptTokens: 3_000 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    try {
      await new AgentRunner().run({ prompt: '问一句', sessionId: 's1', logFile, llm, decision, tools: [tool('bash')] })
      const events = (await EventLog.restore(logFile)).snapshot().filter((e) => e.type === 'context/report')
      expect(events).toHaveLength(1)
      const e = events[0]!
      if (e.type !== 'context/report') throw new Error('unreachable')
      expect(e.tokens).toBe(3_000)
      expect('window' in e, '没有预算就别编一个窗口给宿主').toBe(false)
      expect('threshold' in e).toBe(false)
    } finally {
      await decision.fiber.dispose()
    }
  })
})

describe('压缩前临界预警：模型要知道「历史快被压缩了」', () => {
  it('★ 水位越过阈值 × CONTEXT_WARN_RATIO ⇒ 注入一条静态预警块（模型可见），且只注入一次', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    // ⚠ 预警判据吃的是 **`measureContextTokens` 算出来的账**（首次请求前没有锚点 ⇒ 纯字符估算
    // `chars / 4`），**不是** mock 回的 `prompt_tokens`（那是请求**之后**才知道的）。所以要让水位
    // 落在「预警区」必须让**历史真的那么大**：窗口 100k、阈值 100k、预警线 90k ⇒ 塞 368_000 字符
    // （≈92k token），既跨过 0.9 又没到 100k（这样量到的是「预警」而不是「压缩」）。
    const 小预算 = { contextWindowTokens: 100_000, reserveOutputTokens: 0, bufferTokens: 0, keepMessages: 40 }
    let 轮 = 0
    const fetchMock = vi.fn(async () => {
      轮 += 1
      // 第一轮要工具（制造第二次请求），第二轮收尾 —— 两次请求都在预警区内
      return 轮 === 1 ? chatResponse({ promptTokens: 19_500, toolCall: true }) : chatResponse({ promptTokens: 19_600 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    try {
      await new AgentRunner().run({
        prompt: `跑一次工具${'x'.repeat(368_000)}`,
        sessionId: 's1',
        logFile,
        llm,
        decision,
        tools: [tool('bash')],
        compact: 小预算,
      })
      const log = await EventLog.restore(logFile)
      const 注入 = log.snapshot().filter((e) => e.type === 'context/injected' && e.content === CONTEXT_WARN_BLOCK)
      expect(注入, '两次请求都在预警区，但块只该注入一次（去重靠静态文案）').toHaveLength(1)
      // 预警块必须**真的进模型看得见的位置**：fold 后的 user/context 消息里有它
      expect(
        log.state.messages.some((m) => m.role === 'user' && m.source === 'context' && m.content === CONTEXT_WARN_BLOCK),
        '注入事件要能在投影里找到（否则模型看不见，等于没提醒）',
      ).toBe(true)
      // 阴性对照：这次 run 不该压缩（水位没到阈值）
      expect(log.snapshot().filter((e) => e.type === 'compaction/summary'), '本判据要的是预警，不是压缩').toHaveLength(0)
    } finally {
      await decision.fiber.dispose()
    }
  })

  it('水位远低于预警线 ⇒ 一条都不注入（阴性对照：别每轮都刷提醒）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const fetchMock = vi.fn(async () => chatResponse({ promptTokens: 100 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    try {
      await new AgentRunner().run({
        prompt: '问一句',
        sessionId: 's1',
        logFile,
        llm,
        decision,
        tools: [tool('bash')],
        compact: 预算,
      })
      const log = await EventLog.restore(logFile)
      expect(log.snapshot().filter((e) => e.type === 'context/injected' && e.content === CONTEXT_WARN_BLOCK)).toHaveLength(0)
    } finally {
      await decision.fiber.dispose()
    }
  })

  it('预警线本身：CONTEXT_WARN_RATIO = 0.9（独立字面量，避免判据拿被测常量当边界）', () => {
    expect(CONTEXT_WARN_RATIO).toBe(0.9)
  })
})
