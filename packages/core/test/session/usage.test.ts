import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { SessionEvent } from '../../src/session/event/schema.ts'
import { sumExtractResults, sumSideCalls, sumUsage } from '../../src/session/usage.ts'

/**
 * usage 持久化（spec/session-event.md「演进加入：message/assistant 的 usage」）。
 *
 * 动机（dsh 对照）：token 用量此前只在**进程内**用于预算计数与估算器校准，**不落日志**——
 * 「这次 run 烧了多少 token」算不出来，批阅/成本/跨 run 分析全无数据。
 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-usage-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const base = { sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'message/assistant', content: [] } as const
/** assistant 事件构造（两处 describe 共用）。 */
const ev = (usage?: { promptTokens: number; completionTokens: number; cachedTokens?: number; reasoningTokens?: number }): SessionEvent =>
  ({ sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'message/assistant', content: [], ...(usage ? { usage } : {}) } as SessionEvent)


describe('契约：message/assistant.usage（可选）', () => {
  it('带 usage → 通过校验（且字段不被 zod 剥掉）', () => {
    const parsed = SessionEvent.parse({ ...base, usage: { promptTokens: 10, completionTokens: 3 } })
    expect(parsed.type === 'message/assistant' && parsed.usage).toEqual({ promptTokens: 10, completionTokens: 3 })
  })

  it('不带 usage → 仍合法（老日志 / provider 未回：**不伪造 0**）', () => {
    const parsed = SessionEvent.parse({ ...base })
    expect(parsed.type === 'message/assistant' && parsed.usage).toBeUndefined()
  })

  it('非法 usage（负数 / 小数）→ 拒绝（fail loud，不静默截断）', () => {
    expect(() => SessionEvent.parse({ ...base, usage: { promptTokens: -1, completionTokens: 0 } })).toThrow()
    expect(() => SessionEvent.parse({ ...base, usage: { promptTokens: 1.5, completionTokens: 0 } })).toThrow()
  })
})

describe('sumUsage（读侧聚合原语）', () => {

  it('累加有 usage 的 assistant；缺 usage 的不计入（不伪造 0）', () => {
    const totals = sumUsage([ev({ promptTokens: 100, completionTokens: 20 }), ev(), ev({ promptTokens: 50, completionTokens: 5 })])
    expect(totals).toEqual({ requests: 3, withUsage: 2, promptTokens: 150, completionTokens: 25, totalTokens: 175 })
  })

  it('非 assistant 事件不影响；空日志 → 全 0', () => {
    const user = { sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'message/user', content: 'x' } as SessionEvent
    expect(sumUsage([user])).toEqual({ requests: 0, withUsage: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 })
  })
})

describe('runner E2E：usage 真落日志', () => {
  it('★ 非流式：mock LLM 回 usage → 每轮 message/assistant 带 usage，sumUsage 合计正确', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '答复' } }],
      usage: { prompt_tokens: 120, completion_tokens: 8 },
    }), { status: 200 })) as unknown as typeof fetch
    await new AgentRunner().run({
      prompt: 'hi', sessionId: 's1', logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
    })
    const log = await EventLog.restore(logFile)
    const assistant = log.snapshot().find((e) => e.type === 'message/assistant')
    expect(assistant?.type === 'message/assistant' ? assistant.usage : undefined).toEqual({ promptTokens: 120, completionTokens: 8 })
    expect(sumUsage(log.snapshot()).totalTokens).toBe(128)
    await decision.fiber.dispose()
  }, 30_000)

  it('★ 流式：末块带 usage → 同样落盘（流式路径不是缺口）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const sse = [
      'data: {"choices":[{"index":0,"delta":{"content":"你"}}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"content":"好"},"finish_reason":"stop"}],"usage":{"prompt_tokens":30,"completion_tokens":2}}\n\n',
      'data: [DONE]\n\n',
    ]
    const fetchMock = vi.fn(async () => new Response(sse.join(''), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })) as unknown as typeof fetch
    await new AgentRunner().run({
      prompt: 'hi', sessionId: 's1', logFile, stream: true,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
    })
    const log = await EventLog.restore(logFile)
    expect(sumUsage(log.snapshot())).toMatchObject({ withUsage: 1, promptTokens: 30, completionTokens: 2 })
    await decision.fiber.dispose()
  }, 30_000)
})

/**
 * 缓存 / 思维 token（spec/session-event.md 演进节「缓存 token」）。
 * 字段名来自**真 provider 探针**（非猜测）：
 *   {"prompt_tokens":35,"completion_tokens":16,"total_tokens":51,
 *    "prompt_tokens_details":{"cached_tokens":0},
 *    "completion_tokens_details":{"reasoning_tokens":16}}
 */
describe('usage 扩展：cachedTokens / reasoningTokens（可选，字段名来自真探针）', () => {
  it('契约：可选字段合法；缺省不写（不伪造 0）；负值拒绝', () => {
    const p = SessionEvent.parse({ ...base, usage: { promptTokens: 10, completionTokens: 3, cachedTokens: 8, reasoningTokens: 2 } })
    expect(p.type === 'message/assistant' && p.usage).toEqual({ promptTokens: 10, completionTokens: 3, cachedTokens: 8, reasoningTokens: 2 })
    const noCache = SessionEvent.parse({ ...base, usage: { promptTokens: 10, completionTokens: 3 } })
    expect(noCache.type === 'message/assistant' && noCache.usage?.cachedTokens).toBeUndefined()
    expect(() => SessionEvent.parse({ ...base, usage: { promptTokens: 1, completionTokens: 0, cachedTokens: -1 } })).toThrow()
  })

  it('sumUsage：只在**存在时**累加（缺失不当 0 摊进均值）；cache 命中率可算', () => {
    const totals = sumUsage([
      ev({ promptTokens: 100, completionTokens: 20 }),
      ev({ promptTokens: 200, completionTokens: 5 }),
    ])
    expect(totals.cachedTokens).toBeUndefined() // 全都缺 → 不伪造 0
    const mixed = sumUsage([
      ev({ promptTokens: 100, completionTokens: 20, cachedTokens: 60 }),
      ev({ promptTokens: 200, completionTokens: 5 }),
      ev({ promptTokens: 50, completionTokens: 1, cachedTokens: 50, reasoningTokens: 7 }),
    ])
    expect(mixed).toMatchObject({ cachedTokens: 110, reasoningTokens: 7, promptTokens: 350, totalTokens: 376 })
  })

  it('★ runner E2E：真 provider 形态的响应（带 details）→ 两个新字段都落盘', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
      usage: {
        prompt_tokens: 35, completion_tokens: 16, total_tokens: 51,
        prompt_tokens_details: { cached_tokens: 32 },
        completion_tokens_details: { reasoning_tokens: 16 },
      },
    }), { status: 200 })) as unknown as typeof fetch
    await new AgentRunner().run({
      prompt: 'hi', sessionId: 's1', logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
    })
    const log = await EventLog.restore(logFile)
    expect(sumUsage(log.snapshot())).toMatchObject({ cachedTokens: 32, reasoningTokens: 16, promptTokens: 35, completionTokens: 16 })
    await decision.fiber.dispose()
  }, 30_000)
})

// ---------------------------------------------------------------------------
// 旁路调用的账（`P1-39` 步一，2026-10-21）：`sumUsage` 只认 `message/assistant`，
// 而记忆提取是 turn 边界的一次**独立请求** ⇒ 它的账此前不进任何聚合，唯一的账单出口
// 系统性少算它。这里把「另一个口径」钉住：**与对话账分字段**，绝不并进 requests。
// ---------------------------------------------------------------------------

describe('sumSideCalls：旁路调用的 token 账（与对话账分口径）', () => {
  const 事件 = (extra: Record<string, unknown>): SessionEvent => ({
    sessionId: 's1', seq: 1, ts: '2026-10-21T00:00:00.000Z', ...extra,
  } as SessionEvent)

  it('★ 有 usage 记数；没有 usage 时**只说这次调用发生过**（calls 加、withUsage 不加）', () => {
    const s = sumSideCalls([
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], usage: { promptTokens: 900, completionTokens: 30 }, model: 'm' }),
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], error: 'boom' }),
    ])
    expect(s.calls, '两次旁路调用都算').toBe(2)
    expect(s.withUsage, '只有一次拿到账').toBe(1)
    expect(s.promptTokens).toBe(900)
    expect(s.completionTokens).toBe(30)
    expect(s.totalTokens, '合计 = prompt + completion（与 sumUsage 同口径）').toBe(930)
  })

  it('★ 不并进对话账：`sumUsage` 对同一条事件序列**一点不变**（分母不能混）', () => {
    const 序列 = [事件({
      type: 'message/assistant', content: [{ type: 'text', text: 'x' }],
      usage: { promptTokens: 100, completionTokens: 10 },
    })]
    const 对话 = sumUsage(序列)
    const 旁路账 = sumSideCalls(序列)
    expect(对话.requests, 'assistant 轮数只数对话').toBe(1)
    expect(旁路账.calls, '旁路口径里没有对话轮').toBe(0)
  })

  it('★ 缓存命中没报就保持 undefined（不伪造 0% —— 同 sumUsage 的纪律）', () => {
    const s = sumSideCalls([
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], usage: { promptTokens: 5, completionTokens: 5 } }),
    ])
    expect(s.cachedTokens).toBeUndefined()
  })

  /**
   * 2026-10-23：**「没账」与「抛错」分开数**。真日志现场：85 份日志 74 次提取，`withUsage` 只有 6——
   * 68 次没账里 65 次是**早于用量字段的老日志**（字段压根不存在）、3 次是 `error`。
   * 原来一律报「没拿到 usage」⇒ 读的人会去查 provider，而 65 次该查的是「那条日志写的时候还没这字段」。
   *
   * 抛错那档现在挂在**结果**口径（`sumExtractResults.errored`）上——同一个数不该在一屏出现两次。
   */
  it('★ 没有 usage 且没有 error（老日志）⇒ 只进 calls、不进 withUsage', () => {
    const s = sumSideCalls([
      事件({ type: 'memory/extract', ignorable: true, admitted: ['k'], rejected: [] }),
    ])
    expect(s.calls).toBe(1)
    expect(s.withUsage, '「没拿到账」与「用了 0」是两回事').toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 提取**结果**的分档（2026-10-23，`spec/a4-memory.md` 演进「三种空结果」）：
// 「候选为空」曾是**一个值**，背后却是四件不同的事。写侧把它一把推成 `failedClosed`，
// 于是 85 份真日志 74 次提取里 17 次（23%）背着「解析失败」的罪名——真端点探针 14 次 0 次失败。
// ---------------------------------------------------------------------------

describe('sumExtractResults：提取结果的五档（互斥，之和 = 提取次数）', () => {
  const 事件 = (extra: Record<string, unknown>): SessionEvent => ({
    sessionId: 's1', seq: 1, ts: '2026-10-23T00:00:00.000Z', ...extra,
  } as SessionEvent)
  const 拒 = [{ key: 'k', reason: '与项目无关' }]

  it('★ 五种形态各进各的档——尤其「模型判无内容」不许算成「输出不可用」', () => {
    const r = sumExtractResults([
      事件({ type: 'memory/extract', ignorable: true, admitted: ['a'], rejected: [] }),
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: 拒 }),
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], emptyResult: true }),
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], failedClosed: true }),
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], error: 'boom' }),
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [] }),
    ])
    expect(r).toEqual({ admitted: 1, allRejected: 1, empty: 1, unusable: 1, errored: 1, unlabeled: 1 })
  })

  it('★ 判据自检：五档 + 未标注才是全部（任一档漏数都会在这里露出来）', () => {
    const 事件们 = [
      事件({ type: 'memory/extract', ignorable: true, admitted: ['a'], rejected: [] }),
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: 拒 }),
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], emptyResult: true }),
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], failedClosed: true }),
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], error: 'boom' }),
      // 非旁路事件一个都不该被数进来
      事件({ type: 'message/assistant', content: [{ type: 'text', text: 'x' }] }),
    ]
    const r = sumExtractResults(事件们)
    const 总 = r.admitted + r.allRejected + r.empty + r.unusable + r.errored + r.unlabeled
    expect(总, '分档必须是划分（不重不漏）').toBe(事件们.filter((e) => e.type === 'memory/extract').length)
  })

  /**
   * 2026-10-31 合并时补：`compaction/summary` 也登记进了 `旁路事件` ⇒ `sumSideCalls().calls`
   * **比提取次数大**。两个口径的分母不同不是 bug，但必须钉住——否则后人会拿
   * 「五档之和 ≠ 旁路调用次数」当成分档漏数去修一个不存在的洞。
   */
  it('★ 事件集掺一条 `compaction/summary` ⇒ 分档总数不变，`sumSideCalls().calls` 恰好大 1', () => {
    const 事件们 = [
      事件({ type: 'memory/extract', ignorable: true, admitted: ['a'], rejected: [] }),
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], emptyResult: true }),
      事件({ type: 'compaction/summary', summarySource: 'llm', summary: '摘要', usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } }),
    ]
    const r = sumExtractResults(事件们)
    const 总 = r.admitted + r.allRejected + r.empty + r.unusable + r.errored + r.unlabeled
    expect(总, '摘要不是提取，不进任何一档').toBe(2)
    expect(sumSideCalls(事件们).calls, '账的口径含摘要，结果口径不含').toBe(3)
  })

  it('★ 抛错优先：既带 error 又带 failedClosed（不该出现，出现也只有一个档）', () => {
    const r = sumExtractResults([
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], error: 'boom', failedClosed: true }),
    ])
    expect(r.errored).toBe(1)
    expect(r.unusable, '同一件事不数两次').toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 2026-10-31：压缩摘要那次 LLM 调用也进旁路口径（spec/session-event.md 演进节）。
// 与 memory/extract **同构**：它是 turn 内的一次独立请求，此前完全没账 ⇒ `daluo usage` 系统性少算。
// ---------------------------------------------------------------------------

describe('sumSideCalls：压缩摘要的账（2026-10-31）', () => {
  const 事件 = (extra: Record<string, unknown>): SessionEvent => ({
    sessionId: 's1', seq: 1, ts: '2026-10-31T00:00:00.000Z', ...extra,
  } as SessionEvent)
  const 压缩 = (usage?: { promptTokens: number; completionTokens: number }): SessionEvent =>
    事件({ type: 'compaction/summary', summary: '摘要', summarySource: 'llm', keepMessages: 1, shadowedToolCallIds: [], ...(usage !== undefined ? { usage, model: 'm-1' } : {}) })

  it('★ 带 usage 的压缩事件进旁路账（不并进对话账）', () => {
    const 序列 = [压缩({ promptTokens: 400, completionTokens: 60 })]
    const s = sumSideCalls(序列)
    expect(s.calls).toBe(1)
    expect(s.withUsage).toBe(1)
    expect(s.promptTokens).toBe(400)
    expect(s.completionTokens).toBe(60)
    expect(s.totalTokens).toBe(460)
    expect(sumUsage(序列).requests, '对话轮数不受影响').toBe(0)
  })

  it('没 usage 的压缩（规则摘要 / 老日志）⇒ 只算一次调用、不算有账', () => {
    const s = sumSideCalls([压缩()])
    expect(s.calls).toBe(1)
    expect(s.withUsage).toBe(0)
    // 2026-10-31 合并：`errored` 已从**账**口径挪到**结果**口径（`ExtractResultTotals`）——
    // 账行只说账，抛错在 `daluo usage` 的「提取结果」行单独现身。这条钉住「别再长回来」。
    expect('errored' in s, '账口径不再有 errored（挪去结果口径了）').toBe(false)
  })

  it('两族旁路调用合并在同一口径里（记忆提取 + 压缩摘要）', () => {
    const s = sumSideCalls([
      事件({ type: 'memory/extract', ignorable: true, admitted: [], rejected: [], usage: { promptTokens: 100, completionTokens: 10 } }),
      压缩({ promptTokens: 200, completionTokens: 20 }),
    ])
    expect(s.calls).toBe(2)
    expect(s.withUsage).toBe(2)
    expect(s.totalTokens).toBe(330)
  })
})
