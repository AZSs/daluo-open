/**
 * MCP streamable-http 客户端（spec/mcp-client.md 演进，2025-03-26 transport）：
 * 单 POST endpoint，JSON 或 text/event-stream 响应。config 可带任意 headers（真实 server 多用 Bearer token）。
 * OAuth 流程 Out of Scope（RFC8414+PKCE 需真 IdP）——静态 headers 覆盖 v1。initialize 后发
 * notifications/initialized（best-effort）进入正常阶段；其余 notifications（主动推送）v1 不做。
 * fetch 注入（对齐 LlmClient.doFetch 先例，测试注入用）。每请求独立 POST + AbortController 超时。
 * 实现 McpRpcClient（与 McpStdioClient 同 seam）。
 */
import { artifactSpec, mcpTextOfResult, type McpContentBlock, type McpRpcClient, type McpToolDecl, type McpToolEffects, type McpToolText } from './client.ts'

export interface McpHttpConfig {
  /** 非文本内容块（截图）的落盘目录（缺省不落盘，只注明）。语义同 stdio 配置。 */
  artifactDir?: string
  /** 单次调用落盘图片数上限（缺省见 blocks.ts）。 */
  imageMaxCount?: number
  /** 单次调用落盘图片合计字节上限（缺省见 blocks.ts）。 */
  imageMaxBytes?: number
  /** 副作用档（缺省 `world`，见 client.ts 的 McpToolEffects）。 */
  effects?: McpToolEffects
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
  /** 装配用 server 名（显式才作工具名前缀 mcp__<serverName>__<tool>；缺省 = raw 名）。 */
  serverName?: string
  /**
   * **无状态模式**（缺省 false = 现有长连路径，行为不变）。
   *
   * true 时 `listTools` / `callTool` **每次调用各自新建一次会话**
   * （initialize → notifications/initialized → 该请求），会话 id 只在本次调用内使用、不写回实例。
   * 适用于「server 不支持/不需要会话复用」「多个进程共享一个 endpoint」「按调用水平扩展」的场景。
   */
  stateless?: boolean
}

interface Exchange {
  result: unknown
  sessionHeader: string | null
}

/** streamable-http 协议版本（stdio 用 2024-11-05，各自常量不统一）。 */
const PROTOCOL_VERSION = '2025-03-26'
const 关闭原因 = Symbol('MCP 已关闭')

/** 让「读 body/SSE reader」也能被 close 的 signal 中止（注入 fetch / 某些实现不把 abort 传给流）。 */
function 可中止<T>(任务: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const 中止 = (): void => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    if (signal.aborted) { 中止(); return }
    signal.addEventListener('abort', 中止, { once: true })
    void 任务.then(
      (值) => { signal.removeEventListener('abort', 中止); resolve(值) },
      (错误) => { signal.removeEventListener('abort', 中止); reject(错误) },
    )
  })
}

export class McpHttpClient implements McpRpcClient {
  private readonly cfg: McpHttpConfig
  private readonly doFetch: typeof fetch
  private readonly timeoutMs: number
  private opened = false
  private opening: Promise<void> | undefined
  private sessionId: string | undefined
  private closed = false
  /** 在途 exchange / notify 的 AbortController：close() 一次性 abort，不等各自 timeout。 */
  private readonly inflight = new Set<AbortController>()
  private nextId = 1
  /**
   * 运行时附加 header（`setRuntimeHeaders` 整体替换）。
   *
   * **在途请求用发起时的快照**：`setRuntimeHeaders` 赋的是**新对象**，而每次请求在发 fetch 前把
   * 这份引用展开进 headers ⇒ 在飞请求不会被后续 set 改到。
   */
  private runtimeHeaders: Record<string, string> = {}

  constructor(cfg: McpHttpConfig) {
    this.cfg = cfg
    this.doFetch = cfg.fetch ?? fetch
    this.timeoutMs = cfg.timeoutMs ?? 15_000
  }

  private get log(): (s: string) => void {
    return this.cfg.log ?? (() => undefined)
  }

  /** 连接并握手（幂等 + opening dedupe 防并发双 initialize）。失败 fail loud。无状态模式 = 不握手。 */
  async open(): Promise<void> {
    if (this.cfg.stateless === true) {
      if (this.closed) throw new Error('MCP 已关闭')
      return // 无状态：每次 listTools/callTool 各自握手（见 statelessExchange）
    }
    if (this.opened) return
    if (this.opening) return this.opening
    this.opening = (async () => {
      if (this.closed) throw new Error('MCP 已关闭')
      const ex = await this.exchange(this.nextId++, 'initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'daluo', version: '0.1.0' },
      })
      if (this.closed) throw new Error('MCP 已关闭')
      if (ex.sessionHeader) this.sessionId = ex.sessionHeader
      const pv = (ex.result as { protocolVersion?: string } | null)?.protocolVersion
      if (pv && pv !== PROTOCOL_VERSION) this.log(`[warn] server protocolVersion=${pv}（client 用 ${PROTOCOL_VERSION}，接受不硬拒）`)
      this.opened = true
      this.opening = undefined
      // MCP streamable-http 生命周期：initialize 成功后发 notifications/initialized 进入正常阶段
      // （stdio 同款）。best-effort——严格状态机 server 会依赖它，容忍失败的 server 也不受影响。
      void this.notifyVoid('notifications/initialized', {}).catch(() => undefined)
    })().catch((err) => {
      this.opening = undefined
      throw err
    })
    return this.opening
  }

  /** 列工具声明。须先 open（自动 open；无状态模式每次新会话）。 */
  async listTools(): Promise<McpToolDecl[]> {
    const ex = this.cfg.stateless === true
      ? await this.statelessExchange('tools/list', {})
      : await this.statefulExchange('tools/list', {})
    const tools = (ex.result as { tools?: McpToolDecl[] } | null)?.tools ?? []
    return tools
  }

  /** 调工具。返回文本内容 + 是否错误 + 落盘的图像引用（spec/mcp-client.md 演进节）。 */
  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolText> {
    const ex = this.cfg.stateless === true
      ? await this.statelessExchange('tools/call', { name, arguments: args })
      : await this.statefulExchange('tools/call', { name, arguments: args })
    return mcpTextOfResult(
      // `structuredContent` 要带上：server 的「我在等」自报走它（spec/repeat-reminder.md 决策 10）
      ex.result as { content?: McpContentBlock[]; isError?: boolean; structuredContent?: unknown } | null,
      name,
      artifactSpec(this.cfg, name),
    )
  }

  /** 关连接：标记 closed 并**立即 abort 所有在途 HTTP exchange/通知**。 */
  close(): void {
    this.closed = true
    this.opened = false
    for (const controller of this.inflight) controller.abort(关闭原因)
    this.inflight.clear()
  }

  /**
   * 整体替换**后续请求**的运行时 header（`undefined` / 空对象 = 回到静态 `cfg.headers`）。
   *
   * 叠加顺序：内置 Content-Type/Accept → `cfg.headers` → 本函数的运行时值 → `Mcp-Session-Id`
   * （协议头最后，运行时 header 不能顶掉会话标识）。
   */
  setRuntimeHeaders(headers?: Record<string, string>): void {
    this.runtimeHeaders = { ...(headers ?? {}) }
  }

  /** 长连路径：确保已握手，再发一次业务请求。 */
  private async statefulExchange(method: string, params: unknown): Promise<Exchange> {
    if (!this.opened) await this.open()
    return this.exchange(this.nextId++, method, params)
  }

  /**
   * 无状态路径：**一次调用 = 一次完整会话**（initialize → notifications/initialized → 业务请求）。
   *
   * 会话 id 只在本次调用内传播（显式传参给 exchange/notifyVoid），**绝不写回 `this.sessionId`**——
   * 「不跨调用复用」因此是结构上的，不靠调用方自觉。
   */
  private async statelessExchange(method: string, params: unknown): Promise<Exchange> {
    if (this.closed) throw new Error('MCP 已关闭')
    const init = await this.exchange(
      this.nextId++,
      'initialize',
      { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'daluo', version: '0.1.0' } },
      { sessionId: null },
    )
    const sid = init.sessionHeader
    const pv = (init.result as { protocolVersion?: string } | null)?.protocolVersion
    if (pv && pv !== PROTOCOL_VERSION) this.log(`[warn] server protocolVersion=${pv}（client 用 ${PROTOCOL_VERSION}，接受不硬拒）`)
    await this.notifyVoid('notifications/initialized', {}, sid)
    return this.exchange(this.nextId++, method, params, { sessionId: sid })
  }

  /** best-effort 通知（无 id POST）：发 notifications/initialized 等；任何结果/错误都忽略（容忍 202/空/非 2xx）。 */
  private async notifyVoid(method: string, params: unknown, sessionIdOverride?: string | null): Promise<void> {
    if (this.closed) return
    const sessionId = sessionIdOverride === null ? undefined : (sessionIdOverride ?? this.sessionId)
    const runtimeHeaders = this.runtimeHeaders // 发起时快照（set 换对象，不影响在途）
    /**
     * **通知也要有超时**（对抗审查 P1）：无状态路径 `await` 这条通知，若 server 收下请求却不回
     * （真实场景：initialize 后挂住、反代不 flush），没有 AbortController 就会把整次 `callTool` 挂死。
     * 通知是 best-effort：超时/失败**只记日志、继续**（stateful 那条 `void` 发后不管，同一个语义）。
     */
    const controller = new AbortController()
    this.inflight.add(controller)
    if (this.closed) controller.abort() // close 与 add 的竞态：加入后必须复核
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.doFetch(this.cfg.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...this.cfg.headers,
          ...runtimeHeaders,
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', method, params }),
        signal: controller.signal,
      })
      // 读掉 body（防连接不释放）；结果一律忽略
      await 可中止(response.text(), controller.signal).catch(() => '')
    } catch (error) {
      // best-effort——通知失败不影响会话（部分 server 不依赖 initialized）
      this.log(`[warn] ${method} 通知失败（忽略）：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(timer)
      this.inflight.delete(controller)
    }
  }

  /**
   * 发一次带 id 的 JSON-RPC 请求（POST + 响应解析），返回 result + session 头。
   * 响应分发：JSON（application/json）单响应 / SSE（text/event-stream）扫 data: 行按 id 匹配。
   * 错误：非 2xx → 'MCP HTTP <status>: <body前200>'; 202/空 body → 清晰错（不静默成功）；
   * 超时（AbortController abort）→ 'MCP HTTP 请求超时'。notifications（无 id）v1 不做。
   */
  private async exchange(
    id: number,
    method: string,
    params: unknown,
    opts: { sessionId?: string | null } = {},
  ): Promise<Exchange> {
    if (this.closed) throw new Error('MCP 已关闭')
    // `sessionId: null` = 本次请求**不带**会话头（无状态 initialize）；缺省 = 用实例会话（长连路径）
    const sessionId = opts.sessionId === null ? undefined : (opts.sessionId ?? this.sessionId)
    const runtimeHeaders = this.runtimeHeaders // 发起时快照（set 换对象，不影响在途）
    const controller = new AbortController()
    this.inflight.add(controller)
    if (this.closed) controller.abort() // close 与 add 的竞态：加入后必须复核
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.doFetch(this.cfg.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...this.cfg.headers,
          ...runtimeHeaders,
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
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
        ctype === 'text/event-stream' ? await this.readSseResult(response, id, controller.signal) : await this.readJsonResult(response, controller.signal)
      return { result, sessionHeader }
    } catch (error) {
      if (controller.signal.aborted) {
        if (controller.signal.reason === 关闭原因) throw new Error('MCP 已关闭')
        throw new Error(`MCP HTTP 请求超时（${this.timeoutMs}ms）：${method}`)
      }
      throw error
    } finally {
      clearTimeout(timer)
      this.inflight.delete(controller)
    }
  }

  private async readJsonResult(response: Response, signal: AbortSignal): Promise<unknown> {
    const text = await 可中止(response.text(), signal)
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
  private async readSseResult(response: Response, wantId: number, signal: AbortSignal): Promise<unknown> {
    if (!response.body) throw new Error('MCP HTTP：SSE 响应无 body')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let resolved: unknown
    let found = false
    try {
      for (;;) {
        const { done, value } = await 可中止(reader.read(), signal)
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
            resolved = msg.result
            found = true
            break
          }
          // 其它 id 的通知/事件 → v1 忽略
        }
        if (found) break
      }
    } finally {
      // 匹配到即取消 reader（server 发完响应可能保持流开放推 server→client 消息）——
      // 不 cancel 会让每次 SSE 调用挂住一条连接累积泄漏（自审 P1）。abort（超时）路径 cancel 亦安全。
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
    if (!found) throw new Error('MCP HTTP：SSE 流结束未匹配到本请求响应')
    return resolved
  }
}
