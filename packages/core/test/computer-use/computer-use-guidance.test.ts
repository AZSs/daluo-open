/**
 * computer use 的行为指引装配判据（spec/mcp-client.md 演进节）。
 *
 * 钉住两件事：
 * - `cuaTools` 产出的每个工具都带 `capability: 'computer-use'`（装配判别靠它）；
 * - 真 `AgentRunner` 在工具面含该 capability 时，**真发给模型的 system** 里出现
 *   `COMPUTER_USE_PROMPT`；不含时**不出现**（不误伤普通会话的前缀）。
 *
 * 断言打在**真请求体**上，不看注册表内部状态。
 */
import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { CuaConsent, cuaTools, type CuaDriverLike, type CuaToolDecl } from '../../src/computer-use/cua-driver.ts'
import type { Tool } from '../../src/agent/tool.ts'

const decls: CuaToolDecl[] = [
  { name: 'list_apps', description: '列出运行中的 app', annotations: { readOnlyHint: true } },
  { name: 'click', description: '点击', annotations: { readOnlyHint: false } },
]

const fakeDriver: CuaDriverLike = {
  listToolsJson: async () => JSON.stringify({ tools: decls }),
  callTool: async () => ({ text: 'ok' }),
}

/** 跑一轮（模型直接收尾），返回**首个请求**的 system 文本。 */
async function firstRequestSystem(tools: readonly Tool[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cua-prompt-'))
  try {
    const requests: unknown[] = []
    const fetchMock = vi.fn(async (_url: string, init?: { body?: unknown }) => {
      requests.push(typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body)
      return new Response(
        JSON.stringify({
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '完成' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
    const decision = new Context()
    await new AgentRunner().run({
      prompt: '看桌面',
      sessionId: 's1',
      logFile: join(dir, 's.jsonl'),
      llm,
      decision,
      tools,
    })
    await decision.fiber.dispose()
    const body = requests[0] as { messages?: { role?: string; content?: unknown }[] } | undefined
    const system = (body?.messages ?? []).find((m) => m.role === 'system')
    return typeof system?.content === 'string' ? system.content : ''
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('computer use 行为指引', () => {
  it('cuaTools 的每个工具都带 capability=computer-use', () => {
    const tools = cuaTools(fakeDriver, decls, {}, new CuaConsent([]))
    expect(tools.map((t) => t.name)).toEqual(['cua_driver__list_apps', 'cua_driver__click'])
    expect(tools.every((t) => t.capability === 'computer-use')).toBe(true)
  })

  it('工具面含 cua 工具 ⇒ system 里出现指引；不含 ⇒ 不出现（正反两向）', async () => {
    const tools = cuaTools(fakeDriver, decls, {}, new CuaConsent([]))

    const withCua = await firstRequestSystem(tools)
    expect(withCua).toContain('Computer use：本环境把 CUA 驱动的操作暴露成')
    expect(withCua).toContain('cua_driver__<method>')
    expect(withCua).toContain('本仓 raw 工具没有 relative:true')
    expect(withCua).toContain('from_zoom')
    expect(withCua).toContain('Never switch tools to bypass a refusal')
    expect(withCua).toContain('STALE_SNAPSHOT')
    expect(withCua).toContain('SCREENSHOT_REQUIRED')
    expect(withCua).toContain('Await operations sequentially')

    const withoutCua = await firstRequestSystem([])
    expect(withoutCua).not.toContain('Computer use：本环境把 CUA 驱动的操作暴露成')
  })
})
