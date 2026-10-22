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

export interface McpServerHandle {
  /** 注册好的 daluo 工具（每 server 声明一个）。 */
  tools: Tool[]
  /** 关连接（kill 子进程 / 标记 closed）。 */
  close: () => void
}

/** 连接 MCP server（stdio 缺省 / http 判别）并注册全部声明工具。 */
export async function connectMcpServer(
  config: McpServerConfig | McpHttpConfig,
): Promise<McpServerHandle> {
  const client: McpRpcClient = config.transport === 'http' ? new McpHttpClient(config) : new McpStdioClient(config)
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
  const tools = decls.map((decl) => mcpTool(client, decl, config.serverName, config.effects))
  return {
    tools,
    close: () => client.close(),
  }
}

/**
 * 单工具包装。name = serverName ? `mcp__<serverName>__<decl.name>` : decl.name。
 * description 用 raw decl.name（LLM 已从 function name 见 mcp__x__y，避免描述重复超长名）。
 */
export function mcpTool(client: McpRpcClient, decl: McpToolDecl, serverName?: string, effects?: McpToolEffects): Tool {
  const name = serverName ? `mcp__${serverName}__${decl.name}` : decl.name
  // 不透明能力的唯一可信来源是装配方的声明：**缺省按 world（fail-closed）**，见 McpToolEffects。
  const declared: McpToolEffects = effects ?? 'world'
  return {
    name,
    readOnly: declared === 'none',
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
