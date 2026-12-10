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

/**
 * 找 JSON-RPC 的**头/体分隔**（`\r\n\r\n` 或 `\n\n`），返回它的起点与长度。
 * 按字节找：`\r\n\r\n` 里不含 `\n\n`，两者不可能互相误判。
 */
function 头尾分隔(buf: Buffer): { index: number; 长: number } | undefined {
  const 双 = buf.indexOf('\r\n\r\n')
  const 单 = buf.indexOf('\n\n')
  if (双 < 0 && 单 < 0) return undefined
  if (双 < 0) return { index: 单, 长: 2 }
  if (单 < 0) return { index: 双, 长: 4 }
  return 双 < 单 ? { index: 双, 长: 4 } : { index: 单, 长: 2 }
}

/**
 * 单帧正文上限（2026-10-31，上游 Tianshu `1b6d4760`）：`Content-Length` 是**服务端声明**的数字，
 * 客户端此前照单全等——声明 `999999999` 就无限攒 Buffer（坏服务端/被污染的协议流能把内存吃光）。
 * 16MiB 对齐上游；超过即判**协议违规**（不是「等一等」）。
 */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024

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
  /** 在飞握手：并发 open() 必须等同一份，不能第二个先返回“成功”。 */
  private opening: Promise<void> | undefined
  private opened = false
  private nextId = 1
  private readonly pending = new Map<number | string, Pending>()
  /** 收流缓冲：**字节**（`Content-Length` 的口径就是字节 —— 见 `onData` 的注释）。 */
  private buf: Buffer = Buffer.alloc(0)
  private readonly cfg: LspServerConfig
  private readonly diagCb: (d: LspDiagnostics) => void
  /** 等待中的 publishDiagnostics（key = 解码后本地路径；值 = FIFO 队列）。 */
  private readonly diagWaiters = new Map<string, DiagWaiter[]>()
  /**
   * 上一次「子进程没了」的记录（`G2-59` 的健康检查用）：`undefined` = 从没死过 / 从没起过。
   * 记它是因为**「没起过」与「起过又死了」是两件事**：前者是懒起的常态，后者才需要重启。
   */
  private 退出原因: string | undefined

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

  /** 连接 + 握手（幂等；并发调用共享同一在飞握手）。 */
  async open(): Promise<void> {
    // **顺序要紧**：doOpen 在第一个 await 之前就置 opened=true；若先看 opened，
    // 第二个并发 open 会在握手完成前直接 resolve（假“就绪”）。
    if (this.opening !== undefined) return this.opening
    if (this.opened) return
    let tracked: Promise<void>
    tracked = this.doOpen().finally(() => {
      if (this.opening === tracked) this.opening = undefined
    })
    this.opening = tracked
    return tracked
  }

  private async doOpen(): Promise<void> {
    const child = spawn(this.cfg.command, this.cfg.args ?? [], {
      cwd: this.cfg.cwd,
      env: { ...process.env, ...this.cfg.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    // 新连接不继承旧连接的半帧；旧 child 的 data 也一律丢掉。
    this.buf = Buffer.alloc(0)
    child.stdout.on('data', (d: Buffer) => {
      if (this.child === child) this.onData(d)
    })
    child.stderr.on('data', (d: Buffer) => {
      if (this.child === child) this.log(`[stderr] ${String(d).trimEnd()}`)
    })
    child.on('error', (err) => {
      if (this.child !== child) return
      this.failAll(new Error(`LSP spawn 失败：${err.message}`))
    })
    child.on('exit', (code) => {
      // **旧 child 的延迟 exit 不许改写新连接状态**：close() 之后立刻 open() 时，
      // 旧进程可能 300ms 后才真的退（ignore SIGTERM/清理中）。身份不符就当没发生。
      if (this.child !== child) return
      this.opened = false
      // 已记录的协议违规原因不能被 exit 的通用原因覆盖（否则健康只剩“子进程退出”）。
      if (this.退出原因 === undefined) {
        this.退出原因 = code === null || code === undefined ? '子进程退出（信号终止）' : `子进程退出 code=${code}`
      }
      /**
       * 在飞的请求随进程一起失败（`G2-59`）。
       *
       * **如实记一条没做成的事**：一度想「等 stdout 走完再收尸」（一个「答完就退」的 server 里，
       * exit 事件可能排在最后那段 stdout 之前），但**判据钉不住它** —— 真进程里那个次序本来就
       * 不确定，只能写出会飘的判据。宁可留这句实话也不留一段没人验得住的等待逻辑：
       * 「答完就 `process.exit` 的 server 会丢应答」是**它那边**的毛病（管道里的字节还没 flush），
       * 本仓不替它兜。
       */
      this.failAll(new Error(`LSP 子进程退出 code=${code ?? 'null'}`))
    })
    this.退出原因 = undefined // 新连接：旧的那条记录不再代表当下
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
      // 在飞 open 失败时只能关**自己的** child：期间若已 close→open 出新一代，
      // 无条件 close() 会把新连接一起关掉（并发 open/close 的 P2）。
      if (this.child === child) this.close()
      throw err
    }
  }

  /** 发请求，按 id 等响应。 */
  request(method: string, params: unknown): Promise<unknown> {
    // **死了就别发**（`G2-59`）：只看 `killed` 是不够的 —— 子进程自己崩掉时 `killed` 仍是 false，
    // 请求会一直等到超时（15s），上层于是把「进程没了」误读成「这个查询太慢」。
    if (!this.活着) return Promise.reject(new Error('LSP 未连接：子进程不在'))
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
    // 让下一次 open() 能开新连接；旧的 doOpen 若还在飞，凭 child 身份守卫不会误关新一代。
    this.opening = undefined
    this.child = undefined
    this.opened = false
    if (child && !child.killed) child.kill()
    this.退出原因 = undefined // **主动关掉不算「死了」**：重启路径自己走 close，健康检查不能把它读成故障
    this.failAll(new Error('LSP 连接已关闭'))
    this.resolveAllDiagWaiters()
  }

  get connected(): boolean {
    return this.opened
  }

  /**
   * **健康三态**（`G2-59`）：`未起`（懒起的常态，不是故障）/ `就绪`（连着、握手过了）/
   * `死了`（起过、现在没了，带原因）。三态分得开，上层才敢做「死了才重启」这种判断 ——
   * 折成一个布尔的话，`未起` 会被当成 `死了` 反复重启（每次都是白起一次）。
   */
  get 健康(): { kind: '未起' } | { kind: '就绪'; pid?: number } | { kind: '死了'; 原因: string } {
    if (this.opened && this.child !== undefined && !this.child.killed) {
      return this.child.pid === undefined ? { kind: '就绪' } : { kind: '就绪', pid: this.child.pid }
    }
    if (this.退出原因 !== undefined) return { kind: '死了', 原因: this.退出原因 }
    return { kind: '未起' }
  }

  private write(obj: JsonRpcMsg): void {
    const child = this.child
    if (!this.活着 || child === undefined || child.stdin.destroyed) throw new Error('LSP 未连接/已关闭')
    const body = JSON.stringify(obj)
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`)
  }

  /** 这个连接现在**能不能写**：连着、没被杀、也没死过。 */
  private get 活着(): boolean {
    return this.child !== undefined && !this.child.killed && this.健康.kind !== '死了'
  }

  /**
   * 收流分帧（`G2-57` 顺手修的真 bug）：`Content-Length` 是**字节数**，而这里此前把缓冲攒成
   * **字符串**再按那个数字 `slice` —— 只要某条应答的正文里有非 ASCII（中文诊断消息、中文
   * 符号名都算），字节数就大于字符数，切片会**多咬掉**后一帧的开头（或者少等一段），
   * 于是 `JSON.parse` 失败、那条应答被当成「坏消息」**静默丢掉**、调用方一路等到超时。
   * 头几次真跑没暴露：demo server 的应答全是 ASCII；第一次回中文（`codeAction` 的
   * 「demo 快速修复」）当场 15s 超时。
   *
   * 修法：缓冲按**字节**攒（`Buffer`），只在切出正文之后才 `toString('utf8')`，
   * 长度判定与切片都用字节 —— 这也顺带把「一个 UTF-8 字符可能跨 chunk」这件事一并解掉
   * （字符串缓冲在两个 chunk 之间拼接会得到替换字符）。
   */
  /** 协议违规：记原因、清缓冲、断开当前 child（健康变「死了」，在飞请求随 exit 失败）。 */
  private protocolViolation(reason: string): void {
    this.log(`[坏帧] ${reason}——协议违规，断开连接`)
    this.退出原因 = `坏帧：${reason}`
    this.buf = Buffer.alloc(0)
    // 别等在飞请求陪 child 慢慢退：违规当场失败（child 可能无视 SIGTERM）。
    this.failAll(new Error(`LSP 协议违规：${reason}`))
    this.child?.kill()
  }

  private onData(chunk: Buffer): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk])
    for (;;) {
      const 分隔 = 头尾分隔(this.buf)
      if (分隔 === undefined) {
        // **未结束前缀也要有界**（#135）：没有分隔符就永远进不了 Content-Length 检查，
        // 外部 server 持续写垃圾能无限撑大 buf。超过上限即协议违规、断开。
        if (this.buf.length > MAX_FRAME_BYTES) {
          this.protocolViolation(`未见帧分隔符且缓冲超过 ${MAX_FRAME_BYTES} 字节`)
        }
        return
      }
      if (分隔.index > MAX_FRAME_BYTES) {
        this.protocolViolation(`帧头超过 ${MAX_FRAME_BYTES} 字节`)
        return
      }
      const head = this.buf.subarray(0, 分隔.index).toString('utf8')
      const lenMatch = /content-length\s*:\s*(\d+)/i.exec(head)
      if (!lenMatch) {
        this.buf = this.buf.subarray(分隔.index + 分隔.长)
        this.log('[坏帧] 缺 Content-Length')
        continue
      }
      const len = Number(lenMatch[1])
      // 声明长度超上限 ⇒ 坏帧：**断开连接**而不是无限攒 Buffer。为什么断开而不是「跳过这一帧」：
      // 长度本身是脏的，所谓「正文」的边界已经不可信；继续解析只会把后续帧越啃越偏。
      // 走既有坏帧通道（log）+ 让健康变「死了」（上层据此重启），在飞请求随子进程退出一起失败。
      if (!Number.isSafeInteger(len) || len < 0 || len > MAX_FRAME_BYTES) {
        this.protocolViolation(`Content-Length 超上限（${len} > ${MAX_FRAME_BYTES} 字节）`)
        return
      }
      const start = 分隔.index + 分隔.长
      if (this.buf.length < start + len) return // 等完整正文（按**字节**判）
      const body = this.buf.subarray(start, start + len).toString('utf8')
      this.buf = this.buf.subarray(start + len)
      // **单帧异常只丢这一帧**（issue #39）：`handleBody` 在 socket data 事件里跑，异常一旦冒出去
      // 就是未捕获 TypeError + 整个 `daluo run` 崩（语言服务器是**外部代码**，协议层不能假设它守规矩）。
      try {
        this.handleBody(body)
      } catch (error) {
        this.log(`[坏消息] 处理失败（已忽略这一帧）：${error instanceof Error ? error.message : String(error)}`)
      }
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
    // **合法 JSON 但不是对象**（`null` / `123` / `"str"`）：`null` 也是合法 JSON-RPC 载荷的误发形态，
    // 此前 `msg.id` 在 `null` 上解引用 ⇒ TypeError 崩进程（issue #39）。数组仍是对象，按既有逻辑走
    //（`msg.id` 为 undefined ⇒ 当成通知，无副作用）。
    if (typeof msg !== 'object' || msg === null) {
      this.log(`[坏消息] 不是 JSON 对象：${body}`)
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
