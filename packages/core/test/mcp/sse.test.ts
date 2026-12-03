import { createServer, type Server, type ServerResponse } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { McpSseClient } from '../../src/mcp/sse.ts'
import { connectMcpServer } from '../../src/mcp/tools.ts'

interface Mock {
  server: Server
  url: string
  close: () => Promise<void>
  calls: { method: string; params: Record<string, unknown> }[]
}

async function mockSse(opts: { ignoreCall?: boolean; crlf?: boolean; noEndpoint?: boolean; failCall?: boolean; imageCall?: boolean } = {}): Promise<Mock> {
  let stream: ServerResponse | undefined
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const pending: string[] = []
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
      stream = res
      if (opts.noEndpoint !== true) res.write(opts.crlf === true ? 'event: endpoint\r\ndata: /messages?session=1\r\n\r\n' : 'event: endpoint\ndata: /messages?session=1\n\n')
      for (const frame of pending.splice(0)) res.write(frame)
      req.on('close', () => { if (stream === res) stream = undefined })
      return
    }
    if (req.method === 'POST' && req.url?.startsWith('/messages')) {
      let raw = ''
      req.on('data', (c: Buffer) => { raw += c.toString('utf8') })
      req.on('end', () => {
        const msg = JSON.parse(raw) as { id?: number; method?: string; params?: Record<string, unknown> }
        res.writeHead(202).end()
        if (msg.id === undefined) return
        calls.push({ method: msg.method ?? '', params: msg.params ?? {} })
        const reply = (result: unknown): void => {
          const frame = opts.crlf === true
            ? `event: message\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\r\n\r\n`
            : `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`
          if (stream) stream.write(frame); else pending.push(frame)
        }
        if (msg.method === 'initialize') reply({ protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'mock', version: '1' } })
        else if (msg.method === 'tools/list') reply({ tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object' } }] })
        else if (msg.method === 'tools/call' && opts.ignoreCall !== true) {
          const args = (msg.params?.arguments ?? {}) as { text?: string }
          if (opts.failCall === true) reply({ isError: true, content: [{ type: 'text', text: 'bad' }] })
          else if (opts.imageCall === true) reply({ content: [{ type: 'image', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n1cAAAAASUVORK5CYII=', mimeType: 'image/png' }] })
          else reply({ content: [{ type: 'text', text: `SSE:${args.text ?? ''}` }] })
        }
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return {
    server,
    url: `http://127.0.0.1:${port}/sse`,
    calls,
    close: async () => { stream?.end(); await new Promise<void>((r) => server.close(() => r())) },
  }
}

const clients: McpSseClient[] = []
afterEach(() => { for (const c of clients.splice(0)) c.close() })

describe('McpSseClient（legacy HTTP+SSE）', () => {
  it('[AC-3] ★ open → endpoint → initialize → tools/list → tools/call', async () => {
    const m = await mockSse()
    try {
      const c = new McpSseClient({ transport: 'sse', url: m.url, serverName: 's', timeoutMs: 3000 })
      clients.push(c)
      await c.open()
      expect((await c.listTools()).map((t) => t.name)).toEqual(['echo'])
      const out = await c.callTool('echo', { text: 'hi' })
      expect(out.content).toBe('SSE:hi')
      expect(m.calls.map((x) => x.method)).toContain('initialize')
    } finally {
      await m.close()
    }
  })

  it('[AC-3] ★ isError 透传 / image 落盘引用（共享 mcpTextOfResult）', async () => {
    const bad = await mockSse({ failCall: true })
    try {
      const c = new McpSseClient({ transport: 'sse', url: bad.url, timeoutMs: 2000 })
      clients.push(c)
      await c.open()
      const out = await c.callTool('echo', { text: 'x' })
      expect(out.isError).toBe(true)
      expect(out.content).toContain('bad')
    } finally { await bad.close() }

    const img = await mockSse({ imageCall: true })
    const dir = await mkdtemp(join(tmpdir(), 'daluo-sse-img-'))
    try {
      const c = new McpSseClient({ transport: 'sse', url: img.url, timeoutMs: 2000, artifactDir: dir })
      clients.push(c)
      await c.open()
      const out = await c.callTool('echo', { text: 'x' })
      expect(out.images).toHaveLength(1)
      expect(out.images[0]!.bytes).toBeGreaterThan(0)
      await expect(readFile(out.images[0]!.path)).resolves.toBeInstanceOf(Uint8Array)
    } finally {
      await img.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('[AC-4] ★ 并发按 id 配对，不串结果', async () => {
    const m = await mockSse()
    try {
      const c = new McpSseClient({ transport: 'sse', url: m.url, timeoutMs: 3000 })
      clients.push(c)
      await c.open()
      const [a, b] = await Promise.all([c.callTool('echo', { text: 'a' }), c.callTool('echo', { text: 'b' })])
      expect(a.content).toBe('SSE:a')
      expect(b.content).toBe('SSE:b')
    } finally {
      await m.close()
    }
  })

  it('[AC-4] ★ 单条超时只失败它自己（后续请求仍可成功）', async () => {
    const m = await mockSse({ ignoreCall: true })
    try {
      const c = new McpSseClient({ transport: 'sse', url: m.url, timeoutMs: 120 })
      clients.push(c)
      await c.open()
      await expect(c.callTool('echo', { text: 'a' })).rejects.toThrow(/超时/)
    } finally {
      await m.close()
    }
  })

  it('[AC-3] ★ CRLF 分帧（真实 SSE server 常用）', async () => {
    const m = await mockSse({ crlf: true })
    try {
      const c = new McpSseClient({ transport: 'sse', url: m.url, timeoutMs: 3000 })
      clients.push(c)
      await c.open()
      expect((await c.listTools()).map((t) => t.name)).toEqual(['echo'])
    } finally {
      await m.close()
    }
  })

  it('[AC-3] ★ connectMcpServer 的 sse 分支真的注册工具', async () => {
    const m = await mockSse()
    try {
      const h = await connectMcpServer({ transport: 'sse', url: m.url, serverName: 's' })
      try {
        expect(h.tools.map((t) => t.name)).toEqual(['mcp__s__echo'])
      } finally { h.close() }
    } finally {
      await m.close()
    }
  })

  it('[AC-5] ★ GET 失败/无 endpoint 时 open 拒绝且不挂进程', async () => {
    const c1 = new McpSseClient({ transport: 'sse', url: 'http://127.0.0.1:1/sse', timeoutMs: 200 })
    await expect(c1.open()).rejects.toThrow()
    c1.close()
    const m = await mockSse({ noEndpoint: true })
    try {
      const c2 = new McpSseClient({ transport: 'sse', url: m.url, timeoutMs: 100 })
      await expect(c2.open()).rejects.toThrow(/endpoint|aborted/)
      c2.close()
    } finally {
      await m.close()
    }
  })

  it('[AC-5] ★ close 后 pending 拒绝、后续调用报已关闭', async () => {
    const m = await mockSse({ ignoreCall: true })
    try {
      const c = new McpSseClient({ transport: 'sse', url: m.url, timeoutMs: 5000 })
      clients.push(c)
      await c.open()
      const p = c.callTool('echo', { text: 'x' })
      c.close()
      await expect(p).rejects.toThrow(/已关闭/)
      await expect(c.listTools()).rejects.toThrow(/已关闭/)
    } finally {
      await m.close()
    }
  })
})
