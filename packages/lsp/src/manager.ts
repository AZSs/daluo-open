/**
 * LSP server 管理器（spec/c3-lsp.md 演进）：把懒 spawn server 句柄抽为共享件，
 * 让 `lsp` 工具与 write/edit 后置 diagnostics probe 复用同一（config → client 进程）映射——防一 session 双 spawn。
 * 抽离时顺带修现有竞态：ensure() 加 opening promise 去重（原并发首开会双 spawn）。
 * didOpen 的 languageId 从固定 'plaintext' 升级为 ext → languageId 映射（真 server 对 plaintext 不给 TS 诊断）。
 * 本文件纯进程内运行态，不落事件日志。
 */
import { readFile } from 'node:fs/promises'
import type { Tool } from '@daluo/core'
import { LspStdioClient, type 诊断等待结果, type LspServerConfig } from './client.ts'
import { createDiagnosticsProbeFromManager, type DiagnosticsProbeFn, type DiagnosticsProbeOptions } from './diagnostics.ts'
import { createLspToolFromManager } from './tools.ts'

const uriOf = (p: string): string => `file://${p}`

/** 文件扩展名 → LSP languageId（缺省 plaintext）。typescript-language-server 等对 plaintext 不产生诊断。 */
export function languageIdOf(path: string): string {
  if (/\.(tsx?|mts|cts)$/.test(path)) return 'typescript'
  if (/\.(m?jsx?|cjs)$/.test(path)) return 'javascript'
  if (/\.py$/.test(path)) return 'python'
  if (/\.go$/.test(path)) return 'go'
  if (/\.rs$/.test(path)) return 'rust'
  if (/\.(c|h)$/.test(path)) return 'c'
  if (/\.(cpp|cc|cxx|hpp)$/.test(path)) return 'cpp'
  if (/\.json$/.test(path)) return 'json'
  if (/\.(md|markdown)$/.test(path)) return 'markdown'
  return 'plaintext'
}

/** 一个 config 一个懒 server 句柄（会话内复用；进程生命周期归 manager）。 */
export class LspServer {
  private client: LspStdioClient | undefined
  private opening: Promise<LspStdioClient> | undefined
  /** 尚未发布到 this.client 的在飞 client：close 必须能直接关掉它。 */
  private openingClient: LspStdioClient | undefined
  /** 每次 close 自增；ensure 的代次若已过期，late open 必须取消而不是发布。 */
  private generation = 0
  private readonly opened = new Set<string>()
  private readonly versions = new Map<string, number>()

  private readonly cfg: LspServerConfig

  constructor(cfg: LspServerConfig) {
    this.cfg = cfg
  }

  /** 连接（懒 + 并发安全：dedupe opening promise，失败复位可重试）。 */
  ensure(): Promise<LspStdioClient> {
    /**
     * **死了的连接不算连接**（`G2-59`）：`client` 一旦被记住，原先一辈子都返回它 ——
     * 崩过一次之后 `ensure()` 只会把那个死句柄再交出来（写进去抛错 / 或干脆等到超时）。
     * 这里顺手**清同步状态**（`opened`/`versions`）：新进程里一份文档都没开过，
     * 不清的话后续只发 `didChange`，而新 server 对没开过的文档只会回空。
     */
    if (this.client !== undefined && this.client.健康.kind === '死了') {
      this.client = undefined
      this.opened.clear()
      this.versions.clear()
    }
    if (this.client) return Promise.resolve(this.client)
    if (this.opening) return this.opening
    const generation = this.generation
    const opening = (async () => {
      const c = new LspStdioClient(this.cfg)
      this.openingClient = c
      try {
        await c.open()
      } catch (err) {
        if (this.openingClient === c) this.openingClient = undefined
        c.close()
        throw err
      }
      // close() 发生在握手期间：这个 client 的生命周期已被取消。
      // 必须**立刻关掉**它，也不能发布到 this.client（否则 close 后出现活 PID 的僵尸连接）。
      if (generation !== this.generation) {
        if (this.openingClient === c) this.openingClient = undefined
        c.close()
        throw new Error('LSP 初始化已取消（连接已关闭）')
      }
      this.client = c
      if (this.openingClient === c) this.openingClient = undefined
      return c
    })()
    this.opening = opening
    // 成功/失败都只清**自己**这一代：close→reopen 后旧 opening 的收尾不能把新的抹掉。
    void opening.then(
      () => { if (this.opening === opening) this.opening = undefined },
      () => { if (this.opening === opening) this.opening = undefined },
    )
    return opening
  }

  /**
   * 把 path 当前磁盘全文同步给 server（didOpen 首次 / didChange 后续），并可选等待一次 publishDiagnostics。
   * waiter 注册与 notify 之间无 await（同步紧邻）→ 服务端 push 只会在后续事件循环到达，配对成立。
   */
  private async applyContent(
    path: string,
    text: string,
    wait: boolean,
    timeoutMs: number,
  ): Promise<诊断等待结果 | null> {
    const client = await this.ensure()
    const uri = uriOf(path)
    if (this.opened.has(path)) {
      const version = (this.versions.get(path) ?? 1) + 1
      this.versions.set(path, version)
      client.notify('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] })
    } else {
      this.opened.add(path)
      this.versions.set(path, 1)
      client.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: languageIdOf(path), version: 1, text },
      })
    }
    if (!wait) return null // 不等待：null 表示「这次压根没问」（与「问了没拿到」分得开）
    // 版本水位（G2-69）：等的是**刚发出去的那一版**——去抖型 server 可能先推上一版。
    return client.waitForDiagnostics(path, timeoutMs, { version: this.versions.get(path) })
  }

  /** didOpen/didChange（不带全文重读语义的同步喂——lsp 工具调用前用，不等待诊断）。 */
  async syncText(path: string): Promise<void> {
    const text = await readFile(path, 'utf8')
    await this.applyContent(path, text, false, 0)
  }

  /**
   * 尽力而为：把 path 当前全文喂给 server，等一次该文件的 publishDiagnostics（有界超时）。
   * 任何失败（读文件/spawn/超时）→ null，绝不 throw。
   */
  async probeDiagnostics(path: string, timeoutMs: number): Promise<诊断探针结果> {
    try {
      const text = await readFile(path, 'utf8')
      const r = await this.applyContent(path, text, true, timeoutMs)
      // wait=true ⇒ 不会是 null；`null` 只出现在「不等待」那条路
      return r ?? { kind: '失败', 原因: '内部状态异常（等待被跳过）' }
    } catch (error) {
      // **失败要带原因**（`G2-58`）：spawn 失败 / 读文件失败 / server 半路死了 —— 三种都不是「无问题」
      return { kind: '失败', 原因: error instanceof Error ? error.message : String(error) }
    }
  }

  matchesExt(path: string): boolean {
    const exts = this.cfg.extensions
    if (!exts || exts.length === 0) return true
    return exts.some((e) => path.endsWith(e))
  }

  /**
   * **健康三态**（`G2-59`）：未起 / 就绪 / 死了（带原因）。`未起` 是懒起的常态，不是故障 ——
   * 上层（doctor 之外的会话内判断）据此决定「要不要重启」。
   */
  健康(): { kind: '未起' } | { kind: '就绪'; pid?: number } | { kind: '死了'; 原因: string } {
    return this.client?.健康 ?? { kind: '未起' }
  }

  /**
   * **会话内重启**（`G2-59`）：关掉旧的、下次用时重新起一个。
   *
   * 关键不是「再 spawn 一次」而是**清干净同步状态**：`opened`/`versions` 属于**旧的**那个 server
   * （新进程里一份文档都没开过）—— 不清的话重启后不会再发 `didOpen`，而新 server 对一份没开过的
   * 文档的查询只会回空，于是表现成「重启之后查什么都是空的」（比重启前更坏）。
   */
  async 重启(): Promise<{ 重启前: string }> {
    const 前 = this.健康()
    await this.close()
    this.opened.clear()
    this.versions.clear()
    await this.ensure()
    return { 重启前: 前.kind === '死了' ? 前.原因 : 前.kind }
  }

  async close(): Promise<void> {
    this.generation += 1
    this.opening = undefined
    // 局部 client 还没发布到 this.client；也要就地关掉，不能等 initialize 超时。
    this.openingClient?.close()
    this.openingClient = undefined
    this.client?.close()
    this.client = undefined
  }
}

/**
 * 多 config manager：pick = ext 命中 ?? 兜底第一个（lsp 工具原语义）；
 * pickStrict = 仅 ext 命中（probe 用——绝不兜底 spawn，防止为不认识的文件硬起 server）。
 */
/**
 * 探针结果（`G2-58`）：**「拿到了（哪怕是空的）」与「没拿到（超时/失败/没开）」必须分得开** ——
 * 此前统一是 `null`，上层只能渲染成空串，于是模型分不清「干净」与「LSP 根本没答」。
 */
export type 诊断探针结果 =
  | { kind: '诊断'; diags: import('./client.ts').LspDiagnostics }
  | { kind: '超时' }
  | { kind: '未连接' }
  | { kind: '失败'; 原因: string }
  /** 这个扩展名没有对应的 server（= 没开 LSP 这条路），**不是失败** —— 上层据此保持安静。 */
  | { kind: '未配置' }

export class LspServerManager {
  private readonly servers: LspServer[]

  constructor(configs: readonly LspServerConfig[]) {
    this.servers = configs.map((c) => new LspServer(c))
  }

  get hasConfigs(): boolean {
    return this.servers.length > 0
  }

  pick(path: string): LspServer | undefined {
    return this.servers.find((s) => s.matchesExt(path)) ?? this.servers[0]
  }

  pickStrict(path: string): LspServer | undefined {
    return this.servers.find((s) => s.matchesExt(path))
  }

  /** probe：仅 ext 命中才查。**三种情况分得开**（`G2-58`）：诊断 / 超时 / 失败；没有匹配的 server ⇒ `未配置`。 */
  async probeDiagnostics(path: string, timeoutMs: number): Promise<诊断探针结果> {
    const server = this.pickStrict(path)
    if (!server) return { kind: '未配置' }
    return server.probeDiagnostics(path, timeoutMs)
  }

  async close(): Promise<void> {
    await Promise.all(this.servers.map((s) => s.close()))
  }
}

/** LSP 装配产物：`lsp` 工具 + 后置诊断 probe，**共享同一 manager**（同 config 只 spawn 一个 server 进程）。 */
export interface LspAssembly {
  tool: Tool
  /** write/edit 后置诊断 probe（尽力而为，空串 = 无诊断）。 */
  probe: DiagnosticsProbeFn
  /** 关全部 server（幂等）。 */
  close(): Promise<void>
}

/**
 * 建 LSP 装配（spec/c3-lsp.md 演进）：单 manager → `lsp` 工具 + 后置诊断 probe 两消费者，
 * 消除此前各自 `new LspServerManager` 导致同 config 双 spawn。configs 为空 → undefined（特性关）。
 */
export function createLspAssembly(
  configs: readonly LspServerConfig[],
  opts?: DiagnosticsProbeOptions,
): LspAssembly | undefined {
  if (!configs || configs.length === 0) return undefined
  const manager = new LspServerManager(configs)
  return {
    tool: createLspToolFromManager(manager),
    probe: createDiagnosticsProbeFromManager(manager, opts),
    close: () => manager.close(),
  }
}
