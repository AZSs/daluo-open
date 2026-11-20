import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { LlmClient } from '@daluo/core'

import { ACP_PROTOCOL_VERSION, AcpServer } from '../src/acp.ts'

/**
 * `daluo acp`（P1-74 第一刀，`spec/acp.md`）：ACP agent 的最小可用子集。
 * 判据：initialize / session/new / session/prompt（流式 session/update + stopReason）/ 未知名错误码。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map(async (d) => {
    try {
      await rm(d, { recursive: true, force: true })
    } catch {
      /* 尽力而为 */
    }
  }))
  dirs.length = 0
})

function sseBody(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  const lines: string[] = []
  for (const c of chunks) lines.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: c } }] })}\n\n`)
  lines.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
  lines.push('data: [DONE]\n\n')
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const l of lines) controller.enqueue(enc.encode(l))
      controller.close()
    },
  })
}

async function 起服务(): Promise<{
  发: (message: unknown) => Promise<void>
  输出: () => Record<string, unknown>[]
  关闭: () => Promise<void>
}> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-acp-'))
  dirs.push(dir)
  const fetchMock = vi.fn(async () => new Response(sseBody(['你', '好']), { status: 200 })) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
  const decision = new Context()
  const 行: Record<string, unknown>[] = []
  const server = new AcpServer({
    cwd: dir,
    env: { HOME: dir },
    llm,
    decision,
    tools: [],
    write: (line) => { 行.push(JSON.parse(line) as Record<string, unknown>) },
  })
  return {
    发: async (message: unknown) => { await server.handleLine(JSON.stringify(message)) },
    输出: () => 行,
    关闭: async () => { await decision.fiber.dispose() },
  }
}

async function 等到(条件: () => boolean, 超时ms = 5_000): Promise<void> {
  const 截止 = Date.now() + 超时ms
  while (Date.now() < 截止) {
    if (条件()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('等待超时')
}

describe('ACP server（stdio JSON-RPC 的最小可用子集）', () => {
  it('★ initialize → session/new → session/prompt：流式 session/update + stopReason end', async () => {
    const s = await 起服务()
    try {
      await s.发({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientCapabilities: {} } })
      await 等到(() => s.输出().some((m) => m.id === 1))
      const 初始化 = s.输出().find((m) => m.id === 1) as { result: { protocolVersion: number; agentCapabilities: unknown } }
      expect(初始化.result.protocolVersion).toBe(ACP_PROTOCOL_VERSION)
      expect(初始化.result.agentCapabilities).toBeTruthy()

      // cwd 缺省 = 服务进程根（本版不接会话级 cwd 覆盖）
      await s.发({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { mcpServers: [] } })
      await 等到(() => s.输出().some((m) => m.id === 2))
      const 新会话 = s.输出().find((m) => m.id === 2) as { result: { sessionId: string } }
      expect(新会话.result.sessionId).toMatch(/^acp-/)

      await s.发({
        jsonrpc: '2.0', id: 3, method: 'session/prompt',
        params: { sessionId: 新会话.result.sessionId, prompt: [{ type: 'text', text: '你好' }] },
      })
      await 等到(() => s.输出().some((m) => m.id === 3 && 'result' in m))
      const 结果 = s.输出().find((m) => m.id === 3) as { result: { stopReason: string } }
      expect(结果.result.stopReason).toBe('end')
      const 增量 = s.输出().filter((m) => m.method === 'session/update')
      expect(增量.length).toBeGreaterThan(0)
      expect(JSON.stringify(增量)).toContain('agent_message_chunk')
      // mock 按「你」「好」两块流式回 ⇒ 增量拼接就是正文
      expect(增量.map((m) => (m.params as { update: { content: { text: string } } }).update.content.text).join('')).toBe('你好')
    } finally {
      await s.关闭()
    }
  })

  it('边界：未知方法 -32601；坏 JSON -32700；未知 sessionId -32602', async () => {
    const s = await 起服务()
    try {
      await s.发({ jsonrpc: '2.0', id: 3, method: 'fs/read_text_file', params: {} })
      await 等到(() => s.输出().some((m) => m.id === 3))
      expect((s.输出().find((m) => m.id === 3) as { error: { code: number } }).error.code).toBe(-32601)

      await s.发({ jsonrpc: '2.0', id: 4, method: 'session/prompt', params: { sessionId: 'nope', prompt: [{ type: 'text', text: 'x' }] } })
      await 等到(() => s.输出().some((m) => m.id === 4))
      expect((s.输出().find((m) => m.id === 4) as { error: { code: number } }).error.code).toBe(-32602)

      // 坏 JSON 没有 id，回 null id 的 -32700
      await (s.发 as unknown as (raw: string) => Promise<void>)('{not json')
      await new Promise((r) => setTimeout(r, 50))
      const 坏 = s.输出().find((m) => (m.error as { code?: number } | undefined)?.code === -32700)
      expect(坏).toBeTruthy()
    } finally {
      await s.关闭()
    }
  })
})
