/**
 * 人格核心替换（`coreSystem`）：装配方给一份完整人格时，core 段以它为准，
 * 行为模块（todo/subagent/环境节…）照旧追加；**缺省逐字不变**。
 *
 * 手法：单元断言 `assembleSystemPrompt` 的输出形状；集成断言**真发给模型的请求体**
 * 里 `role:system` 那段——不看内部装配状态，避免测实现细节。
 */
import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { CORE_SYSTEM, assembleSystemPrompt } from '../../src/agent/system-prompt.ts'

const 人格 = '你是「小罗」，一个人格助手——不是编程 agent。用中文、简短，先问清再答。'
const CORE_首句 = '你是 daluo（大罗）编程 agent'

describe('assembleSystemPrompt({ coreSystem })：替换 core 段', () => {
  it('给了 coreSystem ⇒ 输出以它开头，不再含缺省编程 agent 身份', () => {
    const s = assembleSystemPrompt({ coreSystem: 人格 })
    expect(s.startsWith(人格)).toBe(true)
    expect(s).not.toContain(CORE_首句)
  })

  it('缺省（不传核心）⇒ 仍以 CORE_SYSTEM 开头（回归：既有行为逐字不变）', () => {
    const s = assembleSystemPrompt({})
    expect(s.startsWith(CORE_SYSTEM)).toBe(true)
    expect(s).toContain(CORE_首句)
  })

  it('替换 core 后行为模块照旧追加（todo / subagent 指引不丢）', () => {
    const s = assembleSystemPrompt({ coreSystem: 人格, todo: true, subagent: true })
    expect(s.startsWith(人格)).toBe(true)
    expect(s).toContain('进度清单')
    expect(s).toContain('run_in_background')
  })
})

/** 跑一轮最小会话，返回**首请求**里 `role:system` 的正文。 */
async function 首请求系统段(dir: string, coreSystem?: string): Promise<string> {
  const requests: unknown[] = []
  const fetchMock = vi.fn(async (_url: string, init?: { body?: unknown }) => {
    requests.push(typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body)
    return new Response(
      JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  const decision = new Context()
  try {
    await new AgentRunner().run({
      prompt: '你好',
      sessionId: 's1',
      logFile: join(dir, 's.jsonl'),
      llm,
      decision,
      ...(coreSystem === undefined ? {} : { coreSystem }),
    })
  } finally {
    await decision.fiber.dispose()
  }
  const body = requests[0] as { messages?: { role?: string; content?: unknown }[] } | undefined
  const sys = body?.messages?.find((m) => m.role === 'system')
  return typeof sys?.content === 'string' ? sys.content : JSON.stringify(sys?.content)
}

describe('AgentRunner.run({ coreSystem })：人格真发出去了', () => {
  it('coreSystem 进请求体 role:system，且是真替身给的那份人格', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-persona-'))
    try {
      const sys = await 首请求系统段(dir, 人格)
      expect(sys.startsWith(人格)).toBe(true)
      expect(sys).not.toContain(CORE_首句)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('不传 coreSystem ⇒ 发出缺省编程 agent 身份（回归）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-persona-default-'))
    try {
      const sys = await 首请求系统段(dir)
      expect(sys.startsWith(CORE_首句)).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
