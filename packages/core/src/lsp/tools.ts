/**
 * LSP 代码理解工具（spec/c3-lsp.md，roadmap C3）：单 `lsp` 工具、operation 判别联合、position 入参，
 * v1 四操作 documentSymbol/goToDefinition/findReferences/hover；调前自动 didOpen（读全量文本喂 server，
 * 复刻 claudecode LSPTool openFile——server 无需磁盘监听）。
 * server 生命周期：按 (路径扩展名匹配的 config) 懒 spawn 一次、会话内复用（handle 缓存）。
 * 无匹配 server → 清晰 error（对齐两参考「No LSP server available for file type」）。自研不引重型 SDK。
 */
import { readFile } from 'node:fs/promises'
import type { Tool } from '../agent/tool.ts'
import { LspStdioClient, type LspServerConfig } from './client.ts'

export type LspOperation = 'documentSymbol' | 'goToDefinition' | 'findReferences' | 'hover'

export interface LspToolParams {
  operation: LspOperation
  /** 绝对路径。 */
  path: string
  /** 1 基行号（position 操作用）。 */
  line?: number
  /** 1 基列号（position 操作用，缺省 1）。 */
  character?: number
}

const uriOf = (p: string): string => `file://${p}`
/** LSP 0 基 → 我们的 1 基输入。 */
const toLspPos = (line?: number, character?: number): { line: number; character: number } => ({
  line: Math.max((line ?? 1) - 1, 0),
  character: Math.max((character ?? 1) - 1, 0),
})

/** 渲染单条 Location（绝对路径:行:列）。 */
function fmtLocation(loc: { uri?: string; range?: { start?: { line?: number; character?: number } } }): string {
  const p = loc.uri ? loc.uri.replace(/^file:\/\//, '') : ''
  const start = loc.range?.start
  return `${p}:${(start?.line ?? 0) + 1}:${(start?.character ?? 0) + 1}`
}

/** hover 内容转文本（string | MarkedString | MarkedString[] 兼容）。 */
function fmtHover(res: unknown): string {
  const h = res as { contents?: unknown } | null
  const c = h?.contents
  const flatten = (x: unknown): string => {
    if (typeof x === 'string') return x
    if (Array.isArray(x)) return x.map(flatten).join('\n')
    if (x && typeof x === 'object') {
      const o = x as { value?: string; language?: string }
      if (typeof o.value === 'string') return o.language ? `${o.language}: ${o.value}` : o.value
    }
    return ''
  }
  return flatten(c).trim() || '(无 hover 内容)'
}

/** 一个 config 一个懒 server 句柄。 */
class LazyLspServer {
  private client: LspStdioClient | undefined
  private opened = new Set<string>()
  constructor(private readonly cfg: LspServerConfig) {}

  async ensure(): Promise<LspStdioClient> {
    if (!this.client) {
      this.client = new LspStdioClient(this.cfg)
      await this.client.open()
    }
    return this.client
  }

  /** didOpen/didChange（带当前全文）——server 状态与磁盘一致，无需监听。 */
  async syncText(path: string): Promise<void> {
    const client = await this.ensure()
    const text = await readFile(path, 'utf8')
    const params = { textDocument: { uri: uriOf(path), languageId: 'plaintext', version: 1, text } }
    if (this.opened.has(path)) client.notify('textDocument/didChange', { textDocument: { uri: uriOf(path), version: 2 }, contentChanges: [{ text }] })
    else {
      client.notify('textDocument/didOpen', params)
      this.opened.add(path)
    }
  }

  matchesExt(path: string): boolean {
    const exts = this.cfg.extensions
    if (!exts || exts.length === 0) return true
    return exts.some((e) => path.endsWith(e))
  }

  async close(): Promise<void> {
    this.client?.close()
    this.client = undefined
  }
}

export interface LspToolHandle {
  tool: Tool
  close: () => void
}

/** 建 `lsp` 工具（多 config：路径扩展名首匹配；无匹配/未给 config → 清晰 error）。 */
export function createLspTool(configs: readonly LspServerConfig[]): LspToolHandle {
  const servers = configs.map((c) => new LazyLspServer(c))
  const close = (): void => {
    for (const s of servers) void s.close()
  }
  if (servers.length === 0) {
    return {
      tool: { name: 'lsp', description: '语言服务器查询（未配置 server）', parameters: { type: 'object', properties: {} }, run: async () => ({ kind: 'error', message: 'lsp: 未配置语言服务器' }) },
      close,
    }
  }
  const pick = (path: string): LazyLspServer | undefined => servers.find((s) => s.matchesExt(path)) ?? servers[0]
  const tool: Tool = {
    name: 'lsp',
    description:
      '代码理解查询（语言服务器）：documentSymbol（文件符号）/ goToDefinition / findReferences / hover。path 绝对路径；position 操作给 line（1 基）。',
    parameters: {
      type: 'object',
      properties: {
        operation: {
          type: 'string',
          enum: ['documentSymbol', 'goToDefinition', 'findReferences', 'hover'],
          description: '要执行的查询',
        },
        path: { type: 'string', description: '目标文件绝对路径' },
        line: { type: 'number', description: '1 基行号（position 操作）', minimum: 1 },
        character: { type: 'number', description: '1 基列号（缺省 1）', minimum: 1 },
      },
      required: ['operation', 'path'],
    },
    async run(input) {
      const operation = input.operation as LspOperation
      const path = typeof input.path === 'string' ? input.path : ''
      if (!path) return { kind: 'error', message: 'lsp: 缺 path 参数' }
      const line = typeof input.line === 'number' ? input.line : 1
      const character = typeof input.character === 'number' ? input.character : 1
      const server = pick(path)
      try {
        await server!.syncText(path) // 读文件 + didOpen/didChange（server 状态同步）
        const td = { textDocument: { uri: uriOf(path) } }
        const pos = { ...td, position: toLspPos(line, character) }
        switch (operation) {
          case 'documentSymbol': {
            const res = await server!.ensure().then((c) => c.request('textDocument/documentSymbol', td))
            const list = Array.isArray(res) ? (res as Record<string, unknown>[]) : []
            const names: string[] = []
            const collect = (node: Record<string, unknown>): void => {
              if (typeof node.name === 'string') {
                const r = (node.range as { start?: { line?: number } } | undefined)?.start?.line
                names.push(r !== undefined ? `${node.name} (line ${r + 1})` : node.name)
              }
              const children = node.children
              if (Array.isArray(children)) for (const c of children) collect(c as Record<string, unknown>)
            }
            for (const item of list) collect(item)
            if (names.length === 0) return { kind: 'success', output: '(文件无符号)' }
            return { kind: 'success', output: names.join('\n') }
          }
          case 'goToDefinition': {
            const res = (await server!.ensure().then((c) => c.request('textDocument/definition', pos))) as
              | { uri?: string; range?: { start?: { line?: number; character?: number } } }
              | { uri?: string; range?: { start?: { line?: number; character?: number } } }[]
              | null
            if (!res) return { kind: 'success', output: '(未找到定义)' }
            const locs = Array.isArray(res) ? res : [res]
            if (locs.length === 0) return { kind: 'success', output: '(未找到定义)' }
            return { kind: 'success', output: locs.map(fmtLocation).join('\n') }
          }
          case 'findReferences': {
            const res = (await server!.ensure().then((c) =>
              c.request('textDocument/references', { ...pos, context: { includeDeclaration: true } }),
            )) as { uri?: string; range?: { start?: { line?: number; character?: number } } }[] | null
            const locs = Array.isArray(res) ? res : []
            if (locs.length === 0) return { kind: 'success', output: '(无引用)' }
            return { kind: 'success', output: locs.map(fmtLocation).join('\n') }
          }
          case 'hover': {
            const res = await server!.ensure().then((c) => c.request('textDocument/hover', pos))
            return { kind: 'success', output: fmtHover(res) }
          }
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        return { kind: 'error', message: msg.includes('LSP') ? msg : `lsp ${operation}: ${msg}` }
      }
    },
  }
  return { tool, close }
}
