/**
 * MCP streamable-http 客户端（spec/mcp-client.md 演进，2025-03-26 transport）：
 * 单 POST endpoint，JSON 或 text/event-stream 响应。config 可带任意 headers（真实 server 多用 Bearer token）。
 * OAuth 流程 Out of Scope（RFC8414+PKCE 需真 IdP）——静态 headers 覆盖 v1。notifications（无 id POST）不做。
 * fetch 注入（对齐 LlmClient.doFetch 先例，测试注入用）。每请求独立 POST + AbortController 超时。
 * 实现 McpRpcClient（与 McpStdioClient 同 seam）。
 */
import { mcpTextOfResult, type McpRpcClient, type McpToolDecl } from './client.ts'

export interface McpHttpConfig {
  transport: 'http'
  /** streamable-http endpoint（POST 全 JSON-RPC）。 */
  url: string
  /** 附加 headers（如 { Authorization: 'Bearer …' }）。 */
  headers?: Record<string, string>
  /** 单请求超时 ms（缺省 15s；盖整个 exchange 含 SSE 流）。 */
  timeoutMs?: number
  /** 协议/会话调试日志（缺省静默）。 */
  log?: (line: string) => void
  /** fetch 注入（测试用；缺省全局 fetch）。 */
  fetch?: typeof fetch
  /** 装配用 server 名（工具名前缀 mcp__<serverName>__<tool>）；缺省 http 用 hostname。 */
  serverName?: string
}

interface Exchange {
  result: unknown
  sessionHeader: string | null
}

/** streamable-http 协议版本（stdio 用 2024-11-05，各自常量不统一）。 */
const PROTOCOL_VERSION = '2025-03-26'

export class McpHttpClient implements McpRpcClient {
  private readonly cfg: McpHttpConfig
  private readonly doFetch: typeof fetch
  private readonly timeoutMs: number
  private opened = false
  private opening: Promise<void> | undefined
  private sessionId: string | undefined
  private closed = false
  private nextId = 1

  constructor(cfg: McpHttpConfig) {
    this.cfg = cfg
    this.doFetch = cfg.fetch ?? fetch
    this.timeoutMs = cfg.timeoutMs ?? 15_000
  }

  private get log(): (s: string) => void {
    return this.cfg.log ?? (() => undefined)
  }

  /** 连接并握手（幂等 + opening dedupe 防并发双 initialize）。失败 fail loud。 */
  async open(): Promise<void> {
    if (this.opened) return
    if (this.opening) return this.opening
    this.opening = (async () => {
      if (this.closed) throw new Error('MCP 已关闭')
      const ex = await this.exchange(this.nextId++, 'initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'daluo', version: '0.1.0' },
      })
      if (ex.sessionHeader) this.sessionId = ex.sessionHeader
      const pv = (ex.result as { protocolVersion?: string } | null)?.protocolVersion
      if (pv && pv !== PROTOCOL_VERSION) this.log(`[warn] server protocolVersion=${pv}（client 用 ${PROTOCOL_VERSION}，接受不硬拒）`)
      this.opened = true
      this.opening = undefined
    })().catch((err) => {
      this.opening = undefined
      throw err
    })
    return this.opening
  }

  /** 列工具声明。须先 open（自动 open）。 */
  async listTools(): Promise<McpToolDecl[]> {
    if (!this.opened) await this.open()
    const ex = await this.exchange(this.nextId++, 'tools/list', {})
    const tools = (ex.result as { tools?: McpToolDecl[] } | null)?.tools ?? []
    return tools
  }

  /** 调工具。返回文本内容 + 是否错误。 */
  async callTool(name: string, args: Record<string, unknown>): Promise<{ content: string; isError: boolean }> {
    if (!this.opened) await this.open()
    const ex = await this.exchange(this.nextId++, 'tools/call', { name, arguments: args })
    return mcpTextOfResult(ex.result as { content?: { type?: string; text?: string }[]; isError?: boolean } | null, name)
  }

  /** 关连接（标记 closed；在飞请求靠各自 AbortController 由超时/取消终止）。 */
  close(): void {
    this.closed = true
    this.opened = false
  }

  /**
   * 发一次带 id 的 JSON-RPC 请求（POST + 响应解析），返回 result + session 头。
   * 响应分发：JSON（application/json）单响应 / SSE（text/event-stream）扫 data: 行按 id 匹配。
   * 错误：非 2xx → 'MCP HTTP <status>: <body前200>'; 202/空 body → 清晰错（不静默成功）；
   * 超时（AbortController abort）→ 'MCP HTTP 请求超时'。notifications（无 id）v1 不做。
   */
  private async exchange(id: number, method: string, params: unknown): Promise<Exchange> {
    if (this.closed) throw new Error('MCP 已关闭')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.doFetch(this.cfg.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...this.cfg.headers,
          ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: controller.signal,
      })
      const sessionHeader = response.headers.get('mcp-session-id')
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(`MCP HTTP ${response.status}: ${text.slice(0, 200)}`)
      }
      if (response.status === 202) {
        throw new Error('MCP HTTP 202：server 把请求当 notification 处理（v1 只发带 id 请求，或需 session 流程）')
      }
      const ctype = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
      const result =
        ctype === 'text/event-stream' ? await this.readSseResult(response, id) : await this.readJsonResult(response)
      return { result, sessionHeader }
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`MCP HTTP 请求超时（${this.timeoutMs}ms）：${method}`)
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  private async readJsonResult(response: Response): Promise<unknown> {
    const text = await response.text()
    const trimmed = text.trim()
    if (!trimmed) throw new Error('MCP HTTP：空响应（server 可能需 session 初始化或把请求当 notification）')
    let msg: { result?: unknown; error?: { code: number; message: string } }
    try {
      msg = JSON.parse(trimmed) as { result?: unknown; error?: { code: number; message: string } }
    } catch {
      throw new Error('MCP HTTP：响应非 JSON-RPC JSON')
    }
    if (msg.error) throw new Error(`MCP ${msg.error.code}: ${msg.error.message}`)
    return msg.result
  }

  /** 读 SSE 响应体，扫 data: 行，找到本请求 id 的 JSON-RPC → resolve；[DONE]/[heartbeat]/注释忽略。 */
  private async readSseResult(response: Response, wantId: number): Promise<unknown> {
    if (!response.body) throw new Error('MCP HTTP：SSE 响应无 body')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let idx: number
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trimEnd()
          buf = buf.slice(idx + 1)
          if (!line.startsWith('data:')) continue // 注释/空行/event 行忽略
          const data = line.slice('data:'.length).trim()
          if (data === '' || data === '[DONE]' || data === '[heartbeat]') continue
          let msg: { id?: number | string; result?: unknown; error?: { code: number; message: string } }
          try {
            msg = JSON.parse(data) as { id?: number | string; result?: unknown; error?: { code: number; message: string } }
          } catch {
            continue // 坏行忽略（流式是过程态）
          }
          if (msg.id !== undefined && msg.id === wantId) {
            if (msg.error) throw new Error(`MCP ${msg.error.code}: ${msg.error.message}`)
            return msg.result
          }
          // 其它 id 的通知/事件 → v1 忽略
        }
      }
    } finally {
      // abort 时 reader.read 抛 AbortError → exchange catch 转超时
    }
    throw new Error('MCP HTTP：SSE 流结束未匹配到本请求响应')
  }
}
