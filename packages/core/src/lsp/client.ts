/**
 * LSP 客户端 v1（spec/c3-lsp.md，roadmap C3）：语言服务器 protocol 的 stdio JSON-RPC（Content-Length 分帧）。
 * 镜像 mcp/client.ts 的基建思路（spawn + 按 id 配对 + 单写口 + 超时 + close kill），但帧协议不同：
 * MCP 是 newline-delimited JSON，LSP 是 `Content-Length: N` 头 + 定长正文。
 * initialize/initialized 握手；request 配对；通知处理（textDocument/publishDiagnostics → onDiagnostics 回调）。
 * 自研不引重型 SDK；server 生命周期（按需 spawn）在 lsp/tools.ts。
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

export interface LspServerConfig {
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  /** 匹配的文件扩展名（含点，如 ['.ts','.tsx']）；缺省任意。 */
  extensions?: string[]
  /** 单请求超时 ms（缺省 15s）。 */
  timeoutMs?: number
  log?: (s: string) => void
}

/** publishDiagnostics 通知载荷（Uri 去前缀后的文件路径 → 诊断数组，供 diagnostics 闭环）。 */
export interface LspDiagnostics {
  uri: string
  diagnostics: { message: string; severity?: number; range?: unknown }[]
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

interface JsonRpcMsg {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

/** uri → 本地绝对路径（file:// 去前缀）。 */
export function lspUriToPath(uri: string): string {
  return uri.replace(/^file:\/\//, '')
}

export class LspStdioClient {
  private child: ChildProcessWithoutNullStreams | undefined
  private opened = false
  private nextId = 1
  private readonly pending = new Map<number | string, Pending>()
  private buf = ''
  private readonly cfg: LspServerConfig
  private readonly diagCb: (d: LspDiagnostics) => void

  constructor(cfg: LspServerConfig, opts?: { onDiagnostics?: (d: LspDiagnostics) => void }) {
    this.cfg = cfg
    this.diagCb = opts?.onDiagnostics ?? (() => undefined)
  }

  private get log(): (s: string) => void {
    return this.cfg.log ?? (() => undefined)
  }

  /** 连接 + 握手（幂等）。 */
  async open(): Promise<void> {
    if (this.opened) return
    const child = spawn(this.cfg.command, this.cfg.args ?? [], {
      cwd: this.cfg.cwd,
      env: { ...process.env, ...this.cfg.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    child.stdout.on('data', (d: Buffer) => this.onData(d))
    child.stderr.on('data', (d: Buffer) => this.log(`[stderr] ${String(d).trimEnd()}`))
    child.on('error', (err) => this.failAll(new Error(`LSP spawn 失败：${err.message}`)))
    child.on('exit', (code) => {
      this.opened = false
      this.failAll(new Error(`LSP 子进程退出 code=${code ?? 'null'}`))
    })
    this.opened = true
    try {
      await this.request('initialize', {
        processId: process.pid,
        rootUri: null,
        capabilities: {},
      })
      this.notify('initialized', {})
    } catch (err) {
      this.close()
      throw err
    }
  }

  /** 发请求，按 id 等响应。 */
  request(method: string, params: unknown): Promise<unknown> {
    if (!this.child || this.child.killed) return Promise.reject(new Error('LSP 未连接'))
    const id = this.nextId++
    const timeoutMs = this.cfg.timeoutMs ?? 15_000
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`LSP 请求超时（${timeoutMs}ms）：${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** 通知（无 id）。 */
  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params })
  }

  close(): void {
    const child = this.child
    this.child = undefined
    this.opened = false
    if (child && !child.killed) child.kill()
    this.failAll(new Error('LSP 连接已关闭'))
  }

  get connected(): boolean {
    return this.opened
  }

  private write(obj: JsonRpcMsg): void {
    if (!this.child || this.child.stdin.destroyed) throw new Error('LSP 未连接/已关闭')
    const body = JSON.stringify(obj)
    this.child.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`)
  }

  private onData(chunk: Buffer): void {
    this.buf += chunk.toString('utf8')
    for (;;) {
      const headEnd = this.buf.search(/\r?\n\r?\n/)
      if (headEnd < 0) return
      const head = this.buf.slice(0, headEnd)
      const lenMatch = /content-length\s*:\s*(\d+)/i.exec(head)
      if (!lenMatch) {
        this.buf = this.buf.slice(headEnd + 4)
        this.log('[坏帧] 缺 Content-Length')
        continue
      }
      const len = Number(lenMatch[1])
      const start = headEnd + (this.buf[headEnd] === '\r' ? 4 : 2)
      if (this.buf.length < start + len) return // 等完整正文
      const body = this.buf.slice(start, start + len)
      this.buf = this.buf.slice(start + len)
      this.handleBody(body)
    }
  }

  private handleBody(body: string): void {
    let msg: JsonRpcMsg
    try {
      msg = JSON.parse(body) as JsonRpcMsg
    } catch {
      this.log('[坏消息] 非 JSON')
      return
    }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) p.reject(new Error(`LSP ${msg.error.code}: ${msg.error.message}`))
      else p.resolve(msg.result)
      return
    }
    // 通知
    if (msg.method === 'textDocument/publishDiagnostics') {
      const params = msg.params as { uri: string; diagnostics?: { message: string; severity?: number; range?: unknown }[] }
      this.diagCb({ uri: params.uri, diagnostics: params.diagnostics ?? [] })
    }
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }
}
