/**
 * LSP 代码理解工具（spec/c3-lsp.md，roadmap C3）：单 `lsp` 工具、operation 判别联合、position 入参，
 * v1 四操作 documentSymbol/goToDefinition/findReferences/hover；调前自动 syncText（读全量文本喂 server，
 * 复刻 claudecode LSPTool openFile——server 无需磁盘监听）。
 * server 生命周期经 LspServerManager（lsp/manager.ts，与 write/edit 后置诊断 probe 共享同一 config→client 映射）。
 * 无匹配 server → 清晰 error（对齐两参考「No LSP server available for file type」）。自研不引重型 SDK。
 */
import type { Tool, ToolOutcome } from '../agent/tool.ts'
import { LSP } from '../agent/tools/names.ts'
import type { LspServerManager } from './manager.ts'
import type { LspServer } from './manager.ts'
import { formatDiagnosticsBlock } from './diagnostics.ts'

/**
 * 「这一条失败是不是**进程没了**造成的」（`G2-59`）。**保守**：只认这几种具名形态
 * ——`LSP 请求超时` / `未找到定义` 那种**不是**（重启救不了超时，只会白起一次；
 * 而判错的代价是「每查一次多起一个进程」）。
 */
function 像进程没了(message: string): boolean {
  return /LSP 子进程退出|LSP 未连接|LSP 连接已关闭|EPIPE|ERR_STREAM_DESTROYED|write after end/u.test(message)
}

/**
 * **死过一次就重启一次再试**（`G2-59`；对齐上游「会话内重启」那半）。
 *
 * 为什么只重启**一次**：重启是治「进程没了」的，不是治「这个查询本来就不支持」的。连着两次
 * 同一形态的失败说明它不是这一类 —— 那时再重启只会把「工具报错」变成「工具报错 + 白起一个进程」。
 * 第二次失败的消息里**如实写上「已重启并重试过一次」**，否则用户看到的是同一句话，只会以为重试没发生。
 */
async function 带一次重启(server: LspServer, 做事: () => Promise<ToolOutcome>): Promise<ToolOutcome> {
  try {
    return await 做事()
  } catch (error) {
    const 原 = error instanceof Error ? error.message : String(error)
    if (!像进程没了(原)) throw error
    try {
      await server.重启()
    } catch (重启错) {
      // **重启本身失败**也要如实说（`G2-59`）：新进程起不来（配置坏了 / 二进制被删了）时，
      // 把原始的「子进程退出」直接抛出去，用户会以为重试过而没用 —— 实际情况是**根本没重启成**。
      const r = 重启错 instanceof Error ? 重启错.message : String(重启错)
      throw new Error(`${原}（语言服务器半路挂了，尝试重启但**重启也失败**：${r}）`)
    }
    try {
      return await 做事()
    } catch (again) {
      const 二 = again instanceof Error ? again.message : String(again)
      throw new Error(`${二}（语言服务器半路挂了：已重启并重试过一次）`)
    }
  }
}

/**
 * 操作面（`G2-57`/`G2-62`，spec/c3-lsp.md）：**跳转与引用那两件早已是工具面**，
 * 缺的是「**按需问一次诊断**」—— 在此之前模型只在「自己刚写完一个文件」时被后置注入一次诊断
 * （`applyPostExecuteDiag`），它**没法主动问**「这个文件现在有没有问题」（比如读别人的代码时）。
 */
export type LspOperation = 'documentSymbol' | 'goToDefinition' | 'findReferences' | 'hover' | 'diagnostics' | 'callHierarchy' | 'codeAction'

export interface LspToolParams {
  operation: LspOperation
  /** 绝对路径。 */
  path: string
  /** 1 基行号（position 操作用）。 */
  line?: number
  /** 1 基列号（position 操作用，缺省 1）。 */
  character?: number
  /**
   * `callHierarchy` 的方向：`callers` = **谁调用了这个符号**（缺省，最常问的那个）、
   * `callees` = 它调用了谁。**不给第三条**：`findReferences` 是「这个符号被提到的所有地方」，
   * 与「调用」不是一回事（类型引用、注释里的名字都会算进 references）。
   */
  direction?: 'callers' | 'callees'
}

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

/**
 * 建 `lsp` 工具（吃共享 manager——与后置诊断 probe 同 manager，防同 config 双 spawn）。
 * 多 config：路径扩展名首匹配，兜底第一个；无匹配/未给 config → 清晰 error。
 * 生命周期归 manager 持有方（createLspAssembly / 调用方 close）。
 */
export function createLspToolFromManager(manager: LspServerManager): Tool {
  if (!manager.hasConfigs) {
    return {
      name: LSP,
      readOnly: true,
      pathScoped: true,
      description: '语言服务器查询（未配置 server）',
      parameters: { type: 'object', properties: {} },
      run: async () => ({ kind: 'error', message: 'lsp: 未配置语言服务器' }),
    }
  }
  return {
    name: LSP,
    readOnly: true,
    pathScoped: true,
    description:
      '代码理解查询（语言服务器）：documentSymbol（文件符号）/ goToDefinition / findReferences（这个名字被提到的所有地方）/ hover / callHierarchy（谁调用了它，direction=callees 反过来）/ codeAction（服务端认为这里能怎么修，**只读**）/ diagnostics（这个文件现在的 error/warning）。path 绝对路径；position 操作给 line（1 基）。',
    parameters: {
      type: 'object',
      properties: {
        operation: {
          type: 'string',
          enum: ['documentSymbol', 'goToDefinition', 'findReferences', 'hover', 'callHierarchy', 'codeAction', 'diagnostics'],
          description: '要执行的查询',
        },
        path: { type: 'string', description: '目标文件绝对路径' },
        line: { type: 'number', description: '1 基行号（position 操作）', minimum: 1 },
        character: { type: 'number', description: '1 基列号（缺省 1）', minimum: 1 },
        direction: { type: 'string', enum: ['callers', 'callees'], description: 'callHierarchy 的方向：callers（谁调它，缺省）/ callees（它调谁）' },
      },
      required: ['operation', 'path'],
    },
    async run(input) {
      const operation = input.operation as LspOperation
      const path = typeof input.path === 'string' ? input.path : ''
      if (!path) return { kind: 'error', message: 'lsp: 缺 path 参数' }
      const line = typeof input.line === 'number' ? input.line : 1
      const character = typeof input.character === 'number' ? input.character : 1
      /**
       * **按需诊断**（`G2-62`）：这条**不走** pick + 请求那一路 —— 它要的是「这个文件现在有没有问题」，
       * 而诊断是 server **推**出来的（`publishDiagnostics`），不是我们问出来的。于是复用后置注入
       * 那条同源的 `probeDiagnostics`（**同一个 manager**、同一个渲染函数），四档结果各说各的：
       * 有诊断 ⇒ 块；干净 ⇒ `(无 error/warning)`；超时 ⇒ 明说「这次没拿到，别当成无问题」；
       * 没配这个扩展名 ⇒ error 并指路。
       */
      if (operation === 'diagnostics') {
        const 果 = await manager.probeDiagnostics(path, 2500)
        if (果.kind === '未配置') return { kind: 'error', message: `lsp: 这个扩展名没有对应的语言服务器（${path}）—— 用 DALUO_LSP_SERVERS 显式配，或让它对上自动探测的标记文件` }
        if (果.kind === '超时') return { kind: 'success', output: '（LSP 诊断超时：**这次没拿到** —— 别把它当成「无问题」）' }
        if (果.kind === '失败') return { kind: 'error', message: `lsp diagnostics: ${果.原因}` }
        if (果.kind === '未连接') return { kind: 'error', message: 'lsp diagnostics: 连接不在（server 未启动或已退出）' }
        const 块 = formatDiagnosticsBlock(path, 果.diags.diagnostics)
        return { kind: 'success', output: 块 === '' ? '(无 error/warning)' : 块 }
      }
      const server = manager.pick(path)
      if (!server) return { kind: 'error', message: 'lsp: 未配置语言服务器' }
      try {
        // 整段（同步 + 查询 + 渲染）包在「死过一次就重启一次再试」里（G2-59）：server 半路挂掉
        // 之后不重启，这一整轮就只剩一句「子进程退出」，用户只能重开会话。
        return await 带一次重启(server, async () => {
          await server.syncText(path) // 读文件 + didOpen/didChange（server 状态同步）
          const client = await server.ensure()
          const td = { textDocument: { uri: `file://${path}` } }
          const pos = { ...td, position: toLspPos(line, character) }
          switch (operation) {
            case 'documentSymbol': {
              const res = await client.request('textDocument/documentSymbol', td)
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
              const res = (await client.request('textDocument/definition', pos)) as
                | { uri?: string; range?: { start?: { line?: number; character?: number } } }
                | { uri?: string; range?: { start?: { line?: number; character?: number } } }[]
                | null
              if (!res) return { kind: 'success', output: '(未找到定义)' }
              const locs = Array.isArray(res) ? res : [res]
              if (locs.length === 0) return { kind: 'success', output: '(未找到定义)' }
              return { kind: 'success', output: locs.map(fmtLocation).join('\n') }
            }
            case 'findReferences': {
              const res = (await client.request('textDocument/references', {
                ...pos,
                context: { includeDeclaration: true },
              })) as { uri?: string; range?: { start?: { line?: number; character?: number } } }[] | null
              const locs = Array.isArray(res) ? res : []
              if (locs.length === 0) return { kind: 'success', output: '(无引用)' }
              return { kind: 'success', output: locs.map(fmtLocation).join('\n') }
            }
            case 'hover': {
              const res = await client.request('textDocument/hover', pos)
              return { kind: 'success', output: fmtHover(res) }
            }
          /**
           * **调用层级**（`G2-57`）：两步协议 —— `prepareCallHierarchy` 先把位置变成一个「符号项」，
           * 再拿这个项去问 incoming（谁调它）/ outgoing（它调谁）。**为什么值得单开一个操作**：
           * `findReferences` 给的是「这个名字被提到的所有地方」（类型引用、注释、同名属性都算），
           * 而「谁真的调用了它」是另一个问题 —— 那是模型在改一个函数签名之前最该知道的。
           */
          case 'callHierarchy': {
            const 方向 = input.direction === 'callees' ? 'callees' : 'callers'
            const 项们 = (await client.request('textDocument/prepareCallHierarchy', pos)) as
              | { name?: string; uri?: string; range?: { start?: { line?: number } } }[]
              | null
            const 首 = Array.isArray(项们) ? 项们 : []
            if (首.length === 0) return { kind: 'success', output: '(这个位置没有可识别的符号)' }
            const 行: string[] = []
            const 名 = 首[0]!.name ?? '(无名)'
            for (const 项 of 首) {
              const 方法 = 方向 === 'callees' ? 'callHierarchy/outgoingCalls' : 'callHierarchy/incomingCalls'
              const 调用们 = (await client.request(方法, { item: 项 })) as
                | { from?: { name?: string; uri?: string; range?: { start?: { line?: number; character?: number } } }; to?: { name?: string; uri?: string; range?: { start?: { line?: number; character?: number } } } }[]
                | null
              for (const c of Array.isArray(调用们) ? 调用们 : []) {
                // incomingCalls 用 `from`（调用者），outgoingCalls 用 `to`（被调用者）—— 两边的形状不同
                const 对方 = 方向 === 'callees' ? c.to : c.from
                if (对方 === undefined) continue
                行.push(`${对方.name ?? '(无名)'} @ ${(对方.uri ?? '').replace(/^file:\/\//, '')}:${(对方.range?.start?.line ?? 0) + 1}:${(对方.range?.start?.character ?? 0) + 1}`)
              }
            }
            const 标题 = 方向 === 'callees' ? `${名} 调用了：` : `调用了 ${名} 的：`
            return { kind: 'success', output: 行.length === 0 ? `(${方向 === 'callees' ? '它没调用别的符号' : '没有找到调用者'}：${名}）` : `${标题}\n${行.join('\n')}` }
          }
          /**
           * **代码动作**（`G2-57`）：语言服务器认为「这里能怎么修」。**只看不做** —— 应用一个
           * action 会返回 WorkspaceEdit（多文件写），那是**写路径**的事（要过 policy/沙箱/多文件
           * 写入那套门），不属于这个只读工具。这里给的是「服务端建议了什么」，模型据此自己决定
           * 用 edit/write 动手（或告诉用户）。
           */
          case 'codeAction': {
            const 范围 = { start: pos.position, end: pos.position }
            const 动作们 = (await client.request('textDocument/codeAction', {
              textDocument: td.textDocument,
              range: 范围,
              context: { diagnostics: [] }, // 空上下文：这里问的是「这个位置能做什么」，不是「这条诊断能怎么修」
            })) as { title?: string; kind?: string; isPreferred?: boolean }[] | null
            const 列 = (Array.isArray(动作们) ? 动作们 : []).filter((a) => typeof a.title === 'string')
            if (列.length === 0) return { kind: 'success', output: '(语言服务器没有给出可用的代码动作)' }
            return {
              kind: 'success',
              output: 列.map((a) => `- ${a.title}${a.kind !== undefined ? `（${a.kind}）` : ''}${a.isPreferred === true ? ' ★首选' : ''}`).join('\n')
                + '\n（这些是**服务端的建议**：本工具只读，改不改、怎么改由你决定。）',
            }
          }
          }
        })
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        return { kind: 'error', message: msg.includes('LSP') ? msg : `lsp ${operation}: ${msg}` }
      }
    },
  }
}
