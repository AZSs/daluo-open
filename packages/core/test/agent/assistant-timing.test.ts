import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'

import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * **每轮耗时 + 上游 `finish_reason`**（GitHub issue #9，`spec/session-event.md` 演进）。
 *
 * 宿主要的两件事都卡在这两个字段上：①「哪一轮慢」（此前只能拿相邻事件的 `ts` 相减，跨一次工具
 * 往返就把工具时间算进模型账上）；②「输出是不是被截断」（`finish_reason=length` 是唯一直接信号）。
 *
 * **判据的期望值不来自实现**：
 * - `durationMs` 的下界来自**测试自己注入的延迟**（`SLOW_MS`）——「恒 0 也过」的判据等于没判；
 * - `finishReason` 的取值来自**喂给 mock 的响应体**（`tool_calls` / `stop` 两种都要出现，否则常量也能过）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-asst-timing-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const SLOW_MS = 120

/**
 * 按调用次数回预置响应，**每次应答前先拖 SLOW_MS**（真 millisecond 级延迟，不是假时钟：
 * 计时用的是 `Date.now()`，假时钟反而测不出「真量了」）。
 */
function slowSequencedLlm(
  responses: { content?: string | null; toolCalls?: LlmToolCall[]; finishReason?: string | null }[],
): LlmClient {
  let callCount = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(callCount, responses.length - 1)]!
    callCount += 1
    await new Promise((resolve) => setTimeout(resolve, SLOW_MS))
    // `null` = **显式让 provider 不回这个字段**（阴性对照）；缺省才按有没有 tool_calls 推
    const finishReason = r.finishReason === null ? null : (r.finishReason ?? (r.toolCalls ? 'tool_calls' : 'stop'))
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        // `null` 表示「provider 没回这个字段」（阴性对照要用）
        ...(finishReason === null ? {} : { finish_reason: finishReason }),
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

const 助手 = (events: readonly SessionEvent[]): Extract<SessionEvent, { type: 'message/assistant' }>[] =>
  events.filter((e): e is Extract<SessionEvent, { type: 'message/assistant' }> => e.type === 'message/assistant')

describe('每轮耗时与 finish_reason 进日志（issue #9）', () => {
  it('★ 真跑两轮：每条 message/assistant 都带 durationMs（≥ 注入的延迟）与当轮的 finishReason', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const llm = slowSequencedLlm([
      { toolCalls: [{ id: 'c1', type: 'function', name: 'bash', arguments: JSON.stringify({ command: 'echo hi' }) }] },
      { content: '收尾了' },
    ])

    const decision = new Context()
    await new AgentRunner().run({ prompt: '跑一下', sessionId: 's1', logFile, llm, decision, tools: [] })

    const log = await EventLog.restore(logFile)
    const 轮们 = 助手(log.snapshot())
    expect(轮们.length, '两轮 ⇒ 两条 assistant 事件').toBeGreaterThanOrEqual(2)

    for (const e of 轮们) {
      expect(typeof e.durationMs, `每条都要有 durationMs：${JSON.stringify(e).slice(0, 200)}`).toBe('number')
      // 下界来自测试注入的延迟：小于它就是「没真量」（恒 0 / 恒 1 之类都能过 < 的判据）
      expect(e.durationMs!, `durationMs 应覆盖那次请求的墙钟（注入 ${SLOW_MS}ms）`).toBeGreaterThanOrEqual(SLOW_MS - 20)
    }
    // finish_reason 原样落：两种取值都出现 ⇒ 不是常量
    expect(轮们.map((e) => e.finishReason)).toEqual(expect.arrayContaining(['tool_calls', 'stop']))
  }, 30_000)

  it('★ 阴性对照：provider 没回 finish_reason ⇒ 事件里**没有这个键**（不是空串，也不编 stop）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const llm = slowSequencedLlm([{ content: '答完了', finishReason: null }])

    const decision = new Context()
    await new AgentRunner().run({ prompt: '问一句', sessionId: 's2', logFile, llm, decision, tools: [] })

    const log = await EventLog.restore(logFile)
    const 条 = 助手(log.snapshot()).at(-1)!
    expect('finishReason' in 条, '「没拿到」与「拿到了 stop」是两回事，不能编').toBe(false)
    // 耗时不受影响：它不依赖 provider 回什么
    expect(typeof 条.durationMs).toBe('number')
  }, 30_000)
})
