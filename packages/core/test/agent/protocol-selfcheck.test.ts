import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { 请求协议违规 } from '../../src/agent/request-invariant.ts'
import { LlmClient, type ChatMessage } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { closeInterruptedTurn } from '../../src/session/recovery.ts'

/**
 * 工具调用与结果的**协议层自证**（`G2-64`，spec/llm-transport.md 演进）。
 *
 * **缺口**：OpenAI 兼容端对「assistant 带 `tool_calls`、后面却没有 tool 消息」**直接 400** ——
 * 那一段对话**再也发不出去**，而用户看到的只是一句莫名的协议错误。本片把它变成**发出之前**就能查出的
 * 硬信号，并给断头调用补一条**如实**的说明。
 *
 * **两层分工**（核对后的结论，如实记）：
 * - **主路早在**：`closeInterruptedTurn`（P0-5，`P0-1` 起分两码）在**每个 run 开始时**把悬空调用补成一条
 *   **真事件**（`tool/result`：有 `tool/intent` ⇒ 「结果未知……」；没有 ⇒ 「未开始执行……」）
 *   —— 那是**日志层**的闭合，事件日志保持「真正发生了什么」。
 * - **本片补的是兜底 + 自证**：投影层（`to-llm.ts`）万一遇到没闭合过的悬空调用，也补一条**说明性**的
 *   tool 消息（**不写进日志** —— 往真相里写一条没发生过的结果才是造假）；再加一条**每请求都跑**的
 *   `请求协议违规`（纯函数、零 IO）把形状钉住。
 */

const ISO = '2026-10-14T00:00:00.000Z'
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-proto-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

/** 造一份**撕裂**的日志：assistant 声明了 tool-call，事件到此为止。 */
async function tornLog(dir: string): Promise<EventLog> {
  const log = await EventLog.create(join(dir, 's.jsonl'))
  await log.append({ sessionId: 's1', seq: 1, ts: ISO, type: 'session/created' })
  await log.append({ sessionId: 's1', seq: 2, ts: ISO, type: 'message/user', content: '改一下' })
  await log.append({
    sessionId: 's1', seq: 3, ts: ISO, type: 'message/assistant',
    content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'edit', input: { path: '/tmp/a.txt' } }],
  })
  return log
}

describe('请求协议自证（纯函数）', () => {
  const 合规: ChatMessage[] = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: '做' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'edit', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '好了' },
    { role: 'assistant', content: '完事' },
  ]

  it('★ 合规的形状 ⇒ undefined（这条自证不是恒真）', () => {
    expect(请求协议违规(合规)).toBeUndefined()
    expect(请求协议违规(合规.slice(1), { 要求首条system: false }), '不含 system 的切片也合规').toBeUndefined()
  })

  it('★ 首条不是 system ⇒ 违规（静态提示必须在最前）', () => {
    expect(请求协议违规(合规.slice(1))).toContain('首条消息不是 system')
    expect(请求协议违规(合规.slice(1), { 要求首条system: false })).toBeUndefined()
    expect(请求协议违规([], { 要求首条system: false })).toBeUndefined()
  })

  it('★ 断头调用（assistant 带 tool_calls 后直接跟 user）⇒ 违规并点名那个 id', () => {
    const 断头: ChatMessage[] = [合规[0]!, 合规[1]!, 合规[2]!, { role: 'user', content: '接着' }]
    const 果 = 请求协议违规(断头)
    expect(果).toContain('还缺 tool 结果')
    expect(果).toContain('c1')
  })

  it('★ 末尾那条 assistant 的调用没收尾 ⇒ 也违规（这正是「发出去就 400」的形状）', () => {
    expect(请求协议违规([合规[0]!, 合规[2]!])).toContain('末尾')
  })

  it('★ 孤儿 tool 消息（tool_call_id 找不到调用）⇒ 违规', () => {
    const 孤儿: ChatMessage[] = [合规[0]!, { role: 'tool', tool_call_id: '没这条', content: 'x' }]
    expect(请求协议违规(孤儿)).toContain('没有对应的调用')
  })
})

describe('两层分工：日志层闭合是主路，投影层兜底保协议合法', () => {
  it('★ 主路（P0-5）：`closeInterruptedTurn` 把悬空调用补成一条**真事件**（无执行意图 ⇒「未开始」），投影用它', async () => {
    const dir = await tempDir()
    const log = await tornLog(dir)
    const 恢复 = await closeInterruptedTurn(log)
    expect(恢复.calls.map((c) => c.toolCallId)).toEqual(['c1'])
    const 消息 = foldToLlmMessages(log.state)
    const 工具 = 消息.filter((m) => m.role === 'tool')
    expect(工具, '闭合之后有一条真结果').toHaveLength(1)
    expect(String(工具[0]!.content)).toContain('未开始执行')
    // 闭合是**结构化**的（不是一句自由文本）：`{error, code: 'tool-not-started'}` —— 有自己的 code，
    // 与「工具真报错」分得开（模型据此知道该重跑而不是去修参数）
    expect(String(工具[0]!.content), '有自己的 code，不是普通失败').toContain('tool-not-started')
    expect(String(工具[0]!.content)).toContain('可以安全重试')
  })

  it('★ 兜底（本片）：没闭合过的悬空调用，投影层也补一条**如实说明**（且不写进日志）', async () => {
    const dir = await tempDir()
    const log = await tornLog(dir)
    const 消息 = foldToLlmMessages(log.state)
    const 工具 = 消息.filter((m) => m.role === 'tool')
    expect(工具, '协议要求每条 tool_call 后面都有 tool 消息').toHaveLength(1)
    expect(String(工具[0]!.content)).toContain('没有结果')
    expect(请求协议违规(消息, { 要求首条system: false }), '补完之后形状自证通过').toBeUndefined()
    // **不写进日志**：真相里这次调用就是没有结果（往真相里写一条没发生过的结果才是造假）
    expect(log.snapshot().filter((e) => e.type === 'tool/result')).toHaveLength(0)
  })
})

describe('真跑一轮：发出去的请求形状自证通过（E2E）', () => {
  it('★ 从撕裂日志续跑 ⇒ 那次真请求里每个 tool_call 都有 tool 消息', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    await tornLog(dir)
    const 请求体: ChatMessage[][] = []
    const fetchMock = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: ChatMessage[] }
      请求体.push(body.messages ?? [])
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '继续', sessionId: 's1', logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
    })
    await decision.fiber.dispose()
    expect(请求体.length).toBeGreaterThan(0)
    for (const 消息 of 请求体) {
      expect(请求协议违规(消息), `这一份请求的形状必须自证通过：${JSON.stringify(消息).slice(0, 300)}`).toBeUndefined()
    }
  }, 30_000)
})
