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

describe('两把尺子（issue #43）：`tokens` 是整请求，`historyTokens` 才是与阈值比的那个', () => {
  it('★ 静态开销大时两个数必须分开：historyTokens ≪ mock 回的整请求 tokens（不是同一个数换个名字）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    // 历史只有几十个字符，而 mock 装作 provider 回了 12_000 的**整请求** prompt（= 静态 system + 工具的
    // 开销很大）。若实现里 `historyTokens` 拿的是 `response.usage.promptTokens`，这条会**逐字相等**而红。
    const fetchMock = vi.fn(async () => chatResponse({ promptTokens: 12_000 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    try {
      await new AgentRunner().run({
        prompt: '问一句',
        sessionId: 's1', logFile, llm, decision,
        tools: [tool('bash')],
        compact: 预算,
      })
      const e = (await EventLog.restore(logFile)).snapshot().find((x) => x.type === 'context/report')
      if (e?.type !== 'context/report') throw new Error('unreachable')
      expect(e.tokens, '整请求口径 = provider 实测').toBe(12_000)
      expect(typeof e.historyTokens, '有预算 ⇒ 与 threshold 同源的那个数必须在').toBe('number')
      expect(e.historyTokens!).toBeLessThan(1_000) // 历史只有几十字符 ⇒ 估算个位/十位 token
      expect(e.historyTokens!, '两个数同值时这条就没有分辨力了').not.toBe(e.tokens)
      expect(e.threshold).toBe(contextThresholdTokens(预算))
    } finally {
      await decision.fiber.dispose()
    }
  })

  it('★ 真压缩场景：整请求读数远超阈值，historyTokens 仍按历史走（且确实问过 reclaim 闸）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    // 窗口 100k / 阈值 100k：塞 500_000 字符（≈125k token）⇒ 历史真越阈值 ⇒ 闸一定会被问一次。
    const 小预算 = { contextWindowTokens: 100_000, reserveOutputTokens: 0, bufferTokens: 0, keepMessages: 40 }
    // provider 回的整请求读数**永远** 200_000（远超阈值）——若 historyTokens 取它，下面的断言全红
    const fetchMock = vi.fn(async () => chatResponse({ promptTokens: 200_000 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    try {
      await new AgentRunner().run({
        prompt: `长历史${'x'.repeat(500_000)}`,
        sessionId: 's1', logFile, llm, decision,
        tools: [tool('bash')],
        compact: 小预算,
      })
      const log = await EventLog.restore(logFile)
      const reports = log.snapshot().filter((e) => e.type === 'context/report')
      const reclaims = log.snapshot().filter((e) => e.type === 'compaction/reclaim')
      expect(reports.length).toBeGreaterThan(0)
      for (const r of reports) {
        if (r.type !== 'context/report') continue
        expect(r.tokens).toBe(200_000)
        expect(r.historyTokens, '历史口径不该等于 provider 的整请求数').not.toBe(200_000)
        // 越过阈值 ⇒ 该轮必须问过 reclaim 闸（提交与否都留痕，spec/compaction.md 演进）
        if (typeof r.historyTokens === 'number' && typeof r.threshold === 'number' && r.historyTokens > r.threshold) {
          expect(reclaims.length, 'historyTokens > threshold ⇒ 必有 compaction/reclaim').toBeGreaterThan(0)
        }
      }
      expect(reclaims.length, '历史越了阈值 ⇒ 闸至少被问过一次').toBeGreaterThan(0)
      // **同源自证**（实测：本场景下压不掉，reason=no-reclaim，beforeTokens 与 report 的 historyTokens
      // 逐字相同）：两个数出自同一次 `measureContextTokens`，不是两份各算一次的账。
      const 第一条裁决 = reclaims[0]
      const 首条报告 = reports[0]
      if (第一条裁决?.type === 'compaction/reclaim' && 首条报告?.type === 'context/report' && 第一条裁决.committed === false) {
        expect(首条报告.historyTokens, '被拒那一支：历史原样保留 ⇒ 两个数必须相等').toBe(第一条裁决.beforeTokens)
      }
    } finally {
      await decision.fiber.dispose()
    }
  }, 30_000)

  it('没配压缩预算 ⇒ 连 historyTokens 也不带（同 threshold：没有阈值可比就别编一个口径）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const fetchMock = vi.fn(async () => chatResponse({ promptTokens: 3_000 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    try {
      await new AgentRunner().run({ prompt: '问一句', sessionId: 's1', logFile, llm, decision, tools: [tool('bash')] })
      const e = (await EventLog.restore(logFile)).snapshot().find((x) => x.type === 'context/report')
      if (e?.type !== 'context/report') throw new Error('unreachable')
      expect('historyTokens' in e).toBe(false)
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
