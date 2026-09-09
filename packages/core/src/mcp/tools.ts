/**
 * MCP 工具注册（spec/mcp-client.md）：把 MCP server 声明的工具包装成 daluo Tool。
 * run → client.callTool；parameters 直接用 MCP inputSchema（dispatch parametersToZod 兼容 JSON-schema 子集）。
 * 错误语义：协议/调用 error → {kind:'error',message}（回 LLM 决策）。结果文本拼接，isError 转 error。
 */
import type { Tool } from '../agent/tool.ts'
import { McpStdioClient, type McpServerConfig, type McpToolDecl } from './client.ts'

export interface McpServerHandle {
  /** 注册好的 daluo 工具（每 server 声明一个）。 */
  tools: Tool[]
  /** 关连接（kill 子进程）。 */
  close: () => void
}

/** 连接 MCP stdio server 并注册全部声明工具。 */
export async function connectMcpServer(config: McpServerConfig): Promise<McpServerHandle> {
  const client = new McpStdioClient(config)
  await client.open()
  let decls: McpToolDecl[]
  try {
    decls = await client.listTools()
  } catch (err) {
    client.close()
    throw err
  }
  const tools = decls.map((decl) => mcpTool(client, decl, config))
  return {
    tools,
    close: () => client.close(),
  }
}

/** 单工具包装（serverName 仅用于描述，不改工具名——单 server 装配语义）。 */
export function mcpTool(client: McpStdioClient, decl: McpToolDecl, config: McpServerConfig): Tool {
  const serverName = config.command.split(/[\\/]/).pop() ?? 'mcp'
  const name = decl.name
  return {
    name,
    description:
      decl.description ?? `调用 MCP 服务器 ${serverName} 的工具 ${name}（参数 schema 见 parameters）。`,
    parameters: (decl.inputSchema as Record<string, unknown> | undefined) ?? {
      type: 'object',
      properties: {},
    },
    async run(input) {
      try {
        const { content, isError } = await client.callTool(name, input as Record<string, unknown>)
        if (isError) return { kind: 'error', message: content }
        return { kind: 'success', output: content }
      } catch (error) {
        return { kind: 'error', message: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
