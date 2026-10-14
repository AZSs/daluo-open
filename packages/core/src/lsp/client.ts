/**
 * LSP 客户端 v1（spec/c3-lsp.md，roadmap C3）：语言服务器 protocol 的 stdio JSON-RPC（Content-Length 分帧）。
 * 镜像 mcp/client.ts 的基建思路（spawn + 按 id 配对 + 单写口 + 超时 + close kill），但帧协议不同：
 * MCP 是 newline-delimited JSON，LSP 是 `Content-Length: N` 头 + 定长正文。
 * initialize/initialized 握手；request 配对；通知处理（textDocument/publishDiagnostics → onDiagnostics 回调）。
 * 自研不引重型 SDK；server 生命周期（按需 spawn）在 lsp/tools.ts。
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'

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

/**
 * 等待诊断的结果（`G2-58`）：**「拿到了」与「没拿到」必须分得开** ——
 * 「拿到了且是空数组」= 明确的「无问题」；「超时/未连接」= 这次什么都没拿到（不许渲染成「无问题」）。
 */
export type 诊断等待结果 =
  | { kind: '诊断'; diags: LspDiagnostics }
  | { kind: '超时' }
  | { kind: '未连接' }

/** publishDiagnostics 通知载荷（Uri 去前缀后的文件路径 → 诊断数组，供 diagnostics 闭环）。 */
export interface LspDiagnostics {
  uri: string
  diagnostics: { message: string; severity?: number; range?: unknown }[]
  /**
   * 服务端推来的**文档版本**（LSP `PublishDiagnosticsParams.version`，可选）。有它才谈得上「这条推的是哪一版」；
   * 去抖型 server（clangd 一类）会把**上一条 didChange 的**诊断推过来，落进 `tool/result` 就是可重放的错（G2-69）。
   */
  version?: number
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

/** uri → 本地绝对路径（file:// 去前缀 + 解码 %XX——真 server 可能 encode 空格/非 ASCII 路径）。 */
export function lspUriToPath(uri: string): string {
  return safeDecode(uri.replace(/^file:\/\//, ''))
}

/** 安全 decodeURIComponent（非法 % 序列 → 原样，防炸）。 */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** 单 uri 的 waiter（waitForDiagnostics 注册；publishDiagnostics 到达时 FIFO 解一个）。 */
interface DiagWaiter {
  resolve: (d: 诊断等待结果) => void
  timer: NodeJS.Timeout
  /** 期望的文档版本（不传 = 不按版本过滤，向后兼容不发 version 的 server）。 */
  version?: number
}

export class LspStdioClient {
  private child: ChildProcessWithoutNullStreams | undefined
  private opened = false
  private nextId = 1
  private readonly pending = new Map<number | string, Pending>()
  private buf = ''
  private readonly cfg: LspServerConfig
  private readonly diagCb: (d: LspDiagnostics) => void
  /** 等待中的 publishDiagnostics（key = 解码后本地路径；值 = FIFO 队列）。 */
  private readonly diagWaiters = new Map<string, DiagWaiter[]>()

  constructor(cfg: LspServerConfig, opts?: { onDiagnostics?: (d: LspDiagnostics) => void }) {
    this.cfg = cfg
    this.diagCb = opts?.onDiagnostics ?? (() => undefined)
  }

  private get log(): (s: string) => void {
    return this.cfg.log ?? (() => undefined)
  }

  /**
   * 工作区根（`file://` 列表）。`cfg.cwd` 既是 spawn 的工作目录，也是**服务端唯一能得到的**项目根线索。
   *
   * 为什么必须发出去（`G2-68`）：`initialize` 只发 `rootUri: null` 时，服务端**没有工作区概念**
   * （推不出 tsconfig / 项目根 / 相对路径口径），而本仓「改完自动看诊断」正建立在这条链上。
   */
  private get workspaceFolders(): { uri: string; name: string }[] {
    const dir = this.cfg.cwd
    if (!dir) return []
    return [{ uri: pathToFileURL(dir).href, name: basename(dir) || dir }]
  }

  /**
   * 应答 server→client 的**请求**（带 id 且带 method）。
   *
   * JSON-RPC 要求：**不知道的方法也必须回错误**，沉默会让服务端一直等（真 server 上就是挂住）。
   * 能力声明只声明我们会应答的那几项 —— 每多声明一项，就是给服务端多开一个「等回复」的口子。
   */
  private answerServerRequest(id: number | string, method: string): void {
    try {
      if (method === 'workspace/workspaceFolders') {
        const folders = this.workspaceFolders
        this.write({ jsonrpc: '2.0', id, result: folders.length > 0 ? folders : null })
        return
      }
      this.write({ jsonrpc: '2.0', id, error: { code: -32601, message: `未实现的方法：${method}` } })
    } catch {
      // 连接已断：应答与「不答」此时等价，不抛（本类其余路径同样不因写失败而炸调用方）。
    }
  }

  /**
   * 等待一次对该 path 的 publishDiagnostics；超时/连接关闭 ⇒ **带标记的「没拿到」**（永不 reject）。
   *
   * **为什么不是 `null`**（`G2-58`）：`null` 把两件完全不同的事混成一件 ——
   * 「等到了、而且**没有诊断**（= 明确的『无问题』）」与「**超时/连接断了**（= 这次什么都没拿到）」。
   * 上层只能把它渲染成同一个空串，于是模型分不清「干净」与「LSP 根本没答」。
   */
  waitForDiagnostics(path: string, timeoutMs: number, opts?: { version?: number }): Promise<诊断等待结果> {
    if (!this.opened || !this.child || this.child.killed) return Promise.resolve({ kind: '未连接' })
    const key = safeDecode(path)
    return new Promise<诊断等待结果>((resolve) => {
      const entry: DiagWaiter = {
        resolve,
        timer: setTimeout(() => {
          this.removeDiagWaiter(key, entry)
          resolve({ kind: '超时' })
        }, timeoutMs),
        ...(opts?.version === undefined ? {} : { version: opts.version }),
      }
      const q = this.diagWaiters.get(key)
      if (q) q.push(entry)
      else this.diagWaiters.set(key, [entry])
    })
  }

  private removeDiagWaiter(key: string, entry: DiagWaiter): void {
    const q = this.diagWaiters.get(key)
    if (!q) return
    const i = q.indexOf(entry)
    if (i >= 0) q.splice(i, 1)
    if (q.length === 0) this.diagWaiters.delete(key)
  }

  /** 清空所有 waiter 并 resolve「未连接」（close/failAll 用——防悬挂）。 */
  private resolveAllDiagWaiters(): void {
    for (const [, q] of this.diagWaiters) {
      for (const w of q) {
        clearTimeout(w.timer)
        w.resolve({ kind: '未连接' })
      }
    }
    this.diagWaiters.clear()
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
      const folders = this.workspaceFolders
      await this.request('initialize', {
        processId: process.pid,
        rootUri: folders[0]?.uri ?? null,
        ...(folders.length > 0 ? { workspaceFolders: folders } : {}),
        capabilities: {
          // 只声明**我们会应答/会消费**的项（A.68 上游教训：能力协商优于能力假设）
          workspace: { workspaceFolders: true },
          textDocument: { publishDiagnostics: { relatedInformation: true } },
        },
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
    this.resolveAllDiagWaiters()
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
      // server→client **请求**（带 id **且**带 method）——必须应答，不能当成「未知响应」丢掉。
      if (msg.method !== undefined) {
        this.answerServerRequest(msg.id, msg.method)
        return
      }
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
      const params = msg.params as { uri: string; version?: unknown; diagnostics?: { message: string; severity?: number; range?: unknown }[] }
      const pushVersion = typeof params.version === 'number' ? params.version : undefined
      this.diagCb({
        uri: params.uri,
        diagnostics: params.diagnostics ?? [],
        ...(pushVersion === undefined ? {} : { version: pushVersion }),
      })
      // 解 FIFO 首个等待该 path 的 waiter（true server 可能 encode uri → 解码匹配）
      const key = lspUriToPath(params.uri)
      const q = this.diagWaiters.get(key)
      // **版本水位**（G2-69）：带了版本的推送只解「等这一版」的 waiter；版本对不上的**丢弃**，
      // 让 waiter 继续等 —— 否则去抖型 server 的「上一条 didChange 的」诊断会被记到本次头上。
      // 推送**没带版本**（老/简易 server）⇒ 不按版本过滤（不能因为对方不发就永远等下去）。
      const idx = q?.findIndex((x) => pushVersion === undefined || x.version === undefined || x.version === pushVersion) ?? -1
      const w = idx >= 0 ? q!.splice(idx, 1)[0] : undefined
      if (w) {
        if (q && q.length === 0) this.diagWaiters.delete(key)
        clearTimeout(w.timer)
        w.resolve({
          kind: '诊断',
          diags: {
            uri: params.uri,
            diagnostics: params.diagnostics ?? [],
            ...(pushVersion === undefined ? {} : { version: pushVersion }),
          },
        })
      }
    }
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
    // 子进程 error/exit → 清未决 diag waiter（spec：close/failAll 都防悬挂）
    this.resolveAllDiagWaiters()
  }
}
