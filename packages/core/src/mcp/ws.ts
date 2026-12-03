/**
 * MCP WebSocket 客户端（spec/mcp-ws.md）：WebSocket 上的 JSON-RPC；不引第三方 SDK。
 * 可注入 `webSocket` 工厂（测试用假 socket）；生产缺省用 Node 全局 WebSocket。
 */
import { artifactSpec, mcpTextOfResult, type McpContentBlock, type McpRpcClient, type McpToolDecl, type McpToolEffects, type McpToolText } from './client.ts'

export interface WebSocketLike {
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: string, cb: (ev: { data?: unknown }) => void): void
}
export type WebSocketFactory = (url: string) => WebSocketLike

export interface McpWsConfig {
  transport: 'ws'
  url: string
  timeoutMs?: number
  effects?: McpToolEffects
  serverName?: string
  artifactDir?: string
  imageMaxCount?: number
  imageMaxBytes?: number
  log?: (line: string) => void
  /** 测试注入；缺省 Node 全局 WebSocket。 */
  webSocket?: WebSocketFactory
}

const PROTOCOL_VERSION = '2024-11-05'

function 默认工厂(url: string): WebSocketLike {
  const C = (globalThis as { WebSocket?: new (url: string) => unknown }).WebSocket
  if (C === undefined) throw new Error('MCP WS：当前 Node 没有全局 WebSocket')
  return new C(url) as WebSocketLike
}

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class McpWsClient implements McpRpcClient {
  private readonly cfg: McpWsConfig
  private readonly timeoutMs: number
  private readonly factory: WebSocketFactory
  private socket: WebSocketLike | undefined
  private opened = false
  private opening: Promise<void> | undefined
  private closed = false
  private nextId = 1
  private pending = new Map<number, Pending>()

  constructor(cfg: McpWsConfig) {
    this.cfg = cfg
    this.timeoutMs = cfg.timeoutMs ?? 15_000
    this.factory = cfg.webSocket ?? 默认工厂
  }

  private get log(): (s: string) => void {
    return this.cfg.log ?? (() => undefined)
  }

  async open(): Promise<void> {
    if (this.closed) throw new Error('MCP 已关闭')
    if (this.opened) return
    if (this.opening) return this.opening
    this.opening = (async () => {
      const socket = this.factory(this.cfg.url)
      this.socket = socket
      socket.addEventListener('message', (ev) => this.onMessage(ev.data))
      socket.addEventListener('close', () => this.onSocketClose())
      await new Promise<void>((resolve, reject) => {
        let settled = false
        const done = (fn: () => void): void => { if (settled) return; settled = true; clearTimeout(timer); fn() }
        const timer = setTimeout(() => done(() => reject(new Error(`MCP WS 连接超时（${this.timeoutMs}ms）`))), this.timeoutMs)
        socket.addEventListener('open', () => done(resolve))
        socket.addEventListener('error', () => done(() => reject(new Error('MCP WS 连接失败'))))
        socket.addEventListener('close', () => done(() => reject(new Error('MCP WS 连接被关闭'))))
      })
      try {
        const init = await this.rpc('initialize', {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'daluo', version: '0.1.0' },
        })
        const pv = (init as { protocolVersion?: string } | null)?.protocolVersion
        if (pv && pv !== PROTOCOL_VERSION) this.log(`[warn] server protocolVersion=${pv}（client 用 ${PROTOCOL_VERSION}，接受不硬拒）`)
        this.opened = true
        this.opening = undefined
        this.notify('notifications/initialized', {})
      } catch (err) {
        this.close()
        throw err
      }
    })().catch((err) => {
      this.close()
      this.opening = undefined
      throw err
    })
    return this.opening
  }

  async listTools(): Promise<McpToolDecl[]> {
    if (!this.opened) await this.open()
    const result = await this.rpc('tools/list', {})
    return (result as { tools?: McpToolDecl[] } | null)?.tools ?? []
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolText> {
    if (!this.opened) await this.open()
    const result = await this.rpc('tools/call', { name, arguments: args })
    return mcpTextOfResult(
      result as { content?: McpContentBlock[]; isError?: boolean; structuredContent?: unknown } | null,
      name,
      artifactSpec(this.cfg, name),
    )
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.opened = false
    try { this.socket?.close() } catch { /* 已关 */ }
    this.failAll(new Error('MCP 已关闭'))
  }

  private onMessage(raw: unknown): void {
    // 监听器里的任何异常都不能冒到进程顶层（同 stdio 的 #36 护栏）
    try {
      const text = typeof raw === 'string'
        ? raw
        : raw instanceof ArrayBuffer
          ? new TextDecoder().decode(raw)
          : ArrayBuffer.isView(raw)
            ? new TextDecoder().decode(new Uint8Array(raw.buffer as ArrayBuffer, raw.byteOffset, raw.byteLength))
            : typeof raw === 'object' && raw !== null && typeof (raw as { text?: unknown }).text === 'function'
              ? undefined
              : String(raw)
      if (text === undefined) {
        void (raw as { text: () => Promise<string> }).text().then((t) => this.onMessage(t)).catch(() => undefined)
        return
      }
      let msg: { id?: number | string; result?: unknown; error?: { code: number; message: string }; method?: string }
      try { msg = JSON.parse(text) as typeof msg } catch { this.log('[warn] MCP WS 收到非 JSON，忽略'); return }
      if (msg.method !== undefined && msg.id !== undefined) {
        try { this.send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'client does not implement server requests' } }) } catch { /* 关闭窗口：忽略 */ }
        return
      }
      if (msg.id !== undefined) {
        const id = typeof msg.id === 'number' ? msg.id : Number(msg.id)
        if (!Number.isFinite(id)) return
        const p = this.pending.get(id)
        if (p === undefined) return
        this.pending.delete(id)
        clearTimeout(p.timer)
        if (msg.error) p.reject(new Error(`MCP ${msg.error.code}: ${msg.error.message}`))
        else p.resolve(msg.result)
      }
    } catch (err) {
      this.log(`[warn] MCP WS message 处理失败（忽略）：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private onSocketClose(): void {
    if (this.closed) return
    this.closed = true
    this.opened = false
    this.failAll(new Error('MCP WS 连接已关闭'))
  }

  private rpc(method: string, params: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('MCP 已关闭'))
    if (this.socket === undefined) return Promise.reject(new Error('MCP WS 尚未连接'))
    const id = this.nextId++
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP WS 请求超时（${this.timeoutMs}ms）：${method}`))
      }, this.timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try { this.send({ jsonrpc: '2.0', id, method, params }) } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private notify(method: string, params: unknown): void {
    try { this.send({ jsonrpc: '2.0', method, params }) } catch (err) {
      this.log(`[warn] ${method} 通知失败（忽略）：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private send(msg: unknown): void {
    if (this.closed) throw new Error('MCP 已关闭')
    this.socket?.send(JSON.stringify(msg))
  }

  private failAll(err: Error): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
      this.pending.delete(id)
    }
  }
}
