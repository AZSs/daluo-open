import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { autoExtractBoundary, MemoryLog, USER_ORIGIN } from '@daluo/memory'
import { EventLog } from '../../src/session/event-log.ts'

/** 自动记忆的授权闭环：撤销 projects 后 autoRecall 不注入、autoExtract 不发起提取调用。 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 撤销projects = (scope: 'projects' | 'global'): { allowed: boolean; reason?: string } =>
  scope === 'projects' ? { allowed: false, reason: '已拒绝：项目记忆已被撤销授权' } : { allowed: true }

const 仅撤global = (scope: 'projects' | 'global'): { allowed: boolean; reason?: string } =>
  scope === 'global' ? { allowed: false, reason: '已拒绝：全局记忆已被撤销授权' } : { allowed: true }

/** 每次请求返回 replies[i]（超出取最后一条）。 */
function mockLlm(replies: string[]): { llm: LlmClient; calls: () => number; lastMessages: () => { role: string; content: unknown }[] } {
  let i = 0
  let captured: { role: string; content: unknown }[] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as { messages: { role: string; content: unknown }[] }
    captured = body.messages
    const content = replies[Math.min(i, replies.length - 1)] ?? '好'
    i += 1
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
  return { llm, calls: () => i, lastMessages: () => captured }
}

async function tempStore(): Promise<{ dir: string; store: MemoryLog }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-recall-auth-'))
  dirs.push(dir)
  const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
  await store.remember({ key: 'test-cmd', content: '如何运行测试：使用 npm test', origin: USER_ORIGIN })
  return { dir, store }
}

const 注入文本 = (messages: { role: string; content: unknown }[]): string =>
  messages.filter((m) => m.role === 'user' && String(m.content).includes('[context:')).map((m) => String(m.content)).join('\n')

describe('autoRecall 授权闸', () => {
  it('撤销 projects ⇒ 不注入记忆块、不记注入账', async () => {
    const { dir, store } = await tempStore()
    const { llm, lastMessages } = mockLlm(['好'])
    const memorySession = { injected: new Set<string>(), used: 0 }
    const decision = new Context()
    const runner = new AgentRunner()

    await runner.run({
      prompt: '如何运行测试', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
      autoRecall: { store, limit: 5, session: memorySession, authorization: 撤销projects },
    })

    const joined = 注入文本(lastMessages())
    expect(joined).not.toContain('[context:memory]')
    expect(joined).not.toContain('test-cmd')
    expect(joined).not.toContain('npm test')
    expect(memorySession.injected.size).toBe(0)
    expect(memorySession.used).toBe(0)
    await decision.fiber.dispose()
  })

  it('不传 authorization ⇒ 行为与从前一致（零回归）', async () => {
    const { dir, store } = await tempStore()
    const { llm, lastMessages } = mockLlm(['好'])
    const memorySession = { injected: new Set<string>(), used: 0 }
    const decision = new Context()
    const runner = new AgentRunner()

    await runner.run({
      prompt: '如何运行测试', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
      autoRecall: { store, limit: 5, session: memorySession },
    })

    expect(注入文本(lastMessages())).toContain('[context:memory]')
    expect(注入文本(lastMessages())).toContain('test-cmd')
    expect(memorySession.used).toBe(1)
    await decision.fiber.dispose()
  })

  it('撤销 global 不影响 projects 的自动注入', async () => {
    const { dir, store } = await tempStore()
    const { llm, lastMessages } = mockLlm(['好'])
    const memorySession = { injected: new Set<string>(), used: 0 }
    const decision = new Context()
    const runner = new AgentRunner()

    await runner.run({
      prompt: '如何运行测试', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision,
      autoRecall: { store, limit: 5, session: memorySession, authorization: 仅撤global },
    })

    expect(注入文本(lastMessages())).toContain('test-cmd')
    expect(memorySession.used).toBe(1)
    await decision.fiber.dispose()
  })
})

describe('autoExtract 授权闸', () => {
  it('撤销 projects ⇒ 连提取的 LLM 调用都不发起', async () => {
    const { dir, store } = await tempStore()
    const { llm, calls } = mockLlm(['好'])
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const runner = new AgentRunner()

    await runner.run({
      prompt: '聊点东西', sessionId: 's1', logFile, llm, decision,
      autoExtract: autoExtractBoundary({ store, authorization: 撤销projects }),
    })

    expect(calls(), '只有主循环一次调用').toBe(1)
    expect(store.state.facts.get('test-cmd')?.content).toBe('如何运行测试：使用 npm test')
    expect(store.state.facts.size, '没有新事实').toBe(1)
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().filter((e) => e.type === 'memory/extract')).toHaveLength(0)
    await decision.fiber.dispose()
  })

  it('不传 authorization ⇒ 仍提取并写入（零回归）', async () => {
    const { dir, store } = await tempStore()
    const extraction = JSON.stringify([{
      key: 'auto-key', content: '自动提取的记忆', memoryType: 'project', confidence: 0.7,
      action: 'admit', transferableTo: ['同类项目的测试命令'],
      // `P0-7`：结构字段（quote 逐字来自用户原话）
      condition: '同类项目需要沿用既有约定时',
      evidence: [{ id: 'u1', quote: '记下自动提取的记忆' }],
    }])
    const { llm, calls } = mockLlm(['好', extraction])
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const runner = new AgentRunner()

    // prompt 里要有候选的依据词（「用户依据」闸会摘掉与用户发言零重合的候选）
    await runner.run({ prompt: '聊点东西：记下自动提取的记忆', sessionId: 's1', logFile, llm, decision, autoExtract: autoExtractBoundary({ store }) })

    expect(calls()).toBe(2)
    expect(store.state.facts.get('auto-key')?.content).toBe('自动提取的记忆')
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().filter((e) => e.type === 'memory/extract').length).toBeGreaterThanOrEqual(1)
    await decision.fiber.dispose()
  })
})
