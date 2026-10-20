/**
 * ask_user_question 的**可用性判据**（spec/ask-user-question.md）。
 *
 * 钉住两条被声明的性质：
 * - **有问答通道** ⇒ 工具注册，模型在请求里**看得见**它；调用经通道回灌答案。
 * - **无问答通道** ⇒ 工具不注册，模型在请求里**看不见**它；即使模型硬调，也落「未注册工具」。
 *
 * 手法：真 `AgentRunner` + 脚本化 `LlmClient`。断言打在**真发给模型的请求体**
 * （`body.tools`）与**真被消费的 `tool/result`** 上——不看注册表内部状态，避免测实现细节。
 */
import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { daluoTools } from '../../src/agent/tools/index.ts'
import { ASK_USER_QUESTION } from '../../src/agent/tools/names.ts'

interface Round {
  content?: string
  toolCalls?: { id: string; name: string; arguments: string }[]
}

/** 首轮硬调 ask_user_question，次轮收尾。 */
const 脚本: Round[] = [
  {
    toolCalls: [
      {
        id: 'ask1',
        name: ASK_USER_QUESTION,
        arguments: JSON.stringify({ question: '选一个', options: [{ label: 'A' }, { label: 'B' }] }),
      },
    ],
  },
  { content: '收到' },
]

/** 跑一轮，返回「首请求体里的工具名」与「第一次 tool/result 的 output」。 */
async function runOnce(
  dir: string,
  askQuestion?: (q: { question: string; options?: { label: string }[] }) => Promise<{ answer: string; selected?: string[] }>,
): Promise<{ toolNames: string[]; firstResult: unknown; 收到的问题: string[] }> {
  const requests: unknown[] = []
  let i = 0
  const fetchMock = vi.fn(async (_url: string, init?: { body?: unknown }) => {
    requests.push(typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body)
    const r = 脚本[Math.min(i, 脚本.length - 1)]!
    i += 1
    return new Response(
      JSON.stringify({
        choices: [
          {
            index: 0,
            finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
            message: {
              role: 'assistant',
              content: r.content ?? null,
              ...(r.toolCalls
                ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
                : {}),
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

  const decision = new Context()
  const logFile = join(dir, 's.jsonl')
  const 收到的问题: string[] = []
  await new AgentRunner().run({
    prompt: '问用户',
    sessionId: 's1',
    logFile,
    llm,
    decision,
    tools: daluoTools,
    ...(askQuestion === undefined ? {} : { askQuestion: async (q) => { 收到的问题.push(q.question); return askQuestion(q) } }),
  })
  const events = (await EventLog.restore(logFile)).snapshot()
  await decision.fiber.dispose()

  const body = requests[0] as { tools?: { function?: { name?: string } }[] } | undefined
  const toolNames = (body?.tools ?? []).map((t) => t.function?.name ?? '')
  const firstResult = events.find((e) => e.type === 'tool/result') as unknown as { output?: unknown } | undefined
  return { toolNames, firstResult: firstResult?.output, 收到的问题: [...收到的问题] }
}

describe('ask_user_question：有通道才注册', () => {
  it('有通道 ⇒ 模型请求里看得见该工具，调用经通道回灌答案', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-ask-yes-'))
    try {
      const { toolNames, firstResult, 收到的问题 } = await runOnce(dir, async () => ({ answer: '', selected: ['A'] }))

      expect(toolNames).toContain(ASK_USER_QUESTION)
      expect(firstResult).toBe('用户选择：A')
      // 通道确实被调用，且问题原样到达
      expect(收到的问题).toEqual(['选一个'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('无通道 ⇒ 请求里看不见该工具；硬调也落「未注册工具」', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-ask-no-'))
    try {
      const { toolNames, firstResult } = await runOnce(dir)

      expect(toolNames).not.toContain(ASK_USER_QUESTION)
      expect(JSON.stringify(firstResult)).toContain('未注册工具')
      expect(JSON.stringify(firstResult)).toContain(ASK_USER_QUESTION)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
