/**
 * 上下文水位 vs 本轮累加（spec/tui.md 刀50）。
 *
 * **缺陷对象**（2026-10-19 实机）：TUI 状态栏读出 `ctx 318k/128k (249%)`——上下文占比超过 100%。
 * 根因不在状态栏，在 `RunOutput.usage` 的口径：它是**本 run 所有请求的累加**
 * （`runUsage` → `sumUsage`），而一轮里只要调过工具就有多次请求，每次都把整份上下文重发一遍
 * ⇒ 一轮十步 = 十份上下文相加。把它当「此刻上下文有多满」就是一百多的百分比。
 *
 * 所以这一刀在 `RunOutput` 上分出第二个字段 `contextTokens`（= 最后一次请求的实测 prompt，
 * 且必须是最后一次压缩之后的——口径复用 `contextAnchorTokens`），这里钉住「两个数是两个数」。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import type { Tool } from '../../src/agent/tool.ts'

const base = { baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }

/** 一个**只读、无副作用**的探针工具：一轮里造出「先调工具、再回答」两步（= 两次请求）。 */
const 探针: Tool = {
  name: 'probe_ctx',
  description: '探针（测试桩，不动任何东西）',
  readOnly: true,
  parameters: { type: 'object', properties: { q: { type: 'string', description: '问题' } }, required: ['q'] },
  run: async () => ({ kind: 'success', output: '探针结果' }),
}

const 响应 = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

const 文本 = (content: string, promptTokens: number): Response =>
  响应({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage: { prompt_tokens: promptTokens, completion_tokens: 7 },
  })

const 调工具 = (promptTokens: number): Response =>
  响应({
    choices: [{
      index: 0,
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: '先探一下',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'probe_ctx', arguments: JSON.stringify({ q: 'x' }) } }],
      },
    }],
    usage: { prompt_tokens: promptTokens, completion_tokens: 7 },
  })

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})

async function 临时日志(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-ctx-'))
  dirs.push(d)
  return join(d, 's.jsonl')
}

describe('上下文水位：最后一次请求的 prompt，不是本轮累加（刀50）', () => {
  it('★ 一轮两步（先调工具再回答）⇒ usage 是累加、contextTokens 是最后一次', async () => {
    const logFile = await 临时日志()
    const decision = new Context()
    const bodies: { messages: unknown[] }[] = []
    let 步 = 0
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string) as { messages: unknown[] })
      步 += 1
      // 第一步：上下文 1_000；第二步：上下文长了一截（1_000 + 工具往返）⇒ 3_000
      return 步 === 1 ? 调工具(1_000) : 文本('探完了', 3_000)
    }) as unknown as typeof fetch
    try {
      const r = await new AgentRunner().run({
        prompt: '探一下再答', sessionId: 's1', logFile, llm: new LlmClient(base, fetchMock), decision, tools: [探针],
      })
      expect(bodies.length, '这一轮里真的发了两次请求（否则这条判据什么也没判）').toBeGreaterThanOrEqual(2)
      expect(r.usage?.promptTokens, '★ `usage` 仍是**累加**（状态栏 ↑ 吃它）：1000 + 3000').toBe(4_000)
      expect(r.contextTokens, '★ `contextTokens` 是**最后一次**请求的实测值（水位只认它）').toBe(3_000)
      expect(r.contextTokens, '两个数必须不同，否则这条判据在「回退成累加」时会假绿').not.toBe(r.usage?.promptTokens)
    } finally {
      await decision.fiber.dispose()
    }
  })

  it('★ 跨两轮：水位取**最新那轮**的实测值，不把上一轮加进来', async () => {
    const logFile = await 临时日志()
    const decision = new Context()
    const runner = new AgentRunner()
    let 步 = 0
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => {
      步 += 1
      // 两次 run 各一次请求：第一轮报 2_000，第二轮报 9_000
      return 文本(`第 ${步} 轮`, 步 === 1 ? 2_000 : 9_000)
    }) as unknown as typeof fetch
    const llm = new LlmClient(base, fetchMock)
    try {
      await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision })
      const r2 = await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision })
      expect(r2.usage?.promptTokens, '第二轮的账只算第二轮').toBe(9_000)
      expect(r2.contextTokens, '★ 水位 = 日志里最后一条带 usage 的 assistant 的 prompt').toBe(9_000)
    } finally {
      await decision.fiber.dispose()
    }
  })

  it('★ provider 一次 usage 都不回 ⇒ 两个字段都不出现（不伪造 0，也不给假水位）', async () => {
    const logFile = await 临时日志()
    const decision = new Context()
    const fetchMock = vi.fn(async () =>
      响应({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
    ) as unknown as typeof fetch
    try {
      const r = await new AgentRunner().run({
        prompt: '随便', sessionId: 's1', logFile, llm: new LlmClient(base, fetchMock), decision,
      })
      expect(r.usage, '没 usage ⇒ 不给 `{0,0}`').toBeUndefined()
      expect(r.contextTokens, '没 usage ⇒ 没有水位（状态栏那一格不显示）').toBeUndefined()
    } finally {
      await decision.fiber.dispose()
    }
  })
})
