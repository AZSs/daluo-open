import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { LlmClient, type ChatMessage } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * **动态上下文块进日志**（`spec/system-prompt.md` 决策 7）。
 *
 * 为什么（实测）：块从前每轮临时重建、插在「最后一个 user 消息之前」——工具循环内位置稳定（命中 99%），
 * 但**跨用户轮**新 user 消息一到块就跳位，位置比上一轮整段历史还早 ⇒ 前缀从那儿断、**上一轮整段历史被重算**
 * （实测首请求 87%，会话越长越糟）。落日志后位置固定 ⇒ 请求重新是「日志的纯函数 + 只在尾部追加」
 * （上游 dsh 的原则：**模型可见 ⟺ 已持久引用**）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ctxinj-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

describe('契约与 fold', () => {
  it('★ `context/injected` 进契约（载荷是模型看到的那段原文）', () => {
    const ev = SessionEvent.parse({
      sessionId: 's1', seq: 1, ts: '2026-09-21T00:00:00.000Z',
      type: 'context/injected', content: '[context:date]\n当前日期：2026-09-21',
    })
    expect(ev.type).toBe('context/injected')
    // content 必填：块的原文就是这条事件的全部意义（缺了它没法重放"模型看到了什么"）
    expect(() => SessionEvent.parse({ sessionId: 's1', seq: 1, ts: '2026-09-21T00:00:00.000Z', type: 'context/injected' })).toThrow()
  })

  it('★ fold 渲染成 **user 侧消息**（带 source=context，与用户真说的话区分）', async () => {
    const dir = await tempDir()
    const log = await EventLog.create(join(dir, 's.jsonl'))
    const ev = (o: Record<string, unknown>, seq: number) =>
      log.append({ sessionId: 's1', seq, ts: '2026-09-21T00:00:00.000Z', ...o } as never)
    await ev({ type: 'session/created' }, 1)
    await ev({ type: 'message/user', content: '你好' }, 2)
    await ev({ type: 'context/injected', content: '[context:date]\n当前日期：2026-09-21' }, 3)

    const msgs = log.state.messages
    expect(msgs.map((m) => m.role)).toEqual(['user', 'user'])
    const 注入 = msgs[1]
    expect(注入?.role === 'user' && 注入.source).toBe('context')
    expect(注入?.content).toContain('当前日期')
    // 投影给 LLM 时要是一条普通 user 消息（模型看到的东西不变，变的是它**从哪来**）
    expect(foldToLlmMessages(log.state)).toEqual([
      { role: 'user', content: '你好' },
      { role: 'user', content: '[context:date]\n当前日期：2026-09-21' },
    ])
  })
})

/** 记录每次真请求的 mock LLM（第 1 次要求调工具，之后给文本 ⇒ 一个 turn 里至少两次请求）。 */
function recordingLlm(): { llm: LlmClient; requests: ChatMessage[][] } {
  const requests: ChatMessage[][] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    requests.push(body.messages)
    const n = requests.length
    const message = n === 1
      ? { role: 'assistant', content: '先看一眼', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'true' }) } }] }
      : { role: 'assistant', content: '好了' }
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message }], usage: { prompt_tokens: 10, completion_tokens: 5 } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), requests }
}

const bashTool = {
  name: 'bash', description: '跑命令', parameters: { type: 'object' }, readOnly: false,
  async run() { return { kind: 'success' as const, output: 'ok' } },
} as const

describe('去重与追加（真请求）', () => {
  it('★ 块不变 ⇒ **不追加**：一个 turn 里只有一条 context/injected，且两次请求**逐条前缀相同**', async () => {
    const dir = await tempDir()
    const decision = new Context()
    const { llm, requests } = recordingLlm()
    try {
      await new AgentRunner().run({
        prompt: '看一眼', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
        env: { cwd: dir, gitStatus: '## main' },
        tools: [bashTool as never],
      })
    } finally {
      await decision.fiber.dispose()
    }
    const log = await EventLog.restore(join(dir, 's.jsonl'))
    const 注入 = log.snapshot().filter((e) => e.type === 'context/injected')
    expect(注入.length, '块没变就该只有一条（去重生效）').toBe(1)

    expect(requests.length).toBeGreaterThanOrEqual(2)
    const a = requests[0]!
    const b = requests[1]!
    expect(b.length).toBeGreaterThan(a.length)
    // **不再需要剥掉块**：块是历史的一部分 ⇒ 严格前缀相等（这是决策 7 换来的核心性质）
    expect(b.slice(0, a.length), '第 2 次请求以第 1 次为逐字前缀').toEqual(a)
    expect(a.some((m) => typeof m.content === 'string' && m.content.includes('[context:')), '正向对照：块确实在场').toBe(true)
  })

  it('★ 块变了 ⇒ 追加在**尾部**，旧前缀逐字节保留（不是就地改）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const run = async (gitStatus: string): Promise<ChatMessage[][]> => {
      const decision = new Context()
      const { llm, requests } = recordingLlm()
      try {
        await new AgentRunner().run({
          prompt: '看一眼', sessionId: 's1', logFile, llm, decision,
          env: { cwd: dir, gitStatus },
          tools: [bashTool as never],
        })
      } finally {
        await decision.fiber.dispose()
      }
      return requests
    }
    const 第一轮 = await run('## main')
    const 第二轮 = await run('## main\n M a.txt') // 工作区变了 ⇒ 块不同

    const log = await EventLog.restore(logFile)
    const 注入 = log.snapshot().filter((e) => e.type === 'context/injected')
    expect(注入.length, '块变了才追加第二条').toBe(2)

    const 上一轮末次 = 第一轮.at(-1)!
    const 本轮首次 = 第二轮[0]!
    expect(本轮首次.slice(0, 上一轮末次.length), '旧前缀逐字节保留（追加式，不是就地改）').toEqual(上一轮末次)
    expect(String(本轮首次.at(-1)?.content)).toContain('M a.txt')
  })
})
