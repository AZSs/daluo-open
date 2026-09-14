import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { SessionEvent } from '../../src/session/event/schema.ts'
import { sumUsage } from '../../src/session/usage.ts'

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
  const ev = (usage?: { promptTokens: number; completionTokens: number }): SessionEvent =>
    ({ sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'message/assistant', content: [], ...(usage ? { usage } : {}) } as SessionEvent)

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
