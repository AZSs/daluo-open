/**
 * LSP server 管理器（spec/c3-lsp.md 演进）：把懒 spawn server 句柄抽为共享件，
 * 让 `lsp` 工具与 write/edit 后置 diagnostics probe 复用同一（config → client 进程）映射——防一 session 双 spawn。
 * 抽离时顺带修现有竞态：ensure() 加 opening promise 去重（原并发首开会双 spawn）。
 * didOpen 的 languageId 从固定 'plaintext' 升级为 ext → languageId 映射（真 server 对 plaintext 不给 TS 诊断）。
 * 本文件纯进程内运行态，不落事件日志。
 */
import { readFile } from 'node:fs/promises'
import type { Tool } from '../agent/tool.ts'
import { LspStdioClient, type LspDiagnostics, type LspServerConfig } from './client.ts'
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
  private readonly opened = new Set<string>()
  private readonly versions = new Map<string, number>()

  private readonly cfg: LspServerConfig

  constructor(cfg: LspServerConfig) {
    this.cfg = cfg
  }

  /** 连接（懒 + 并发安全：dedupe opening promise，失败复位可重试）。 */
  ensure(): Promise<LspStdioClient> {
    if (this.client) return Promise.resolve(this.client)
    if (this.opening) return this.opening
    this.opening = (async () => {
      const c = new LspStdioClient(this.cfg)
      try {
        await c.open()
      } catch (err) {
        this.opening = undefined
        throw err
      }
      this.client = c
      this.opening = undefined
      return c
    })()
    return this.opening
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
  ): Promise<LspDiagnostics | null> {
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
    if (!wait) return null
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
  async probeDiagnostics(path: string, timeoutMs: number): Promise<LspDiagnostics | null> {
    try {
      const text = await readFile(path, 'utf8')
      return await this.applyContent(path, text, true, timeoutMs)
    } catch {
      return null
    }
  }

  matchesExt(path: string): boolean {
    const exts = this.cfg.extensions
    if (!exts || exts.length === 0) return true
    return exts.some((e) => path.endsWith(e))
  }

  async close(): Promise<void> {
    this.opening = undefined
    this.client?.close()
    this.client = undefined
  }
}

/**
 * 多 config manager：pick = ext 命中 ?? 兜底第一个（lsp 工具原语义）；
 * pickStrict = 仅 ext 命中（probe 用——绝不兜底 spawn，防止为不认识的文件硬起 server）。
 */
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

  /** probe：仅 ext 命中才查；无匹配 / 异常 → null。 */
  async probeDiagnostics(path: string, timeoutMs: number): Promise<LspDiagnostics | null> {
    const server = this.pickStrict(path)
    if (!server) return null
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
