import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { McpHttpClient } from '../../src/mcp/http.ts'
import { connectMcpServer } from '../../src/mcp/tools.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/** MCP streamable-http 客户端（spec/mcp-client.md 演进）：真 spawn demo remote HTTP server（JSON + SSE 变体）+ fetch mock 边界。 */

const DEMO_SERVER = join(__dirname, 'demo-http-server.cjs')

const children: ChildProcessWithoutNullStreams[] = []
afterEach(() => {
  for (const c of children) c.kill()
  children.length = 0
})

/** spawn demo remote server，读 READY <port> 行 → 返回 base url。 */
async function spawnDemo(variant: string): Promise<{ url: string }> {
  const child = spawn(process.execPath, [DEMO_SERVER, variant])
  children.push(child)
  const url = await new Promise<string>((resolve, reject) => {
    let buf = ''
    child.stdout.on('data', (d: Buffer) => {
      buf += String(d)
      const m = /READY (\d+)/.exec(buf)
      if (m) resolve(`http://127.0.0.1:${m[1]}`)
    })
    child.on('error', reject)
    child.on('exit', (code) => reject(new Error(`demo server exit code=${code}`)))
  })
  return { url }
}

describe('McpHttpClient（真 demo remote server）', () => {
  it('JSON 变体：握手 + tools/list + callTool echo/add；server error → isError', async () => {
    const { url } = await spawnDemo('json')
    const client = new McpHttpClient({ transport: 'http', url })
    try {
      const decls = await client.listTools()
      const names = decls.map((d) => d.name)
      expect(names).toContain('echo')
      expect(names).toContain('add')
      const echo = await client.callTool('echo', { text: 'hi-42' })
      expect(echo).toEqual({ content: 'hi-42', isError: false, images: [] })
      const add = await client.callTool('add', { a: 2, b: 3 })
      expect(add.content).toBe('5')
      const fail = await client.callTool('fail', {})
      expect(fail.isError).toBe(true)
    } finally {
      client.close()
    }
  })

  it('SSE 变体：content-type event-stream 响应全链路', async () => {
    const { url } = await spawnDemo('sse')
    const client = new McpHttpClient({ transport: 'http', url })
    try {
      const echo = await client.callTool('echo', { text: 'via-sse' })
      expect(echo).toEqual({ content: 'via-sse', isError: false, images: [] })
      const add = await client.callTool('add', { a: 10, b: 5 })
      expect(add.content).toBe('15')
    } finally {
      client.close()
    }
  })

  it('connectMcpServer(http) → 工具名带 serverName 前缀 mcp__demo__echo，run 可调', async () => {
    const { url } = await spawnDemo('json')
    const handle = await connectMcpServer({ transport: 'http', url, serverName: 'demo' })
    try {
      const names = handle.tools.map((t) => t.name)
      expect(names).toContain('mcp__demo__echo')
      const echoTool = handle.tools.find((t) => t.name === 'mcp__demo__echo')!
      const ok = await echoTool.run({ text: 'ns' })
      expect(ok).toEqual({ kind: 'success', output: 'ns' })
    } finally {
      handle.close()
    }
  })
})

describe('McpHttpClient（fetch mock 边界）', () => {
  function clientWith(fetchMock: typeof fetch): McpHttpClient {
    return new McpHttpClient({ transport: 'http', url: 'https://x/mcp', fetch: fetchMock })
  }

  it('非 2xx → 结构化错（含 status + body 前段）', async () => {
    const mock = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'no token' } }), { status: 401 })) as unknown as typeof fetch
    const client = clientWith(mock)
    await expect(client.callTool('echo', { text: 'x' })).rejects.toThrow(/MCP HTTP 401/)
    await expect(client.callTool('echo', { text: 'x' })).rejects.toThrow(/no token/)
    client.close()
  })

  it('超时（响应永不结束）→ 明确超时错', async () => {
    // mock fetch：永不 resolve，只在 AbortController abort（signal）时拒绝——模拟真 fetch 的 abort 语义
    const mock = vi.fn(async (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        // 永不 resolve → 只能靠 abort 结束
      }),
    ) as unknown as typeof fetch
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', timeoutMs: 150, fetch: mock })
    await expect(client.callTool('echo', { text: 'x' })).rejects.toThrow(/超时/)
    client.close()
  })

  it('202 Accepted（空响应，请求被当 notification）→ 清晰错不静默成功', async () => {
    const mock = vi.fn(async () => new Response('', { status: 202 })) as unknown as typeof fetch
    const client = clientWith(mock)
    await expect(client.callTool('echo', { text: 'x' })).rejects.toThrow(/202|notification/)
    client.close()
  })

  it('2xx 空 JSON body → 清晰错（不静默当成功）', async () => {
    const mock = vi.fn(async () => new Response('', { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
    const client = clientWith(mock)
    await expect(client.callTool('echo', { text: 'x' })).rejects.toThrow(/空响应/)
    client.close()
  })
})

describe('remote MCP 工具经 AgentRunner（真 demo http server + mock LLM）', () => {
  it('LLM 触发 mcp__demo__echo → tool/result 正确', async () => {
    const { url } = await spawnDemo('json')
    const handle = await connectMcpServer({ transport: 'http', url, serverName: 'demo' })
    try {
      const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
      const { tmpdir } = await import('node:os')
      const dir = await mkdtemp(join(tmpdir(), 'daluo-mcphttp-'))
      try {
        const logFile = join(dir, 's.jsonl')
        const decision = new Context()
        const responses: { toolCalls?: LlmToolCall[]; content?: string }[] = [
          { toolCalls: [{ id: 'call_e', type: 'function' as const, name: 'mcp__demo__echo', arguments: JSON.stringify({ text: 'agent 调 remote mcp' }) }] },
          { content: '远端回显成功' },
        ]
        let i = 0
        const fetchMock = vi.fn(async () => {
          const r = responses[Math.min(i, responses.length - 1)]!
          i += 1
          return new Response(JSON.stringify({
            choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
          }), { status: 200 })
        }) as unknown as typeof fetch
        const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
        const result = await new AgentRunner().run({
          prompt: '调用远端 mcp echo 回显 agent 调 remote mcp',
          sessionId: 's1', logFile, llm, decision,
          tools: handle.tools,
        })
        expect(result.reply).toContain('远端回显成功')
        const log = await EventLog.restore(logFile)
        const echoRes = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'call_e')
        expect(echoRes?.type === 'tool/result' ? echoRes.output : null).toContain('agent 调 remote mcp')
        await decision.fiber.dispose()
      } finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
      }
    } finally {
      handle.close()
    }
  }, 15000)
})

describe('McpHttpClient（自审回归：SSE keep-alive + session/protocol）', () => {
  it('SSE server 发完响应保持流开放（keep-alive）→ 匹配到即 resolve 不悬挂（reader cancel）', async () => {
    const { url } = await spawnDemo('keepalive')
    const client = new McpHttpClient({ transport: 'http', url, timeoutMs: 8000 })
    const started = Date.now()
    const echo = await client.callTool('echo', { text: 'ka' })
    expect(echo.content).toBe('ka')
    expect(Date.now() - started).toBeLessThan(4000) // 不阻塞等流关闭（cancel 已释放）
    client.close()
  }, 12000)

  it('initialize 带 Mcp-Session-Id → 后续请求回显该头；protocolVersion 不同 → 接受不硬拒', async () => {
    const outbound: string[][] = []
    const mock = vi.fn(async (_url: string, init: RequestInit) => {
      outbound.push(init.headers ? Object.keys(init.headers) : [])
      if (outbound.length === 1) {
        // initialize：返回不同 protocolVersion（接受） + Mcp-Session-Id
        return new Response(JSON.stringify({ result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 's', version: '1' } } }), {
          status: 200, headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-1' },
        })
      }
      if (outbound.length === 2) return new Response('', { status: 202 }) // notifications/initialized best-effort
      return new Response(JSON.stringify({ result: { tools: [{ name: 'echo', description: 'e', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', fetch: mock })
    const decls = await client.listTools() // 自动 open（initialize → initialized → tools/list）
    expect(decls.map((d) => d.name)).toContain('echo')
    expect(outbound).toHaveLength(3) // initialize + initialized 通知 + tools/list
    // tools/list 请求回显 Mcp-Session-Id（第 3 次）
    const listHeaders = (mock as ReturnType<typeof vi.fn>).mock.calls[2]![1]!.headers as Record<string, string>
    expect(listHeaders['Mcp-Session-Id']).toBe('sess-1')
    client.close()
  })
})
