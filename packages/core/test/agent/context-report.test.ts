import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { CONTEXT_WARN_BLOCK, CONTEXT_WARN_RATIO } from '../../src/agent/request-step.ts'
import { contextPressureBand, contextPressureEnabled, contextPressurePart } from '../../src/agent/context-pressure.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { contextThresholdTokens, contextWindowOf } from '../../src/session/context-budget.ts'
import { TokenEstimator } from '../../src/session/token-estimator.ts'
import type { Tool } from '../../src/agent/tool.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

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

/**
 * `V-02`：**上下文压力档位提示**（spec/system-prompt.md 演进「上下文压力档位」）。
 *
 * 判据用「provider 锚点」精确控制水位：种子日志里放一条带 `usage.promptTokens` 的 assistant，
 * 下一次请求的 `measureContextTokens` 就以它为锚点（`promptTokens ≈ 锚点 + 之后新增的少量消息`），
 * 不必塞几十万字符就能落在 60/80/90 档。阈值 = `contextThresholdTokens`（窗口 − 输出预留 − buffer），
 * 与压缩同一口径。
 */
describe('上下文压力档位提示（V-02）', () => {
  const 大预算 = { contextWindowTokens: 200_000, reserveOutputTokens: 20_000, bufferTokens: 13_000, keepMessages: 40 }
  const 阈值 = contextThresholdTokens(大预算) // 167_000
  const 窗口 = contextWindowOf(大预算)         // 200_000

  afterEach(() => {
    delete process.env['DALUO_CONTEXT_PRESSURE']
  })

  /**
   * 种子日志：一条带 usage 的 assistant = provider 锚点。
   * 下一次请求的整请求估算 `promptTokens ≈ 锚点 + delta（种子 assistant 之后的少量消息）`。
   */
  async function seedAnchoredLog(promptTokens: number): Promise<string> {
    const file = await tempLogFile()
    const log = await EventLog.create(file)
    const ts = '2026-11-29T00:00:00.000Z'
    await log.append({ sessionId: 's1', seq: 1, ts, type: 'session/created' } as SessionEvent)
    await log.append({ sessionId: 's1', seq: 2, ts, type: 'message/user', content: '历史问题' } as SessionEvent)
    await log.append({
      sessionId: 's1', seq: 3, ts, type: 'message/assistant',
      content: [{ type: 'text', text: '历史答复' }],
      usage: { promptTokens, completionTokens: 5 },
    } as SessionEvent)
    return file
  }

  /** 捕获每次请求体；第一轮要工具（制造第二次请求），第二轮收尾。 */
  function 两轮(usage1: number, usage2: number): { mock: typeof fetch; bodies: string[] } {
    const bodies: string[] = []
    let 轮 = 0
    const mock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(init.body as string)
      轮 += 1
      return 轮 === 1 ? chatResponse({ promptTokens: usage1, toolCall: true }) : chatResponse({ promptTokens: usage2 })
    }) as unknown as typeof fetch
    return { mock, bodies }
  }

  /** 压力块的注入事件（按 seq 序）。 */
  async function 压力注入(file: string) {
    const log = await EventLog.restore(file)
    return log.snapshot().filter(
      (e) => e.type === 'context/injected' && e.content.includes('[context:context-pressure]'),
    ) as Extract<SessionEvent, { type: 'context/injected' }>[]
  }

  it('[AC-1] 跨 60% 注入一块；同档第二轮零新增', async () => {
    const logFile = await seedAnchoredLog(Math.round(阈值 * 0.62)) // 62% ⇒ 60 档
    const decision = new Context()
    const { mock, bodies } = 两轮(Math.round(阈值 * 0.62), Math.round(阈值 * 0.62))
    try {
      await new AgentRunner().run({
        prompt: '继续', sessionId: 's1', logFile, decision,
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, mock),
        tools: [tool('bash')],
        compact: 大预算,
      })
      const 注入 = await 压力注入(logFile)
      expect(注入, '两轮都在 60 档，但同文本只该注入一次').toHaveLength(1)
      expect(注入[0]!.content).toContain('60%')
      expect(注入[0]!.content, '分母是压缩阈值（不是 raw window）').toContain(`压缩阈值 ${阈值}`)
      expect(注入[0]!.content, '不写 raw window（否则会被读成 80%×窗口）').not.toContain(String(窗口))
      expect(注入[0]!.content, '带「压缩后以实际用量为准」的静态提醒').toContain('以压缩后的实际用量为准')
      expect(注入[0]!.content, '不带精确用量（否则每轮都变）').not.toContain('62%')
      // 模型看得见：fold 投影里有这条 context 消息；第二轮请求里也只有一份（去重生效）
      const log = await EventLog.restore(logFile)
      expect(log.state.messages.some((m) => m.role === 'user' && m.source === 'context' && m.content.includes('[context:context-pressure]'))).toBe(true)
      expect(bodies).toHaveLength(2)
      expect(bodies[1]!.split('context-pressure').length - 1, '第二轮请求里仍只一份').toBe(1)
    } finally {
      await decision.fiber.dispose()
    }
  })

  it('[AC-2] 跨到 80% 追加新块，且不重写历史（60 档那条仍在）', async () => {
    const 锚点60 = Math.round(阈值 * 0.62)
    const 锚点80 = Math.round(阈值 * 0.82)
    const logFile = await seedAnchoredLog(锚点60)
    const decision = new Context()
    // 第一轮 60 档；它回的 usage 把第二轮锚点抬到 80 档
    const { mock, bodies } = 两轮(锚点80, 锚点80)
    try {
      await new AgentRunner().run({
        prompt: '继续', sessionId: 's1', logFile, decision,
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, mock),
        tools: [tool('bash')],
        compact: 大预算,
      })
      const 注入 = await 压力注入(logFile)
      expect(注入.map((e) => e.content.match(/\d+% 档/)?.[0]), '60 → 80 各一条').toEqual(['60% 档', '80% 档'])
      expect(注入[0]!.seq, '历史只追加、不重写').toBeLessThan(注入[1]!.seq)
      // 第一轮请求只有 60；第二轮请求同时带 60（历史）与 80（新块）
      expect(bodies[0]).toContain('60% 档')
      expect(bodies[0]).not.toContain('80% 档')
      expect(bodies[1]).toContain('60% 档')
      expect(bodies[1]).toContain('80% 档')
      // 90 档与既有 0.9 预警同点，E2E 不单独跑；纯函数直接钉「取最高满足档」与边界，
      // 否则「90 永远不可达」这类错在 E2E 里看不出来。
      expect(contextPressureBand(阈值 * 0.95, 阈值)).toBe(90)
      expect(contextPressureBand(阈值 * 0.79, 阈值)).toBe(60)
    } finally {
      await decision.fiber.dispose()
    }
  })

  it('[AC-3] 低于 60% 或窗口未知（无 compactBudget）⇒ 零注入', async () => {
    // ① 低于 60%：锚点只有 12%
    const 低水位 = await seedAnchoredLog(Math.round(阈值 * 0.12))
    const decision = new Context()
    const { mock: 低mock } = 两轮(1_000, 1_000)
    try {
      await new AgentRunner().run({
        prompt: '继续', sessionId: 's1', logFile: 低水位, decision,
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, 低mock),
        tools: [tool('bash')],
        compact: 大预算,
      })
      expect(await 压力注入(低水位)).toHaveLength(0)
    } finally {
      await decision.fiber.dispose()
    }

    // ② 窗口未知：不传 compactBudget（即便锚点已 82%，也不许按缺省窗口编一个档位）
    const 高水位 = await seedAnchoredLog(Math.round(阈值 * 0.82))
    const decision2 = new Context()
    const { mock: 高mock } = 两轮(1_000, 1_000)
    try {
      await new AgentRunner().run({
        prompt: '继续', sessionId: 's1', logFile: 高水位, decision: decision2,
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, 高mock),
        tools: [tool('bash')],
      })
      expect(await 压力注入(高水位)).toHaveLength(0)
    } finally {
      await decision2.fiber.dispose()
    }
  })

  it('[AC-4] 开关 DALUO_CONTEXT_PRESSURE=0 ⇒ 请求逐字节回到「无此功能」', async () => {
    const runOnce = async (logFile: string): Promise<string> => {
      const decision = new Context()
      const bodies: string[] = []
      const mock = vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(init.body as string)
        return chatResponse({ promptTokens: 5_000 })
      }) as unknown as typeof fetch
      try {
        await new AgentRunner().run({
          prompt: '继续', sessionId: 's1', logFile, decision,
          llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, mock),
          tools: [tool('bash')],
          compact: 大预算,
        })
      } finally {
        await decision.fiber.dispose()
      }
      expect(bodies).toHaveLength(1)
      return bodies[0]!
    }

    // 关掉开关 + 高水位（若开关无效，这一跑会注入 80 档）
    process.env['DALUO_CONTEXT_PRESSURE'] = '0'
    const 关掉 = await runOnce(await seedAnchoredLog(Math.round(阈值 * 0.82)))
    expect(关掉).not.toContain('context-pressure')

    // 对照：开关打开、但水位低于 60% ⇒ 同样零注入 ⇒ 两份请求体必须逐字节相同。
    // （「无此功能」= 该功能在任何档位都不加字节；低水位这一跑正是那个基准。）
    delete process.env['DALUO_CONTEXT_PRESSURE']
    const 开着但低水位 = await runOnce(await seedAnchoredLog(Math.round(阈值 * 0.12)))
    expect(关掉, '开关关掉 = 逐字节回到无此功能').toBe(开着但低水位)

    // 旋钮坏值 fail loud（同 `DALUO_AUTO_RECALL` 族）：静默当开会做出「关了却没关」的对照实验。
    expect(() => contextPressureEnabled({ DALUO_CONTEXT_PRESSURE: 'abc' })).toThrow(/不认识/)

    // **无预算时坏值也必须 fail loud**（P2 审查修复）：旧实现先短路 `compactBudget !== undefined`
    // 再校验开关，于是 `=abc` + 没有预算 = 静默放行。开关校验必须在预算判断之外。
    process.env['DALUO_CONTEXT_PRESSURE'] = 'abc'
    const 坏值日志 = await seedAnchoredLog(1_000)
    const 坏值decision = new Context()
    const 坏值mock = vi.fn(async () => chatResponse({ promptTokens: 1_000 })) as unknown as typeof fetch
    try {
      await expect(new AgentRunner().run({
        prompt: '继续', sessionId: 's1', logFile: 坏值日志, decision: 坏值decision,
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, 坏值mock),
      }), '没配预算也必须校验旋钮坏值').rejects.toThrow(/DALUO_CONTEXT_PRESSURE/)
    } finally {
      delete process.env['DALUO_CONTEXT_PRESSURE']
      await 坏值decision.fiber.dispose()
    }
  })

  it('[AC-5] 跨 60→80 只追加压力小文本：日期等静态块不随跨档重发', async () => {
    const 锚点60 = Math.round(阈值 * 0.62)
    const 锚点80 = Math.round(阈值 * 0.82)
    const logFile = await seedAnchoredLog(锚点60)
    const decision = new Context()
    const { mock, bodies } = 两轮(锚点80, 锚点80)
    try {
      await new AgentRunner().run({
        prompt: '继续', sessionId: 's1', logFile, decision,
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, mock),
        tools: [tool('bash')],
        compact: 大预算,
        env: { date: '2026-11-29' },
      })
      const log = await EventLog.restore(logFile)
      const 注入 = log.snapshot().filter((e): e is Extract<SessionEvent, { type: 'context/injected' }> => e.type === 'context/injected')
      const 压力 = 注入.filter((e) => e.content.includes('[context:context-pressure]'))
      const 日期 = 注入.filter((e) => e.content.includes('当前日期：'))
      // P1 的核心：压力独立成小事件 ⇒ 静态块只随主块注入一次，不因跨档重发
      expect(日期, '静态块（date）只追加一次').toHaveLength(1)
      expect(压力.map((e) => e.content.match(/\d+% 档/)?.[0]), '两次跨档各一条压力小事件').toEqual(['60% 档', '80% 档'])
      for (const e of 压力) {
        expect(e.content, '压力事件不含静态块内容').not.toContain('当前日期：')
        expect(e.content.length, '只有档位+建议，几十字量级').toBeLessThan(400)
      }
      // 请求体 2：日期出现一次、两条压力文本各一次 —— 跨档没有把整段静态块重发一遍
      expect(bodies[1]!.split('当前日期：').length - 1, '请求体里日期只出现一次').toBe(1)
      expect(bodies[1]!.split('60% 档').length - 1).toBe(1)
      expect(bodies[1]!.split('80% 档').length - 1).toBe(1)
    } finally {
      await decision.fiber.dispose()
    }
  })

  it('[AC-6] 档位边界：恰好 60/80/90 触发；NaN / threshold<=0 ⇒ undefined', () => {
    expect(contextPressureBand(60, 100)).toBe(60)
    expect(contextPressureBand(80, 100)).toBe(80)
    expect(contextPressureBand(90, 100)).toBe(90)
    expect(contextPressureBand(59.99, 100), '差一点不算').toBeUndefined()
    expect(contextPressureBand(Number.NaN, 100)).toBeUndefined()
    expect(contextPressureBand(100, 0)).toBeUndefined()
    expect(contextPressureBand(100, -1)).toBeUndefined()
    expect(contextPressureBand(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBeUndefined()
  })

  it('[AC-7] 压力分子含静态 system + 工具面开销（不是只看历史）', async () => {
    // 无锚点（首次请求）⇒ `measureContextTokens` 走纯字符估算：历史 + system + 工具定义。
    // tokenEstimator 强制 1 token/char（`TokenEstimator(1)`）⇒ 工具面 120k 字符 ≈ 120k token。
    // 阈值 200k：小工具面（只有 system）远低于 60%；大工具面跨进 60 档。
    const 大工具 = (name: string): Tool => ({
      name,
      description: 'x'.repeat(10_000),
      readOnly: true,
      parameters: { type: 'object', properties: {} },
      run: async () => ({ kind: 'success', output: 'ok' }),
    })
    const 预算200k = { contextWindowTokens: 200_000, reserveOutputTokens: 0, bufferTokens: 0, keepMessages: 40 }

    const 跑 = async (tools: Tool[]): Promise<{ file: string; 压力数: number }> => {
      // 每次全新日志 = 无 usage 锚点 ⇒ 纯估算；每次新 estimator（避免 observe 更新）
      const file = await tempLogFile()
      const decision = new Context()
      const mock = vi.fn(async () => chatResponse({ promptTokens: 1_000 })) as unknown as typeof fetch
      try {
        await new AgentRunner().run({
          prompt: '问一句', sessionId: 's1', logFile: file, decision,
          llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, mock),
          tools,
          compact: 预算200k,
          tokenEstimator: new TokenEstimator(1),
        })
      } finally {
        await decision.fiber.dispose()
      }
      const log = await EventLog.restore(file)
      const 压力数 = log.snapshot().filter(
        (e) => e.type === 'context/injected' && e.content.includes('[context:context-pressure]'),
      ).length
      return { file, 压力数 }
    }

    const 小 = await 跑([tool('bash')])
    expect(小.压力数, '小工具面：只有 system 开销，远低于 60%').toBe(0)
    const 大 = await 跑(Array.from({ length: 12 }, (_, i) => 大工具(`probe_big_${i}`)))
    expect(大.压力数, '大工具面把整请求估算推过 60%（若 overheadChars 被置 0 则这里为 0）').toBe(1)
  })

  it('[AC-8] 文案只出现档位百分比，不混入精确百分比/小数', () => {
    for (const band of [60, 80, 90] as const) {
      const 文本 = contextPressurePart(band, 167_000).text
      // 全部百分比必须**只有**档位那一个；`62.0%` 这类精确值混进来就红。
      expect(文本.match(/\d+(?:\.\d+)?%/g), `band=${band}`).toEqual([`${band}%`])
      expect(文本).not.toMatch(/\d+\.\d+/)
    }
  })
})
