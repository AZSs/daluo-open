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

  it('★ #155 close() 立即中断在途 HTTP exchange，不等 timeout', async () => {
    let seenSignal: AbortSignal | undefined
    const mock = vi.fn(async (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        seenSignal = init.signal ?? undefined
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }),
    ) as unknown as typeof fetch
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', timeoutMs: 300, fetch: mock })
    const 起 = Date.now()
    const p = client.listTools()
    await new Promise((r) => setTimeout(r, 30))
    client.close()
    const err = await p.catch((e: unknown) => e)
    const 耗时 = Date.now() - 起
    expect(seenSignal?.aborted, 'close 必须 abort 在途 exchange').toBe(true)
    expect(耗时, '不能继续等到 300ms 超时').toBeLessThan(200)
    expect(String(err), '错误要说明客户端已关闭').toContain('MCP 已关闭')
  })

  it('★ #155 同步 close（发起后立即关）也不漏 abort', async () => {
    let seenSignal: AbortSignal | undefined
    const mock = vi.fn(async (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        seenSignal = init.signal ?? undefined
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }),
    ) as unknown as typeof fetch
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', timeoutMs: 300, fetch: mock })
    const 起 = Date.now()
    const p = client.listTools()
    client.close() // 不等 30ms：专门打 closed 检查 → inflight.add 的窗口
    const err = await p.catch((e: unknown) => e)
    expect(seenSignal?.aborted).toBe(true)
    expect(Date.now() - 起).toBeLessThan(200)
    expect(String(err)).toContain('MCP 已关闭')
  })

  it('★ #155 close() 也 abort 在途通知（notifications/initialized）', async () => {
    let notifySignal: AbortSignal | undefined
    const mock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { method?: string }
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-1' },
        })
      }
      if (body.method === 'notifications/initialized') {
        notifySignal = init.signal ?? undefined
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 2, result: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', timeoutMs: 500, fetch: mock, stateless: true })
    const 起 = Date.now()
    const p = client.listTools()
    await new Promise((r) => setTimeout(r, 30))
    client.close()
    const err = await p.catch((e: unknown) => e)
    expect(notifySignal?.aborted, '在途通知也必须 abort').toBe(true)
    expect(Date.now() - 起).toBeLessThan(250)
    expect(String(err)).toContain('MCP 已关闭')
  })

  it('★ #155 close() abort 所有在途调用，不只第一个', async () => {
    const signals: AbortSignal[] = []
    let opened = false
    const mock = vi.fn(async (url: string, init: RequestInit) => {
      void url
      if (!opened) {
        opened = true
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-1' },
        })
      }
      signals.push(init.signal!)
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    }) as unknown as typeof fetch
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', timeoutMs: 500, fetch: mock })
    await client.open()
    const 起 = Date.now()
    const ps = [client.callTool('a', {}), client.callTool('b', {})]
    await new Promise((r) => setTimeout(r, 30))
    client.close()
    const rs = await Promise.allSettled(ps)
    expect(signals.length, '两条业务请求 + initialized 通知都在途').toBeGreaterThanOrEqual(2)
    expect(signals.every((s) => s.aborted), '两个 signal 都必须 abort').toBe(true)
    expect(Date.now() - 起).toBeLessThan(250)
    expect(rs.every((r) => r.status === 'rejected' && String(r.reason).includes('MCP 已关闭'))).toBe(true)
  })

  it('★ #155 响应头已到、body 流挂住时 close 也能立即结束（不依赖 fetch 自己 abort 流）', async () => {
    let opened = false
    const mock = vi.fn(async (_url: string, _init: RequestInit) => {
      if (!opened) {
        opened = true
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-1' },
        })
      }
      // 故意返回一个只给一段、不 close 的 body，且不监听 signal：模拟注入 fetch/某些实现的流
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0",'))
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', timeoutMs: 500, fetch: mock })
    await client.open()
    const 起 = Date.now()
    const p = client.listTools()
    await new Promise((r) => setTimeout(r, 30))
    client.close()
    const err = await p.catch((e: unknown) => e)
    expect(Date.now() - 起).toBeLessThan(250)
    expect(String(err)).toContain('MCP 已关闭')
  })

  it('★ #155 超时先发生、close 后到 ⇒ 仍报超时（不被全局 closed 误归因）', async () => {
    const mock = vi.fn(async (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }),
    ) as unknown as typeof fetch
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', timeoutMs: 60, fetch: mock })
    const p = client.listTools().catch((e: unknown) => e)
    await new Promise((r) => setTimeout(r, 75))
    client.close()
    const err = await p
    expect(String(err)).toContain('超时')
    expect(String(err)).not.toContain('MCP 已关闭')
  })

  it('★ #155 close 落在 initialize 响应返回后、open 续体前 ⇒ open 不得又成功', async () => {
    let client!: McpHttpClient
    const mock = vi.fn(async () => {
      client.close()
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-03-26' } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', timeoutMs: 500, fetch: mock })
    await expect(client.open()).rejects.toThrow(/MCP 已关闭/)
    await expect(client.open()).rejects.toThrow(/MCP 已关闭/)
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

  it('SSE keep-alive 匹配后必须真正 reader.cancel（不只靠耗时短）', async () => {
    let cancelled = false
    const mock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { id?: number; method?: string }
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }), {
          status: 200, headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-1' },
        })
      }
      if (body.method === 'notifications/initialized') return new Response('', { status: 202 })
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [] } })}\n\n`))
          // 故意不 close：server 保持流开放
        },
        cancel() { cancelled = true },
      }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as unknown as typeof fetch
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', fetch: mock, timeoutMs: 2000 })
    try {
      expect(await client.listTools()).toEqual([])
      expect(cancelled, '匹配到响应后必须取消 reader，释放 keep-alive 连接').toBe(true)
    } finally {
      client.close()
    }
  })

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

/**
 * `V-04`：无状态 HTTP + runtime headers（spec/mcp-client.md 演进「MCP 客户端补三项」）。
 *
 * 用**注入 fetch** 的 seam 做假 server：按请求体里的 `method` 分流、按 `Mcp-Session-Id` 计数会话。
 * 真 demo server 的用例（上文）继续钉「长连路径零回归」。
 */
describe('V-04：无状态 HTTP（stateless）', () => {
  type 已发请求 = { method?: string; headers: Record<string, string>; body: { id?: number; method?: string; params?: unknown } }

  /** 假 server：initialize 回 `sess-<n>`；notification 202；tools/call 回文本。 */
  function 假server(): { mock: typeof fetch; 已发: 已发请求[]; 会话数: () => number } {
    const 已发: 已发请求[] = []
    let n = 0
    const mock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as 已发请求['body']
      const headers = (init.headers ?? {}) as Record<string, string>
      已发.push({ method: body.method, headers, body })
      if (body.id === undefined) return new Response('', { status: 202 }) // notifications/initialized
      if (body.method === 'initialize') {
        n += 1
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }), {
          status: 200, headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': `sess-${n}` },
        })
      }
      const result = body.method === 'tools/call'
        ? { content: [{ type: 'text', text: 'ok' }] }
        : { tools: [{ name: 'echo', description: 'e', inputSchema: { type: 'object', properties: {} } }] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    return { mock, 已发, 会话数: () => n }
  }

  it('[AC-1] stateless：两次 callTool ⇒ 2 次 initialize；每次会话 id 互不串用', async () => {
    const { mock, 已发 } = 假server()
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', fetch: mock, stateless: true })
    try {
      await client.callTool('echo', { text: 'a' })
      await client.callTool('echo', { text: 'b' })
      const inits = 已发.filter((r) => r.method === 'initialize')
      expect(inits, '无状态：每次调用各自握手').toHaveLength(2)
      expect(inits.every((r) => r.headers['Mcp-Session-Id'] === undefined), 'initialize 不带上一会话 id').toBe(true)
      const 调用 = 已发.filter((r) => r.method === 'tools/call')
      expect(调用.map((r) => r.headers['Mcp-Session-Id']), '每次调用用自己那次的会话 id').toEqual(['sess-1', 'sess-2'])
      expect(已发.filter((r) => r.method === 'notifications/initialized')).toHaveLength(2)
    } finally {
      client.close()
    }
  })

  it('[AC-1] stateful 对照：两次 callTool 只 initialize 一次（长连路径不变）', async () => {
    const { mock, 已发 } = 假server()
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', fetch: mock })
    try {
      await client.callTool('echo', { text: 'a' })
      await client.callTool('echo', { text: 'b' })
      expect(已发.filter((r) => r.method === 'initialize')).toHaveLength(1)
      const 调用 = 已发.filter((r) => r.method === 'tools/call')
      expect(调用.map((r) => r.headers['Mcp-Session-Id']), '会话 id 跨调用复用').toEqual(['sess-1', 'sess-1'])
    } finally {
      client.close()
    }
  })
})

describe('V-04：runtime headers', () => {
  type 已发请求 = { method?: string; headers: Record<string, string> }

  function 假server(onCall?: (headers: Record<string, string>) => Promise<void> | void): { mock: typeof fetch; 已发: 已发请求[] } {
    const 已发: 已发请求[] = []
    const mock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { id?: number; method?: string }
      const headers = (init.headers ?? {}) as Record<string, string>
      已发.push({ method: body.method, headers })
      if (body.id === undefined) return new Response('', { status: 202 })
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }), {
          status: 200, headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-r' },
        })
      }
      if (body.method === 'tools/call') await onCall?.(headers)
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'ok' }] } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    return { mock, 已发 }
  }

  it('[AC-2] set 后下一请求生效；set(undefined) 回静态；在途请求用发起时快照', async () => {
    let 放行: () => void = () => undefined
    let 闸门: Promise<void> | undefined
    let 挂过一次 = false
    const { mock, 已发 } = 假server(async () => {
      if (挂过一次) return
      挂过一次 = true
      闸门 = new Promise<void>((resolve) => { 放行 = resolve })
      await 闸门
    })
    const client = new McpHttpClient({
      transport: 'http', url: 'https://x/mcp', fetch: mock,
      headers: { 'X-Static': 'yes' }, // 静态配置
    })
    try {
      // 打开会话（第一次 initialize，不挂）
      const 首次 = client.callTool('echo', { text: 'first' })
      // 等 tools/call 真发出去（此时 headers 已定；随后 set 不应影响它）
      await vi.waitFor(() => expect(已发.some((r) => r.method === 'tools/call')).toBe(true))
      client.setRuntimeHeaders({ 'X-Runtime': 'one', 'X-Static': 'overridden' })
      放行()
      await 首次
      const 在途 = 已发.find((r) => r.method === 'tools/call')!.headers
      expect(在途['X-Runtime'], '在途请求不被后续 set 影响').toBeUndefined()
      expect(在途['X-Static']).toBe('yes')

      // 下一次请求：runtime 叠加在静态之上（整体替换）
      await client.callTool('echo', { text: 'second' })
      const 后续 = 已发.at(-1)!.headers
      expect(后续['X-Runtime']).toBe('one')
      expect(后续['X-Static']).toBe('overridden')

      // set(undefined) ⇒ 回到静态
      client.setRuntimeHeaders(undefined)
      await client.callTool('echo', { text: 'third' })
      const 复位 = 已发.at(-1)!.headers
      expect(复位['X-Runtime']).toBeUndefined()
      expect(复位['X-Static']).toBe('yes')
    } finally {
      client.close()
    }
  })
})

/** V-04 对抗审查修复：通知超时、装配面 runtime headers、stateless 测试补洞。 */
describe('V-04 审查修复', () => {
  type 已发 = { method?: string; headers: Record<string, string> }
  function 假server(): { mock: typeof fetch; 已发: 已发[] } {
    const 已发: 已发[] = []
    let n = 0
    const mock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { id?: number; method?: string }
      const headers = (init.headers ?? {}) as Record<string, string>
      已发.push({ method: body.method, headers })
      if (body.id === undefined) return new Response('', { status: 202 })
      if (body.method === 'initialize') {
        n += 1
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26', capabilities: {} } }), {
          status: 200, headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': `sess-${n}` },
        })
      }
      const result = body.method === 'tools/call'
        ? { content: [{ type: 'text', text: 'ok' }] }
        : { tools: [{ name: 'echo', description: 'e', inputSchema: { type: 'object', properties: {} } }] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    return { mock, 已发 }
  }

  it('P1：initialized 通知挂死 ⇒ callTool 仍在 timeoutMs 内完成（best-effort 继续）', async () => {
    const mock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { id?: number; method?: string }
      if (body.id === undefined) {
        // 通知：永不回，只在 abort 时拒绝（模拟「server 收下但不回 / 反代不 flush」）
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      }
      const result = body.method === 'initialize'
        ? { protocolVersion: '2025-03-26', capabilities: {} }
        : { content: [{ type: 'text', text: 'ok' }] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', fetch: mock, stateless: true, timeoutMs: 120 })
    const started = Date.now()
    try {
      const out = await client.callTool('echo', { text: 'x' })
      expect(out.content, '通知超时不影响业务调用').toBe('ok')
      expect(Date.now() - started, '不被挂死的通知拖住').toBeLessThan(2_000)
    } finally {
      client.close()
    }
  })

  it('P2#1：stateless 下 listTools 每次新会话；connectMcpServer({stateless}) 端到端', async () => {
    const a = 假server()
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', fetch: a.mock, stateless: true })
    try {
      await client.listTools()
      await client.listTools()
      expect(a.已发.filter((r) => r.method === 'initialize'), 'listTools 也每次新会话').toHaveLength(2)
    } finally {
      client.close()
    }

    const b = 假server()
    const handle = await connectMcpServer({ transport: 'http', url: 'https://x/mcp', fetch: b.mock, serverName: 'demo', stateless: true })
    try {
      expect(b.已发.filter((r) => r.method === 'initialize'), 'connect 时 listTools 自建一次会话').toHaveLength(1)
      const echo = handle.tools.find((t) => t.name === 'mcp__demo__echo')!
      const out = await echo.run({ text: 'ns' })
      expect(out).toEqual({ kind: 'success', output: 'ok' })
      expect(b.已发.filter((r) => r.method === 'initialize'), '每次 tool run 再自建一次').toHaveLength(2)
    } finally {
      handle.close()
    }
  })

  it('P2#4：initialized 通知带本次 session id + runtime headers', async () => {
    const a = 假server()
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', fetch: a.mock, stateless: true })
    try {
      client.setRuntimeHeaders({ 'X-Runtime': 'r1' })
      await client.callTool('echo', { text: 'x' })
      const 通知 = a.已发.find((r) => r.method === 'notifications/initialized')
      expect(通知, '通知要发').toBeDefined()
      expect(通知!.headers['Mcp-Session-Id'], '通知带本次会话 id').toBe('sess-1')
      expect(通知!.headers['X-Runtime'], '通知也带 runtime headers').toBe('r1')
    } finally {
      client.close()
    }
  })

  it('P2#4：runtime headers 不能顶掉 Mcp-Session-Id（协议头最后）', async () => {
    const a = 假server()
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', fetch: a.mock })
    try {
      await client.listTools() // 建立会话：sess-1
      client.setRuntimeHeaders({ 'Mcp-Session-Id': 'evil' })
      await client.callTool('echo', { text: 'x' })
      expect(a.已发.at(-1)!.headers['Mcp-Session-Id'], '运行时 header 不得覆盖会话标识').toBe('sess-1')
    } finally {
      client.close()
    }
  })

  it('P2#4：stateful close 后 open() 明确拒绝（不能静默成功）', async () => {
    const a = 假server()
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', fetch: a.mock })
    client.close()
    await expect(client.open()).rejects.toThrow(/MCP 已关闭/)
  })

  it('P2#4：setRuntimeHeaders({}) 与 undefined 一样回静态', async () => {
    const a = 假server()
    const client = new McpHttpClient({
      transport: 'http', url: 'https://x/mcp', fetch: a.mock, headers: { 'X-Static': 'yes' },
    })
    try {
      client.setRuntimeHeaders({ 'X-Runtime': 'r' })
      await client.callTool('echo', { text: 'a' })
      expect(a.已发.at(-1)!.headers['X-Runtime']).toBe('r')
      client.setRuntimeHeaders({})
      await client.callTool('echo', { text: 'b' })
      expect(a.已发.at(-1)!.headers['X-Runtime']).toBeUndefined()
      expect(a.已发.at(-1)!.headers['X-Static']).toBe('yes')
      client.setRuntimeHeaders({ 'X-Runtime': 'r' })
      client.setRuntimeHeaders(undefined)
      await client.callTool('echo', { text: 'c' })
      expect(a.已发.at(-1)!.headers['X-Runtime']).toBeUndefined()
    } finally {
      client.close()
    }
  })

  it('P2#4：stateless close() 后再调用 ⇒ 明确抛「已关闭」', async () => {
    const a = 假server()
    const client = new McpHttpClient({ transport: 'http', url: 'https://x/mcp', fetch: a.mock, stateless: true })
    client.close()
    await expect(client.callTool('echo', {})).rejects.toThrow(/已关闭/)
    await expect(client.listTools()).rejects.toThrow(/已关闭/)
  })

  it('P2#3：McpServerHandle.setRuntimeHeaders 轮换后下一请求生效', async () => {
    const a = 假server()
    const handle = await connectMcpServer({ transport: 'http', url: 'https://x/mcp', fetch: a.mock, serverName: 'demo' })
    try {
      const echo = handle.tools.find((t) => t.name === 'mcp__demo__echo')!
      await echo.run({ text: 'a' })
      expect(a.已发.at(-1)!.headers['X-Runtime']).toBeUndefined()
      handle.setRuntimeHeaders?.({ 'X-Runtime': 'r2' })
      await echo.run({ text: 'b' })
      expect(a.已发.at(-1)!.headers['X-Runtime'], '轮换后下一请求生效').toBe('r2')
    } finally {
      handle.close()
    }
  })
})
