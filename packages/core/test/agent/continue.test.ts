import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/** 多轮会话续跑（spec/chat-continue.md）：同一 logFile 多次 run = 续跑，fold 态含历史。 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cont-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 记录每次请求收到的 messages 的 mock LLM。 */
function recordingLlm(): { llm: LlmClient; messagesLog: string[][] } {
  const messagesLog: string[][] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    messagesLog.push(body.messages.map((m: { content?: string | null }) => m.content ?? '[tool-call]'))
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: 'stop',
        message: { role: 'assistant', content: `回应#${messagesLog.length}` },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), messagesLog }
}

describe('AgentRunner 多轮续跑', () => {
  it('同 logFile 跑两轮：created 不重复、user 各一轮、seq 续', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm } = recordingLlm()
    const runner = new AgentRunner()

    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision })
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision })

    const log = await EventLog.restore(logFile)
    const snapshot = log.snapshot()
    const types = snapshot.map((e) => e.type)
    expect(types.filter((t) => t === 'session/created')).toHaveLength(1) // created 不重复
    expect(types.filter((t) => t === 'message/user')).toHaveLength(2)
    expect(snapshot.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]) // created+user+assistant ×2 轮 → seq 1-5 连续
    await decision.fiber.dispose()
  })

  it('第二轮 LLM 收到第一轮历史上下文', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm, messagesLog } = recordingLlm()
    const runner = new AgentRunner()

    await runner.run({ prompt: '我的名字是Alice', sessionId: 's1', logFile, llm, decision })
    await runner.run({ prompt: '我叫什么？', sessionId: 's1', logFile, llm, decision })

    // 第二轮 messages 含第一轮的 user 内容（历史上下文）
    const secondRound = messagesLog[1]!
    expect(secondRound.some((c) => c === '我的名字是Alice')).toBe(true)
    await decision.fiber.dispose()
  })

  it('reply = 本轮最终答案（第二轮回复在日志末尾）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm } = recordingLlm()
    const runner = new AgentRunner()

    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision })
    const second = await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision })

    expect(second.reply).toBe('回应#2')
    await decision.fiber.dispose()
  })
})

describe('AgentRunner autoCompact（长会话自愈）', () => {
  it('消息数超阈值 → run 自动 compact 到 keepMessages，日志含 compaction/summary', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { llm } = recordingLlm()
    const runner = new AgentRunner()

    // 低阈值触发：每轮 append user+assistant，3 轮后消息数 > 2 → compact
    for (let i = 1; i <= 4; i++) {
      await runner.run({
        prompt: `第${i}轮问题`,
        sessionId: 's1', logFile, llm, decision,
        autoCompact: { maxMessages: 3, keepMessages: 1 },
      })
    }

    const log = await EventLog.restore(logFile)
    const types = log.snapshot().map((e) => e.type)
    expect(types).toContain('compaction/summary') // 自动 compact 发生了
    // 最终 fold 态 messages 有界（被 compact 控制，不会无限累积到 9+ 条）
    expect(log.state.messages.length).toBeLessThanOrEqual(3)
    await decision.fiber.dispose()
  })
})
