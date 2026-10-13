import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'

import { AgentRunner } from '../../src/agent/runner.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { MessageAssistantSchema } from '../../src/session/event/schema.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * 模型身份进日志（`G8-30` 第 1 段，`spec/session-model.md` 演进节）：**每条回答都带「它是哪个模型产的」**。
 *
 * 为什么（`G8-26` 成本聚合的前置）：此前模型身份只有 `session/model-changed` 一条路，而它**只在显式切模型时写**
 * ⇒ 从没切过模型的会话，日志里推不出单价（成本只能算错）。本片把「**这一轮 request 实际用的 model**」
 * 盖在 `message/assistant` 上——精确到轮（含 `before/request` 决策点的改写），且**纯描述字段**：
 * 它不参与 fold、不进回传（旧日志缺它照读）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-asst-model-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按调用次数回预置响应（真 `EventLog` 落盘，不手写日志行）。 */
function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[], model = 'deepseek-v4-flash'): {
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
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

const 助手轮 = (events: readonly { type: string }[]): { model?: string }[] =>
  events.filter((e): e is { type: 'message/assistant'; model?: string } => e.type === 'message/assistant')

describe('模型身份进日志（G8-30 第 1 段）', () => {
  it('★ 真跑一轮（工具轮 + 收尾轮）：每条 message/assistant 都带**当轮用的 model**', async () => {
    const dir = await tempDir()
    const target = join(dir, 'data.txt')
    await writeFile(target, 'SECRET', 'utf8')
    const logFile = join(dir, 's.jsonl')

    const { llm } = sequencedLlm([
      { toolCalls: [{ id: 'c1', type: 'function', name: 'read_file', arguments: JSON.stringify({ path: target }) }] },
      { content: '读到了' },
    ], 'deepseek-v4-flash')

    const decision = new Context()
    await new AgentRunner().run({ prompt: '读文件', sessionId: 's1', logFile, llm, decision, tools: [readFileTool] })

    const log = await EventLog.restore(logFile)
    const 轮 = 助手轮(log.snapshot())
    expect(轮.length).toBe(2)
    expect(轮.map((e) => e.model)).toEqual(['deepseek-v4-flash', 'deepseek-v4-flash'])
  })

  it('★ `before/request` 决策点改 model ⇒ 落盘记的是**改后那个**（不是 client 自带的）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const { llm } = sequencedLlm([{ content: '好' }], 'orig-model')

    const decision = new Context()
    decision.on('before/request', (req) => ({ ...req, model: 'changed-model' }))
    await new AgentRunner().run({ prompt: 'hi', sessionId: 's1', logFile, llm, decision })

    const log = await EventLog.restore(logFile)
    expect(助手轮(log.snapshot()).map((e) => e.model)).toEqual(['changed-model'])
  })

  it('★ 这个字段**不进回传**：第二个请求的 assistant 消息里没有 `model` 键（不污染 provider 请求体）', async () => {
    const dir = await tempDir()
    const target = join(dir, 'a.txt')
    await writeFile(target, 'x', 'utf8')
    const logFile = join(dir, 's.jsonl')
    const { llm, fetchMock } = sequencedLlm([
      { toolCalls: [{ id: 'c1', type: 'function', name: 'read_file', arguments: JSON.stringify({ path: target }) }] },
      { content: '好了' },
    ])

    await new AgentRunner().run({ prompt: '读', sessionId: 's1', logFile, llm, decision: new Context(), tools: [readFileTool] })

    const 第二请求 = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string) as { messages: { role: string; model?: unknown }[] }
    const 助手消息 = 第二请求.messages.filter((m) => m.role === 'assistant')
    expect(助手消息.length).toBeGreaterThan(0)
    expect(助手消息.every((m) => !('model' in m)), 'model 是会话事实，不是要发给 provider 的参数').toBe(true)
  })

  it('★ 契约：带 model 的 assistant 事件**原样解析保留**（未知键静默 strip 就会红）；旧日志缺它照读', () => {
    const 基 = { sessionId: 's', seq: 3, ts: '2026-10-13T00:00:00.000Z', type: 'message/assistant' as const }
    const 带 = MessageAssistantSchema.parse({ ...基, content: [{ type: 'text', text: 'hi' }], model: 'm-1' })
    expect(带.model, '解析不得把 model 丢掉').toBe('m-1')
    const 旧 = MessageAssistantSchema.parse({ ...基, content: [{ type: 'text', text: 'hi' }] })
    expect(旧.model).toBeUndefined()
  })
})
