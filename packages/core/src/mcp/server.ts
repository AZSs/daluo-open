/**
 * MCP server 侧（能力差距审计 B2）：把 daluo **实际装配的工具面**按 MCP 暴露出去，
 * 让别的 agent（编辑器 / 其它 harness）能直接消费 daluo 的工具。
 *
 * **三条设计约束**（都不是随便定的）：
 *
 * 1. **暴露面从「实际装配面」派生，不另列清单**。`tools` 由调用方注入（CLI 传
 *    `assembleTools()` 的产物）——否则会出现「MCP 声称有 X，agent 实际拿不到 X」的谎报，
 *    而且工具清单两处维护必然漂移。
 * 2. **`tools/call` 走同一条 dispatch**（装配方注入的 `callTool` 内部用 agent 循环同一个
 *    `executeCall`）——policy / 文件门 / 结果预算都在那条链上，**绕不过**。
 * 3. **默认只读收窄**（`readOnlyOnly: true`）：外部 agent 不该一上来就能在用户机器上跑 bash
 *    或改文件。放开要显式关掉这个开关（CLI 上是 `--all-tools`）。
 *
 * **协议**：NDJSON（每行一条 JSON-RPC 2.0），与本仓 `mcp/client.ts`（客户端）严格镜像——
 * 对手方就是它，测试直接拿它打本模块。`initialize` → `notifications/initialized` →
 * `tools/list` → `tools/call`；**stdout 只写 JSON**（噪音一律 stderr，这是 claudecode
 * `structuredIO` 的教训：非 JSON 噪音会污染流）。
 *
 * **版本如实**：`serverInfo.version` 必须是真实包版本。参照 dsh 的反面教训——它的
 * `serverInfo.version` 硬编码 `'0.0.1'` 且客户端不校验，等于写了个假版本号。
 */
import type { Tool } from '../agent/tool.ts'

/** 与本仓 MCP client 发来的 `protocolVersion` 一致（client.ts 的 initialize 参数）。 */
export const MCP_PROTOCOL_VERSION = '2024-11-05'

/** `tools/call` 的执行器（装配方注入——内部必须是**同一条** dispatch，不能直接 tool.run）。 */
export type McpToolCaller = (
  name: string,
  args: Record<string, unknown>,
) => Promise<{ content: string; isError: boolean }>

export interface McpToolServerOptions {
  /** 实际装配面（调用方注入；本模块**不认识**任何工具清单）。 */
  tools: readonly Tool[]
  /** 工具执行器（同一条 dispatch）。 */
  callTool: McpToolCaller
  /** serverInfo（version 必须如实——不要写假的协议版本号）。 */
  serverInfo: { name: string; version: string }
  /** 只读收窄（缺省 true）：只暴露 `readOnly` 工具。 */
  readOnlyOnly?: boolean
  /** 回给客户端的协议版本（缺省 `MCP_PROTOCOL_VERSION`）。 */
  protocolVersion?: string
}

interface JsonRpcRequest {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: unknown
}

function errorOf(id: unknown, code: number, message: string): unknown {
  return { jsonrpc: '2.0', ...(id === undefined ? { id: null } : { id }), error: { code, message } }
}

function resultOf(id: unknown, result: unknown): unknown {
  return { jsonrpc: '2.0', id, result }
}

/**
 * 暴露面（唯一真源）：装配面 ∩ 收窄规则。`tools/call` 也用它做白名单——
 * **不在暴露面里的工具一律拒**（边界是这份清单，不是「模型会不会去调」）。
 */
export function exposedTools(tools: readonly Tool[], readOnlyOnly = true): Tool[] {
  return tools.filter((t) => (readOnlyOnly ? t.readOnly : true))
}

/** 处理一条 JSON-RPC 消息；通知（无需回包）返回 `undefined`。 */
export async function handleMcpMessage(
  opts: McpToolServerOptions,
  raw: unknown,
): Promise<unknown | undefined> {
  if (typeof raw !== 'object' || raw === null) return errorOf(undefined, -32600, '非法请求（非对象）')
  const msg = raw as JsonRpcRequest
  const method = typeof msg.method === 'string' ? msg.method : undefined
  if (msg.jsonrpc !== '2.0' || method === undefined) {
    return errorOf(msg.id, -32600, '非法请求（缺 jsonrpc/method）')
  }
  // 通知：没有 id，不需要响应
  if (method.startsWith('notifications/')) return undefined

  switch (method) {
    case 'initialize':
      return resultOf(msg.id, {
        protocolVersion: opts.protocolVersion ?? MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: opts.serverInfo,
      })
    case 'tools/list':
      return resultOf(msg.id, {
        tools: exposedTools(opts.tools, opts.readOnlyOnly).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.parameters,
        })),
      })
    case 'tools/call': {
      const params = (typeof msg.params === 'object' && msg.params !== null ? msg.params : {}) as {
        name?: unknown
        arguments?: unknown
      }
      const name = typeof params.name === 'string' ? params.name : ''
      if (name === '') return errorOf(msg.id, -32602, 'tools/call 缺 name')
      // ★ 白名单：不在暴露面里的一律拒（含装配面里存在但被收窄掉的工具）
      if (!exposedTools(opts.tools, opts.readOnlyOnly).some((t) => t.name === name)) {
        return errorOf(msg.id, -32602, `工具未暴露：${name}`)
      }
      const args = (typeof params.arguments === 'object' && params.arguments !== null
        ? params.arguments
        : {}) as Record<string, unknown>
      try {
        const out = await opts.callTool(name, args)
        return resultOf(msg.id, {
          content: [{ type: 'text', text: out.content }],
          ...(out.isError ? { isError: true } : {}),
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return errorOf(msg.id, -32603, `${name} 执行失败：${message}`)
      }
    }
    default:
      return errorOf(msg.id, -32601, `不支持的方法：${method}`)
  }
}

/**
 * stdio 主循环：逐行读 NDJSON、逐条回包。
 *
 * **stdout 只允许 JSON**——任何日志/进度必须走 stderr（调用方负责）。输入流结束
 * （客户端关闭 stdin）即返回，进程可干净退出。
 */
export async function serveMcpStdio(
  opts: McpToolServerOptions,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): Promise<void> {
  let buffer = ''
  const write = (payload: unknown): void => {
    output.write(`${JSON.stringify(payload)}\n`)
  }
  for await (const chunk of input) {
    buffer += String(chunk)
    let idx: number
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (line === '') continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        write(errorOf(undefined, -32700, 'JSON 解析失败'))
        continue
      }
      const response = await handleMcpMessage(opts, parsed)
      if (response !== undefined) write(response)
    }
  }
}
