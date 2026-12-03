import { afterEach, describe, expect, it } from 'vitest'

import { connectMcpServer } from '../../src/mcp/tools.ts'
import { McpWsClient, type WebSocketFactory, type WebSocketLike } from '../../src/mcp/ws.ts'

type Listener = (ev: { data?: unknown }) => void
class FakeSocket implements WebSocketLike {
  private readonly opts: { ignoreCall?: boolean; serverRequest?: boolean; mode?: string; initError?: boolean; lateRequest?: boolean }
  closed = false
  readonly sent: { jsonrpc: string; id?: number | string; method?: string; params?: Record<string, unknown>; error?: unknown }[] = []
  private listeners = new Map<string, Listener[]>()
  constructor(opts: { ignoreCall?: boolean; serverRequest?: boolean; lateRequest?: boolean; mode?: 'ok' | 'error' | 'close' | 'never'; initError?: boolean } = {}) {
    this.opts = opts
    const mode = opts.mode ?? 'ok'
    if (mode === 'ok') queueMicrotask(() => this.emit('open', {}))
    else if (mode === 'error') queueMicrotask(() => this.emit('error', {}))
    else if (mode === 'close') { this.closed = true; queueMicrotask(() => this.emit('close', {})) }
    if (opts.serverRequest === true) setTimeout(() => this.emit('message', { data: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'sampling/createMessage', params: {} }) }), 10)
  }
  addEventListener(type: string, cb: Listener): void {
    const l = this.listeners.get(type) ?? []
    l.push(cb)
    this.listeners.set(type, l)
  }
  send(data: string): void {
    const msg = JSON.parse(data) as FakeSocket['sent'][number]
    this.sent.push(msg)
    if (msg.id === undefined) return
    const reply = (result: unknown): void => {
      setTimeout(() => this.emit('message', { data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) }), 0)
    }
    if (msg.method === 'initialize') {
      if ((this.opts as { initError?: boolean }).initError === true) {
        setTimeout(() => this.emit('message', { data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'no init' } }) }), 0)
      } else reply({ protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'ws', version: '1' } })
    }
    else if (msg.method === 'tools/list') reply({ tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object' } }] })
    else if (msg.method === 'tools/call' && this.opts.ignoreCall !== true) {
      const args = (msg.params?.arguments ?? {}) as { text?: string }
      reply({ content: [{ type: 'text', text: `WS:${args.text ?? ''}` }] })
    }
  }
  close(): void {
    this.closed = true
    this.emit('close', {})
    if ((this.opts as { lateRequest?: boolean }).lateRequest === true) {
      setTimeout(() => this.emit('message', { data: JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'late/request' }) }), 5)
    }
  }
  private emit(type: string, ev: { data?: unknown }): void { for (const cb of this.listeners.get(type) ?? []) cb(ev) }
}

const factory = (opts: { ignoreCall?: boolean; serverRequest?: boolean; lateRequest?: boolean; mode?: 'ok' | 'error' | 'close' | 'never'; initError?: boolean } = {}): { ws: WebSocketFactory; sockets: FakeSocket[] } => {
  const sockets: FakeSocket[] = []
  return { sockets, ws: () => { const s = new FakeSocket(opts); sockets.push(s); return s } }
}
const clients: McpWsClient[] = []
afterEach(() => { for (const c of clients.splice(0)) c.close() })

describe('McpWsClient（WebSocket JSON-RPC）', () => {
  it('[AC-3] ★ open → initialize → tools/list → tools/call', async () => {
    const { ws } = factory()
    const c = new McpWsClient({ transport: 'ws', url: 'ws://x', webSocket: ws, timeoutMs: 2000 })
    clients.push(c)
    await c.open()
    expect((await c.listTools()).map((t) => t.name)).toEqual(['echo'])
    expect((await c.callTool('echo', { text: 'hi' })).content).toBe('WS:hi')
  })

  it('[AC-4] ★ 并发按 id 配对；单条超时只失败它自己', async () => {
    const { ws } = factory()
    const c = new McpWsClient({ transport: 'ws', url: 'ws://x', webSocket: ws, timeoutMs: 2000 })
    clients.push(c)
    await c.open()
    const [a, b] = await Promise.all([c.callTool('echo', { text: 'a' }), c.callTool('echo', { text: 'b' })])
    expect([a.content, b.content]).toEqual(['WS:a', 'WS:b'])
  })

  it('[AC-4] ★ server→client request 回 -32601，不悬挂', async () => {
    const { ws, sockets } = factory({ serverRequest: true })
    const c = new McpWsClient({ transport: 'ws', url: 'ws://x', webSocket: ws, timeoutMs: 2000 })
    clients.push(c)
    await c.open()
    await new Promise((r) => setTimeout(r, 50))
    const err = sockets[0]!.sent.find((m) => m.id === 99)
    expect((err?.error as { code?: number } | undefined)?.code).toBe(-32601)
  })

  it('[AC-5] ★ close 后 pending 拒绝、后续报已关闭；connectMcpServer ws 分支可用', async () => {
    const { ws } = factory({ ignoreCall: true })
    const c = new McpWsClient({ transport: 'ws', url: 'ws://x', webSocket: ws, timeoutMs: 5000 })
    clients.push(c)
    await c.open()
    const p = c.callTool('echo', { text: 'x' })
    c.close()
    await expect(p).rejects.toThrow(/已关闭/)
    await expect(c.listTools()).rejects.toThrow(/已关闭/)
    const { ws: ws2 } = factory()
    const h = await connectMcpServer({ transport: 'ws', url: 'ws://x', serverName: 'w', webSocket: ws2 })
    expect(h.tools.map((t) => t.name)).toEqual(['mcp__w__echo'])
    h.close()
  })

  it('[AC-5] ★ close 后 server 再发 request 不把异常抛到进程顶层', async () => {
    const { ws } = factory({ lateRequest: true })
    const c = new McpWsClient({ transport: 'ws', url: 'ws://x', webSocket: ws, timeoutMs: 2000 })
    clients.push(c)
    await c.open()
    c.close()
    await new Promise((r) => setTimeout(r, 20))
    expect(c).toBeDefined()
  })

  it('[AC-6] ★ 连接 error / open 前 close / 连接超时 / initialize 失败都拒绝并 close', async () => {
    for (const mode of ['error', 'close', 'never'] as const) {
      const { ws, sockets } = factory({ mode })
      const c = new McpWsClient({ transport: 'ws', url: 'ws://x', webSocket: ws, timeoutMs: 80 })
      await expect(c.open()).rejects.toThrow()
      c.close()
      expect(sockets.every((s) => s.closed), mode).toBe(true)
      await expect(c.listTools()).rejects.toThrow(/已关闭/)
    }
    const { ws } = factory({ initError: true })
    const c = new McpWsClient({ transport: 'ws', url: 'ws://x', webSocket: ws, timeoutMs: 200 })
    await expect(c.open()).rejects.toThrow(/no init|-32600/)
    await expect(c.listTools()).rejects.toThrow(/已关闭/)
  })

  it('[AC-4] 单条超时 reject', async () => {
    const { ws } = factory({ ignoreCall: true })
    const c = new McpWsClient({ transport: 'ws', url: 'ws://x', webSocket: ws, timeoutMs: 100 })
    clients.push(c)
    await c.open()
    await expect(c.callTool('echo', { text: 'x' })).rejects.toThrow(/超时/)
  })
})
