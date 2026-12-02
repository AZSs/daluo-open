import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { BundledSkillProvider, LlmClient, SkillGrants, SkillRegistry } from '@daluo/core'

import { AcpServer } from '../src/acp.ts'

/**
 * ACP 的技能斜杠（`spec/builtin-skills.md` §2、AC-11）：编辑器发的 `/code-review --fix`
 * 也要改写成提示词进模型——这是第六轮审查指出的「入口漏接」之一。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

function sseBody(): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  const lines = [
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '好' } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
    'data: [DONE]\n\n',
  ]
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const l of lines) controller.enqueue(enc.encode(l))
      controller.close()
    },
  })
}

describe('[AC-11] ACP 的斜杠改写', () => {
  it('`/code-review --fix` 进模型的是改写后的提示词', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-acp-slash-'))
    dirs.push(dir)
    const 请求: string[] = []
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      请求.push(String(init?.body ?? ''))
      return new Response(sseBody(), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const skills = new SkillRegistry({ warn: () => {} })
    skills.registerProvider(new BundledSkillProvider())
    const 输出: Record<string, unknown>[] = []
    const server = new AcpServer({
      cwd: dir,
      env: { HOME: dir },
      llm,
      decision: new Context(),
      tools: [],
      skills,
      skillRuntime: { grants: new SkillGrants() },
      skillRunContext: {},
      write: (line) => { 输出.push(JSON.parse(line) as Record<string, unknown>) },
    })
    const 发 = (message: unknown): void => { void server.handleLine(JSON.stringify(message)) }
    const 等到 = async (条件: () => boolean, 超时ms = 5_000): Promise<void> => {
      const 截止 = Date.now() + 超时ms
      while (Date.now() < 截止) {
        if (条件()) return
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error('等待超时')
    }

    发({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { mcpServers: [] } })
    await 等到(() => 输出.some((m) => m.id === 2))
    const 新会话 = 输出.find((m) => m.id === 2) as { result: { sessionId: string } }
    发({
      jsonrpc: '2.0', id: 3, method: 'session/prompt',
      params: { sessionId: 新会话.result.sessionId, prompt: [{ type: 'text', text: '/code-review --fix' }] },
    })
    await 等到(() => 输出.some((m) => m.id === 3 && 'result' in m))
    expect(请求).toHaveLength(1)
    expect(请求[0]).toContain('使用 code-review 技能执行这次任务。参数：--fix')
  }, 30_000)
})
