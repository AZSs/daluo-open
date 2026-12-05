/**
 * MCP legacy HTTP+SSE 客户端（spec/mcp-sse.md，2024-11-05 transport）。
 *
 * GET 长连读 SSE；`event: endpoint` 给 POST 地址；`event: message` 回 JSON-RPC。
 * 只实现 McpRpcClient seam（open/listTools/callTool/close）；不复制工具包装/结果文本化。
 */
import { artifactSpec, mcpTextOfResult, type McpContentBlock, type McpRpcClient, type McpToolDecl, type McpToolEffects, type McpToolText } from './client.ts'

export interface McpSseConfig {
  transport: 'sse'
  url: string
  headers?: Record<string, string>
  timeoutMs?: number
  effects?: McpToolEffects
  serverName?: string
  artifactDir?: string
  imageMaxCount?: number
  imageMaxBytes?: number
  log?: (line: string) => void
  fetch?: typeof fetch
}

const PROTOCOL_VERSION = '2024-11-05'

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export class McpSseClient implements McpRpcClient {
  private readonly cfg: McpSseConfig
  private readonly doFetch: typeof fetch
  private readonly timeoutMs: number
  private endpoint: string | undefined
  private opened = false
  private opening: Promise<void> | undefined
  private closed = false
  private nextId = 1
  private streamAbort: AbortController | undefined
  private pending = new Map<number, Pending>()
  private runtimeHeaders: Record<string, string> = {}
  private postAborts = new Set<AbortController>()

  constructor(cfg: McpSseConfig) {
    this.cfg = cfg
    this.doFetch = cfg.fetch ?? fetch
    this.timeoutMs = cfg.timeoutMs ?? 15_000
  }

  private get log(): (s: string) => void {
    return this.cfg.log ?? (() => undefined)
  }

  async open(): Promise<void> {
    if (this.closed) throw new Error('MCP 已关闭')
    if (this.opened) return
    if (this.opening) return this.opening
    this.opening = (async () => {
      const controller = new AbortController()
      this.streamAbort = controller
      const endpoint = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`MCP SSE 等待 endpoint 超时（${this.timeoutMs}ms）`))
          controller.abort()
        }, this.timeoutMs)
        this.endpointWait = { resolve: (v) => { clearTimeout(timer); resolve(v) }, reject: (e) => { clearTimeout(timer); reject(e) } }
      })
      // 失败路径可能在 await 之前就 reject；先认领，避免 Node 默认模式下 unhandledRejection 崩进程
      void endpoint.catch(() => undefined)
      let res: Response
      try {
        res = await this.doFetch(this.cfg.url, {
          method: 'GET',
          headers: { Accept: 'text/event-stream', ...this.cfg.headers, ...this.runtimeHeaders },
          signal: controller.signal,
        })
      } catch (err) {
        this.endpointWait?.reject(err instanceof Error ? err : new Error(String(err)))
        this.endpointWait = undefined
        controller.abort()
        throw err
      }
      if (!res.ok) {
        this.endpointWait?.reject(new Error(`MCP SSE ${res.status}`))
        this.endpointWait = undefined
        controller.abort()
        throw new Error(`MCP SSE ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`)
      }
      if (!res.body) {
        this.endpointWait?.reject(new Error('MCP SSE：响应无 body'))
        this.endpointWait = undefined
        controller.abort()
        throw new Error('MCP SSE：响应无 body')
      }
      void this.readStream(res.body, controller)
      this.endpoint = await endpoint
      let init: unknown
      try {
        init = await this.rpc('initialize', {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'daluo', version: '0.1.0' },
        })
      } catch (err) {
        this.close()
        throw err
      }
      const pv = (init as { protocolVersion?: string } | null)?.protocolVersion
      if (pv && pv !== PROTOCOL_VERSION) this.log(`[warn] server protocolVersion=${pv}（client 用 ${PROTOCOL_VERSION}，接受不硬拒）`)
      this.opened = true
      this.opening = undefined
      await this.notify('notifications/initialized', {})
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
    this.streamAbort?.abort()
    for (const c of this.postAborts) c.abort()
    this.postAborts.clear()
    this.endpointWait?.reject(new Error('MCP SSE 已关闭'))
    this.endpointWait = undefined
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error('MCP SSE 已关闭'))
      this.pending.delete(id)
    }
  }

  setRuntimeHeaders(headers?: Record<string, string>): void {
    this.runtimeHeaders = { ...(headers ?? {}) }
  }

  private endpointWait: { resolve: (v: string) => void; reject: (e: Error) => void } | undefined

  private async readStream(body: ReadableStream<Uint8Array>, controller: AbortController): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        buf = buf.replace(/\r\n/g, '\n')
        let idx: number
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          this.dispatchFrame(raw)
        }
      }
      if (!this.closed) {
        this.closed = true
        this.opened = false
        this.failAll(new Error('MCP SSE 流已结束'))
      }
    } catch (err) {
      if (!this.closed) {
        this.closed = true
        this.opened = false
        this.failAll(err instanceof Error ? err : new Error(String(err)))
      }
    } finally {
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
      if (!controller.signal.aborted) controller.abort()
    }
  }

  private dispatchFrame(raw: string): void {
    let event = 'message'
    const data: string[] = []
    for (const line of raw.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    const text = data.join('\n')
    if (text === '') return
    if (event === 'endpoint') {
      try {
        this.endpointWait?.resolve(new URL(text, this.cfg.url).toString())
      } catch (err) {
        this.endpointWait?.reject(err instanceof Error ? err : new Error(String(err)))
      }
      this.endpointWait = undefined
      return
    }
    if (event !== 'message') return
    let msg: { id?: number | string; result?: unknown; error?: { code: number; message: string }; method?: string }
    try {
      msg = JSON.parse(text) as typeof msg
    } catch {
      this.log('[warn] MCP SSE 收到非 JSON message，忽略')
      return
    }
    // server→client 请求：v1 回 method-not-found，不静默悬挂（数字 id 也先走这里）
    if (msg.method !== undefined && msg.id !== undefined) {
      void this.replyError(msg.id, -32601, 'client does not implement server requests').catch(() => undefined)
      return
    }
    if (msg.id !== undefined && typeof msg.id === 'number') {
      const p = this.pending.get(msg.id)
      if (p === undefined) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) p.reject(new Error(`MCP ${msg.error.code}: ${msg.error.message}`))
      else p.resolve(msg.result)
      return
    }
  }

  private rpc(method: string, params: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('MCP SSE 已关闭'))
    if (this.endpoint === undefined) return Promise.reject(new Error('MCP SSE 尚未收到 endpoint'))
    const id = this.nextId++
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP SSE 请求超时（${this.timeoutMs}ms）：${method}`))
      }, this.timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      void this.post(this.endpoint!, { jsonrpc: '2.0', id, method, params })
        .then(async (res) => {
          if (!res.ok) {
            const text = await res.text().catch(() => '')
            const p = this.pending.get(id)
            if (p) { this.pending.delete(id); clearTimeout(p.timer); p.reject(new Error(`MCP SSE ${res.status}: ${text.slice(0, 200)}`)) }
            return
          }
          // 兼容：某些 server 直接在 POST 响应体回 JSON-RPC（非标准但常见）
          const ctype = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
          if (ctype === 'application/json') {
            const text = await res.text().catch(() => '')
            if (text.trim() !== '') {
              try {
                const msg = JSON.parse(text) as { id?: number; result?: unknown; error?: { code: number; message: string } }
                if (msg.id === id) {
                  const p = this.pending.get(id)
                  if (p) { this.pending.delete(id); clearTimeout(p.timer); if (msg.error) p.reject(new Error(`MCP ${msg.error.code}: ${msg.error.message}`)); else p.resolve(msg.result) }
                }
              } catch { /* 非 JSON 忽略，等 SSE */ }
            }
          } else {
            await res.text().catch(() => '')
          }
        })
        .catch((err) => {
          const p = this.pending.get(id)
          if (p) { this.pending.delete(id); clearTimeout(p.timer); p.reject(err instanceof Error ? err : new Error(String(err))) }
        })
    })
  }

  private notify(method: string, params: unknown): Promise<void> {
    if (this.closed || this.endpoint === undefined) return Promise.resolve()
    return this.post(this.endpoint, { jsonrpc: '2.0', method, params }).then(async (res) => { await res.text().catch(() => '') }).catch((err) => {
      this.log(`[warn] ${method} 通知失败（忽略）：${err instanceof Error ? err.message : String(err)}`)
    })
  }

  private replyError(id: number | string, code: number, message: string): Promise<Response> {
    if (this.endpoint === undefined) return Promise.reject(new Error('MCP SSE 尚未收到 endpoint'))
    return this.post(this.endpoint, { jsonrpc: '2.0', id, error: { code, message } })
  }

  private post(url: string, body: unknown): Promise<Response> {
    const controller = new AbortController()
    this.postAborts.add(controller)
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    return this.doFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...this.cfg.headers, ...this.runtimeHeaders },
      body: JSON.stringify(body),
      signal: controller.signal,
    }).catch((err) => {
      if (controller.signal.aborted) throw new Error(`MCP SSE POST 超时（${this.timeoutMs}ms）`)
      throw err
    }).finally(() => {
      clearTimeout(timer)
      this.postAborts.delete(controller)
    })
  }

  private failAll(err: Error): void {
    this.endpointWait?.reject(err)
    this.endpointWait = undefined
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
      this.pending.delete(id)
    }
  }
}
