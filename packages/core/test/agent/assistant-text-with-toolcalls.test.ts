import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * 「带工具调用的一轮，assistant 的文本也要落盘」（2026-09-15 修）。
 *
 * 此前 `request-step` 只记 tool-call 块，同一轮里模型写的 text **被丢弃**——两个后果：
 * ①重放看不到模型当时的判断（「我先看一下」这类中间说明只存在于 provider 响应里）；
 * ②对**验证者**是真坑：它若把 `VERDICT:` 写在还要继续调工具的那一轮，这句话到不了 verify_work
 *   （于是完成门判 inconclusive，而模型以为自己已经给了结论）。
 *
 * 形状没变（`content` 仍是 ContentPart[]，`SessionEvent` 契约不动）：只是把 text 一并记进去。
 * 下游早就准备好了——`to-llm.ts` 一直是 `content: text || null` + `tool_calls`。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-asst-text-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

/** 可在一轮里同时返回文本与工具调用的 mock（这正是本文件要覆盖的形状）。 */
function llmWith(responses: { toolCalls?: LlmToolCall[]; content?: string }[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200 })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

const pingTool: Tool = {
  name: 'ping',
  readOnly: true,
  description: 'ping',
  parameters: { type: 'object', properties: {}, required: [] },
  async run() { return { kind: 'success', output: 'pong' } },
}

describe('assistant 文本 + 工具调用同轮落盘', () => {
  it('★ 同一轮既有文本又有工具调用 → 两块都进 message/assistant（顺序：文本在前）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '看一眼再答',
      sessionId: 's1',
      logFile,
      llm: llmWith([
        { content: '我先查一下工具', toolCalls: [call('c1', 'ping', {})] },
        { content: '查完了' },
      ]),
      decision,
      tools: [pingTool],
      requireGoalCompletion: false,
    })

    const log = await EventLog.restore(logFile)
    const assistants = log.snapshot().filter((e) => e.type === 'message/assistant')
    expect(assistants).toHaveLength(2)
    const first = assistants[0]!
    if (first.type !== 'message/assistant') throw new Error('类型收窄')
    expect(first.content).toEqual([
      { type: 'text', text: '我先查一下工具' },
      { type: 'tool-call', toolCallId: 'c1', toolName: 'ping', input: {} },
    ])
    // 回灌给 provider 时必须是「content + tool_calls」并存（to-llm 的既有形状，未改）
    const messages = foldToLlmMessages(log.state)
    const mapped = messages.find((m) => m.role === 'assistant' && m.tool_calls)
    expect(mapped).toMatchObject({ role: 'assistant', content: '我先查一下工具' })
    await decision.fiber.dispose()
  }, 30_000)

  it('对照：只有工具调用（无文本）→ 形状与从前一致（不塞空文本块）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '调工具',
      sessionId: 's1',
      logFile,
      llm: llmWith([
        { toolCalls: [call('c1', 'ping', {})] },
        { content: '好了' },
      ]),
      decision,
      tools: [pingTool],
      requireGoalCompletion: false,
    })

    const log = await EventLog.restore(logFile)
    const first = log.snapshot().find((e) => e.type === 'message/assistant')
    if (first?.type !== 'message/assistant') throw new Error('类型收窄')
    expect(first.content).toEqual([{ type: 'tool-call', toolCallId: 'c1', toolName: 'ping', input: {} }])
    await decision.fiber.dispose()
  }, 30_000)

  it('★ 验证者那类路径：中间轮的文本现在能被 verify_work 看见（不再静默丢弃）', async () => {
    // 造一个「验证者在带工具调用的一轮里写了 VERDICT，随后被预算截断」的场景——
    // 修之前这条路径到不了工具（文本被丢），修之后 VERDICT 能被解析出来并如实标注「截断前写的是 verified」。
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '改点东西并验证',
      sessionId: 's1',
      logFile,
      llm: llmWith([
        { toolCalls: [call('c1', 'ping', {})] },
        { toolCalls: [call('c2', 'verify_work', { claim: 'x' })] },
        { content: 'VERDICT: verified\n证据：我看了一眼', toolCalls: [call('r1', 'ping', {})] },
        { content: '收工' },
      ]),
      decision,
      tools: [pingTool],
      enableSubagent: true,
      requireGoalCompletion: false,
      verifyBudget: { maxTurns: 1 },
    })

    const log = await EventLog.restore(logFile)
    const verdicts = log.snapshot().filter((e) => e.type === 'verify/verdict')
    expect(verdicts).toHaveLength(1)
    const v = verdicts[0]!
    if (v.type !== 'verify/verdict') throw new Error('类型收窄')
    expect(v.verdict).toBe('inconclusive') // 截断 → 不算通过
    const result = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'c2')
    const text = result?.type === 'tool/result' ? String(result.output) : ''
    expect(text).toContain('未跑完')
    expect(text).toContain('它被截断前写的是 verified') // ★ 文本没被丢，所以工具看得见
    await decision.fiber.dispose()
  }, 30_000)
})
