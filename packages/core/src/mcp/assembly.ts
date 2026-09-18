/**
 * MCP 多 server 装配（spec/mcp-client.md 演进）：从 `DALUO_MCP_SERVERS` env 装配 MCP 工具。
 *
 * **为什么在 core**：CLI 与 HTTP/MCP 入口都要按同一份 env 约定装配 MCP 工具——放在 CLI 里
 * 会让别处要么重复实现、要么干脆没有（真实漂移：HTTP server 一直没有 MCP 工具）。
 */
import type { Tool } from '../agent/tool.ts'
import { parseMcpServersEnv } from './env.ts'
import type { McpEnvServer } from './env.ts'
import { connectMcpServer } from './tools.ts'
import type { McpServerHandle } from './tools.ts'

export interface McpAssemblyHandle {
  /** 全部成功 server 的工具（mcp__<server>__<tool>）。 */
  tools: Tool[]
  /** 关所有连接（幂等）。 */
  close(): void
}

/**
 * 并发 connect 各 server（stdio + http 混合），成功工具的扁平合并。
 * 坏 item/连接失败 → warn + 跳过该 server，**不杀全**（多 server 语义）；
 * 零成功/未配置 → undefined（特性关）。生命周期归调用方（会话级/单发）。
 */
export interface McpAssemblyOptions {
  /**
   * 非文本内容块（截图）落盘目录。装配方传 `<cwd>/.daluo/tool-results/mcp-images`——
   * **在 cwd 内**（policy 的路径门放行 ⇒ agent 自己能读到、用户也能在图里打开），
   * 且 `.daluo/` 已被 gitignore（产物不进库）。
   */
  artifactDir?: string | undefined
}

export async function mcpAssemblyFromEnv(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
  opts?: McpAssemblyOptions,
): Promise<McpAssemblyHandle | undefined> {
  const parsed = parseMcpServersEnv(env)
  if (!parsed) {
    if (env.DALUO_MCP_SERVERS) console.warn('DALUO_MCP_SERVERS 无效（期望 JSON 数组 [{name,transport?,command?,url?,headers?,timeoutMs?}]），MCP 工具关闭')
    return undefined
  }
  for (const issue of parsed.issues) {
    console.warn(`DALUO_MCP_SERVERS[${issue.index}] 跳过：${issue.reason}`)
  }
  if (parsed.servers.length === 0) return undefined
  // 并发 connect（各条 try/catch 吞错 warn 跳过；按原序归并保确定性；单条超时由各自 timeoutMs 兜底）
  const results = await Promise.all(
    parsed.servers.map(async (cfg: McpEnvServer) => {
      try {
        return { cfg, handle: await connectMcpServer({ ...cfg, ...(opts?.artifactDir === undefined ? {} : { artifactDir: opts.artifactDir }) }) }
      } catch (err) {
        console.warn(`DALUO_MCP_SERVERS server '${cfg.serverName}' 连接失败：${err instanceof Error ? err.message : String(err)}（跳过该 server）`)
        return { cfg, handle: undefined }
      }
    }),
  )
  const ok: { cfg: McpEnvServer; handle: McpServerHandle }[] = []
  for (const r of results) if (r.handle) ok.push(r as { cfg: McpEnvServer; handle: McpServerHandle })
  if (ok.length === 0) return undefined
  const tools = ok.flatMap((r) => r.handle.tools)
  const close = (): void => {
    for (const r of ok) r.handle.close()
  }
  return { tools, close }
}
