/**
 * MCP 工具注册（spec/mcp-client.md + 演进）：把 MCP server 声明的工具包装成 daluo Tool。
 * connectMcpServer 按 transport 判别（stdio 缺省向后兼容 / http streamable-http）。
 * 工具名 = serverName ? `mcp__<serverName>__<tool>` : decl.name（装配用命名空间；单 server 缺省保 raw）。
 * parameters 直接用 MCP inputSchema（dispatch parametersToZod 兼容 JSON-schema 子集）。
 * 错误语义：协议/调用 error → {kind:'error',message}（回 LLM 决策）。
 */
import type { Tool } from '../agent/tool.ts'
import { McpStdioClient, type McpRpcClient, type McpServerConfig, type McpToolDecl, type McpToolEffects } from './client.ts'
import { McpHttpClient, type McpHttpConfig } from './http.ts'
import { McpSseClient, type McpSseConfig } from './sse.ts'
import { McpWsClient, type McpWsConfig } from './ws.ts'

export interface McpServerHandle {
  /** 注册好的 daluo 工具（每 server 声明一个）。 */
  tools: Tool[]
  /** 关连接（kill 子进程 / 标记 closed）。 */
  close: () => void
  /**
   * 轮换**后续请求**的 runtime headers（可选：stdio 没有 header 面，不实现——调用方用 `?.`）。
   * 实现在 `McpHttpClient.setRuntimeHeaders`（整体替换、在途快照）。
   */
  setRuntimeHeaders?: (headers?: Record<string, string>) => void
}

export interface ConnectMcpServerOptions {
  /**
   * 是否采信 MCP server 在 `tools/list` 里自报的 `annotations.readOnlyHint`（**缺省 false**）。
   *
   * 为什么缺省不信任：annotations 是**第三方 server 的自报**，而 `readOnly: true` 意味着受限档
   * （read-only/workspace）不再 ask——让 server 自己给自己放宽权限，等于把信任边界交给被信任方。
   * 只有装配方明确知道「这个 server 是我们自己的/受审过的」时才开这个开关。
   */
  trustAnnotations?: boolean
}

/** 连接 MCP server（stdio 缺省 / http 判别）并注册全部声明工具。 */
export async function connectMcpServer(
  config: McpServerConfig | McpHttpConfig | McpSseConfig | McpWsConfig,
  opts: ConnectMcpServerOptions = {},
): Promise<McpServerHandle> {
  const client: McpRpcClient = config.transport === 'http'
    ? new McpHttpClient(config)
    : config.transport === 'sse'
      ? new McpSseClient(config)
      : config.transport === 'ws'
        ? new McpWsClient(config)
        : new McpStdioClient(config)
  await client.open()
  let decls: McpToolDecl[]
  try {
    decls = await client.listTools()
  } catch (err) {
    client.close()
    throw err
  }
  // 命名空间只在显式 serverName 时生效（mcp__<serverName>__<tool>）——
  // 缺省单 server 连接保 raw 名（C2 兼容）；产品多 server 装配由 env 的 name 传 serverName。
  const tools = decls.map((decl) => mcpTool(client, decl, config.serverName, config.effects, opts.trustAnnotations))
  return {
    tools,
    close: () => client.close(),
    // 只在 transport 真支持时露出（stdio 没有 header 面 ⇒ 不造空方法）
    ...(client.setRuntimeHeaders === undefined
      ? {}
      : { setRuntimeHeaders: (headers?: Record<string, string>) => client.setRuntimeHeaders?.(headers) }),
  }
}

/**
 * 单工具包装。name = serverName ? `mcp__${serverName}__<decl.name>` : decl.name。
 * description 用 raw decl.name（LLM 已从 function name 见 mcp__x__y，避免描述重复超长名）。
 *
 * `trustAnnotations` 缺省 false：`annotations.readOnlyHint` 是 server 自报，不采信。
 * 采信时也只**放宽到只读**（`readOnly: true`）；`external` 仍由 `effects` 决定 —— 两者并存时
 * policy 的 external 门更严，照旧生效（不会因为自报只读就绕过受限档的 ask）。
 */
export function mcpTool(
  client: McpRpcClient,
  decl: McpToolDecl,
  serverName?: string,
  effects?: McpToolEffects,
  trustAnnotations = false,
): Tool {
  const name = serverName ? `mcp__${serverName}__${decl.name}` : decl.name
  // 不透明能力的唯一可信来源是装配方的声明：**缺省按 world（fail-closed）**，见 McpToolEffects。
  const declared: McpToolEffects = effects ?? 'world'
  // 只有**严格 `=== true`** 才采信：`"true"` / `1` 这类宽松值一律不放宽（同 structuredUnchanged 的纪律）。
  const 自报只读 = trustAnnotations && decl.annotations?.readOnlyHint === true
  return {
    name,
    readOnly: declared === 'none' || 自报只读,
    // world ⇒ 受 profile 档位约束（受限档 ask、plan deny）——与 web_fetch 同一条门
    ...(declared === 'world' ? { external: true } : {}),
    description:
      decl.description ?? `调用 MCP 服务器工具 ${decl.name}（参数 schema 见 parameters）。`,
    parameters: (decl.inputSchema as Record<string, unknown> | undefined) ?? {
      type: 'object',
      properties: {},
    },
    async run(input) {
      try {
        const { content, isError, images, unchanged } = await client.callTool(decl.name, input as Record<string, unknown>)
        if (isError) return { kind: 'error', message: content }
        // 图上带引用（截图类 server）：请求侧据此决定附不附给模型（spec/mcp-client.md 演进节）
        // `unchanged` 同款透传：MCP 轮询类工具（等构建、等部署）就靠它让重复门豁免（repeat-reminder 决策 10）
        return {
          kind: 'success',
          output: content,
          ...(images.length > 0 ? { images } : {}),
          ...(unchanged === true ? { unchanged: true as const } : {}),
        }
      } catch (error) {
        return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
