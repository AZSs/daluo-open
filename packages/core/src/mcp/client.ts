/**
 * MCP 客户端 v1（spec/mcp-client.md，roadmap C2）：local stdio——JSON-RPC 2.0 over stdio（newline-delimited JSON）。
 * 自研最小实现，不引重型 SDK：spawn 子进程 → initialize 握手 → tools/list → 每工具注册成 daluo Tool（run → tools/call）。
 * 进程常驻（open 一次复用）；按 id 配对 pending、单写口、请求超时；会话结束 close() kill。
 * 协议错/子进程退出/超时 → 结构化 error（工具 {kind:'error'} 回 LLM）。
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { scrubbedParentEnv } from '../agent/env-scrub.ts'
import { describeBlocks, type McpBlockArtifacts, type McpContentBlock, type SavedBlockImage } from './blocks.ts'
export type { McpBlockArtifacts, McpContentBlock } from './blocks.ts'

/** MCP stdio server 启动配置。 */
export interface McpServerConfig {
  /** 缺省 stdio（向后兼容：老配置无 transport 字段即 stdio）。 */
  transport?: 'stdio'
  /** 装配用 server 名（显式才作工具名前缀 mcp__<serverName>__<tool>；缺省 = raw 名）。 */
  serverName?: string
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  /** 单请求超时 ms（缺省 15s）。 */
  timeoutMs?: number
  /** stderr/协议调试日志（缺省静默）。 */
  log?: (line: string) => void
  /**
   * 非文本内容块（截图）的落盘目录（缺省不落盘，只注明）。
   * 由装配方给（`<cwd>/.daluo/tool-results/mcp-images`）——它是**产物**目录，不是配置。
   */
  artifactDir?: string
  /** 单次调用落盘图片数上限（缺省见 blocks.ts）。 */
  imageMaxCount?: number
  /** 单次调用落盘图片合计字节上限（缺省见 blocks.ts）。 */
  imageMaxBytes?: number
  /** 副作用档（缺省 `world`，见 McpToolEffects）。 */
  effects?: McpToolEffects
}

/**
 * 这个 MCP server 的**副作用档**（spec/mcp-client.md 演进节「per-server 信任档」）。
 *
 * MCP 工具对我们是**不透明能力**（参数面/行为都归 server），所以「它会不会动世界」只能由
 * **装配方声明**——这就是那个声明。三种：
 * - `none`：纯查询（只读）⇒ 按 `readOnly: true` 走（受限档不被打扰）；
 * - `local`：只在本机改东西（本地索引/笔记类）⇒ 与内建写类工具同待遇（不受 `external` 门）；
 * - `world`：跨出这台机器，或**驱动本机桌面**（computer use 就属于这类）⇒ 按 `external` 走：
 *   受限档（read-only/workspace）**ask**，plan 模式 **deny**。
 *
 * **缺省是 `world`（fail-closed）**：没声明能力的 server 按「可能动世界」处理——
 * 反过来（缺省不问）会让「配了一个桌面控制 server」在受限档里**悄悄全权可用**，
 * 而那正是这条门要防的。危险档（本仓缺省档）行为不变。
 */
export type McpToolEffects = 'none' | 'local' | 'world'

export interface McpToolDecl {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  /**
   * MCP 的 **per-tool annotations**（协议可选字段，`readOnlyHint` 之类）。
   *
   * **它是 server 的自报，不是装配方声明**：第三方 server 说「我这是只读工具」并不能作为放宽权限的依据
   * （受限档会因此不再 ask）。所以只有装配方显式 `trustAnnotations: true` 时，`readOnlyHint === true`
   * 才被采信（见 `tools.ts` 的 `mcpTool`）；其余字段原样保留给调用方自行读取。
   */
  annotations?: { readOnlyHint?: boolean } & Record<string, unknown>
}

/**
 * transport 无关的 MCP RPC client（spec/mcp-client.md 演进：stdio 与 http 共用 seam）。
 * connectMcpServer/mcpTool 只依赖本接口——stdio（McpStdioClient）与 streamable-http（McpHttpClient）各自实现。
 */
export interface McpRpcClient {
  open(): Promise<void>
  listTools(): Promise<McpToolDecl[]>
  callTool(name: string, args: Record<string, unknown>): Promise<McpToolText>
  close(): void
  /**
   * 整体替换**后续请求**的运行时 header（可选能力：stdio 没有 header 面，故意不实现——
   * 不为它造一个空方法）。在途请求用发起时的快照，见 `McpHttpClient`。
   */
  setRuntimeHeaders?(headers?: Record<string, string>): void
}

/**
 * 这次调用的落盘设置（两张 transport 共用；base 带时间戳 ⇒ 同一个 server 的多次截图不互相覆盖）。
 * 不配 `artifactDir` 就只注明不落盘（题面入口没给可写目录时也不许静默）。
 */
export function artifactSpec(cfg: { artifactDir?: string; imageMaxCount?: number; imageMaxBytes?: number; serverName?: string }, toolName: string): McpBlockArtifacts {
  return {
    dir: cfg.artifactDir,
    base: `${cfg.serverName ?? 'mcp'}-${toolName}-${Date.now()}`,
    maxCount: cfg.imageMaxCount,
    maxBytes: cfg.imageMaxBytes,
  }
}

/**
 * MCP 工具调用结果的**文本化形态**：给模型读的文本 + 落盘的图引用（`images`）。
 * 引用与文本**并列**：引用只记「图在哪」，附不附给模型由请求侧定（spec/mcp-client.md 演进节）。
 */
export interface McpToolText {
  content: string
  isError: boolean
  images: SavedBlockImage[]
  /**
   * server 用 `structuredContent.unchanged === true` 自报「世界没变，我在等」
   * （`spec/repeat-reminder.md` 决策 10）。
   *
   * 为什么走结构化字段而不是让 server 在文本里写某个词：文本是**给模型读的散文**，靠它判事实
   * 等于让 server 的措辞决定宿主行为（换个说法就失效）。这与本仓「别猜文案」同一条纪律。
   */
  unchanged?: true
}

/** MCP 工具结果文本化（text 块拼接 + **非文本块点名**，见 blocks.ts；isError 透传）——stdio/http 共用纯函数。 */
export function mcpTextOfResult(
  res: { content?: McpContentBlock[]; isError?: boolean; structuredContent?: unknown } | null,
  toolName: string,
  artifacts?: McpBlockArtifacts,
): McpToolText {
  // 等待自报（决策 10）：只在**非错误**结果上认（error 结果不可能「世界没变」）。
  const unchanged = structuredUnchanged(res)
  const 等待 = unchanged === true ? { unchanged: true as const } : {}
  const blocks = res?.content ?? []
  const text = blocks
    .filter((c) => c.type === 'text' && c.text !== undefined)
    .map((c) => c.text)
    .join('\n')
  // 非文本块：说清类型/体积/落没落盘（**别静默丢**——只有图的 server 会因此变成「无输出」）
  const { lines, images } = describeBlocks(blocks, artifacts)
  const parts = [text, ...lines].filter((s) => s !== '')
  const isError = res?.isError === true
  if (isError && parts.length === 0) return { content: `MCP 工具 ${toolName} 返回 error（无文本）`, isError: true, images }
  return { content: parts.join('\n') || '(无输出)', isError, images, ...等待 }
}

/**
 * 从 `structuredContent` 里读 `unchanged`（决策 10 的判据）。
 *
 * **严格等于 `true`**：`"true"` / `1` / `{}` 一律不算 —— server 的 schema 写错时宁可当成没自报
 * （不豁免 ⇒ 退回普通重复判定），也不能因为一个宽松比较就把真实打转放走。
 */
function structuredUnchanged(res: { structuredContent?: unknown } | null): boolean | undefined {
  const sc = res?.structuredContent
  if (sc === null || typeof sc !== 'object') return undefined
  const v = (sc as Record<string, unknown>).unchanged
  return v === true ? true : undefined
}

interface JsonRpcMessage {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

export class McpStdioClient implements McpRpcClient {
  private child: ChildProcessWithoutNullStreams | undefined
  private opened = false
  private nextId = 1
  private readonly pending = new Map<number | string, Pending>()
  private buf = ''
  private readonly cfg: McpServerConfig

  constructor(cfg: McpServerConfig) {
    this.cfg = cfg
  }

  private get log(): (s: string) => void {
    return this.cfg.log ?? (() => undefined)
  }

  /** 连接并握手（幂等）。失败 fail loud。 */
  async open(): Promise<void> {
    if (this.opened) return
    const child = spawn(this.cfg.command, this.cfg.args ?? [], {
      cwd: this.cfg.cwd,
      /**
       * **子进程环境脱敏**（`G6-62`）：此前是 `{ ...process.env, ...cfg.env }` —— 把**完整父环境**
       * （含 `DALUO_LLM_API_KEY` / `*_TOKEN` / `*_SECRET`）交给**每一个 MCP server**（第三方代码）。
       * 现在复用 bash/后台命令那同一份 `scrubbedParentEnv()`：敏感变量摘掉，**server 条目自己声明的
       * `cfg.env` 照旧生效**（那是用户点名给这个 server 的，且覆盖脱敏结果）。
       */
      env: { ...scrubbedParentEnv(), ...this.cfg.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d: string) => this.onData(d))
    child.stderr.on('data', (d: string) => this.log(`[stderr] ${String(d).trimEnd()}`))
    child.on('error', (err) => this.failAll(new Error(`MCP spawn 失败：${err.message}`)))
    child.on('exit', (code) => {
      this.opened = false
      this.failAll(new Error(`MCP 子进程退出 code=${code ?? 'null'}`))
    })
    this.opened = true
    try {
      await this.request(
        'initialize',
        { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'daluo', version: '0.1.0' } },
      )
      this.notify('notifications/initialized', {})
    } catch (err) {
      this.close()
      throw err
    }
  }

  /** 列工具声明。须先 open（自动 open）。 */
  async listTools(): Promise<McpToolDecl[]> {
    if (!this.opened) await this.open()
    const res = await this.request('tools/list', {})
    const tools = (res as { tools?: McpToolDecl[] } | null)?.tools ?? []
    return tools
  }

  /** 调工具。返回文本内容 + 是否错误。 */
  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolText> {
    if (!this.opened) await this.open()
    const res = (await this.request('tools/call', { name, arguments: args })) as {
      content?: McpContentBlock[]
      isError?: boolean
      structuredContent?: unknown
    } | null
    return mcpTextOfResult(res, name, artifactSpec(this.cfg, name))
  }

  /** 关连接（kill 子进程）。 */
  close(): void {
    const child = this.child
    this.child = undefined
    this.opened = false
    if (child && !child.killed) child.kill()
    this.failAll(new Error('MCP 连接已关闭'))
  }

  /** 发 JSON-RPC 请求，等对应 id 响应（超时抛错）。 */
  private request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    if (!this.child || this.child.killed) return Promise.reject(new Error('MCP 未连接'))
    const id = this.nextId++
    const timeout = timeoutMs ?? this.cfg.timeoutMs ?? 15_000
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP 请求超时（${timeout}ms）：${method}`))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** 通知（无 id，不需要响应）。 */
  private notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params })
  }

  private write(obj: JsonRpcMessage): void {
    if (!this.child || this.child.stdin.destroyed) throw new Error('MCP 未连接/已关闭')
    this.child.stdin.write(`${JSON.stringify(obj)}\n`)
  }

  private onData(chunk: string): void {
    this.buf += chunk
    let idx: number
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim()
      this.buf = this.buf.slice(idx + 1)
      if (!line) continue
      // **单行异常只丢这一行**（issue #36）：`handleLine` 里任何解析/配对异常都不能从 socket data
      // 事件冒到进程顶层——那会让整条 `daluo run` / `daluo tools` 崩掉，而不是回一个结构化错误。
      try {
        this.handleLine(line)
      } catch (error) {
        this.log(`[坏行] 处理失败（已忽略）：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  private handleLine(line: string): void {
    let msg: JsonRpcMessage
    try {
      msg = JSON.parse(line) as JsonRpcMessage
    } catch {
      this.log(`[坏行] ${line}`)
      return
    }
    // **合法 JSON 但不是对象**（`null` / `123` / `"str"`）：server 是别人写的代码，协议层不能假设
    // 它永远发对象。此前 `msg.id` 在 `null` 上解引用 ⇒ 未捕获 TypeError，整条命令崩（issue #36）。
    if (typeof msg !== 'object' || msg === null) {
      this.log(`[坏行] 不是 JSON 对象：${line}`)
      return
    }
    // 无 id = 通知/事件 → 忽略（v1 不做 server→client 请求）
    if (msg.id === undefined) return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    clearTimeout(p.timer)
    if (msg.error) p.reject(new Error(`MCP ${msg.error.code}: ${msg.error.message}`))
    else p.resolve(msg.result)
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(err)
    }
    this.pending.clear()
  }
}
