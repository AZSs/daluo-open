/**
 * MCP 多 server 装配（spec/mcp-client.md 演进）：从 `DALUO_MCP_SERVERS` env 装配 MCP 工具。
 *
 * **为什么在 core**：CLI 与 HTTP/MCP 入口都要按同一份 env 约定装配 MCP 工具——放在 CLI 里
 * 会让别处要么重复实现、要么干脆没有（真实漂移：HTTP server 一直没有 MCP 工具）。
 */
import type { Tool } from '../agent/tool.ts'
import { 诊断单行 } from '../mods/diagnostics.ts'
import { parseMcpServersEnv } from './env.ts'
import type { McpEnvServer } from './env.ts'
import { connectMcpServer } from './tools.ts'
import type { McpServerHandle } from './tools.ts'

/** 全局信任开关名（`scripts/config-registry.ts` 登记同一份，`check:config` 双向穷尽校验）。 */
export const MCP_TRUST_ANNOTATIONS_ENV = 'DALUO_MCP_TRUST_ANNOTATIONS'

/**
 * 是否采信**所有** MCP server 自报的 `annotations.readOnlyHint`（缺省关）。
 *
 * **这是显式全局信任决定**：开了等于「我信任配进来的每一个 MCP server 的自报」——受限档会因此不再 ask。
 * 坏值 fail loud（静默当开会做出「没开却开了」的对照）；产品入口 `agent/assembly.ts` 读它并透传。
 */
export function mcpTrustAnnotations(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): boolean {
  const raw = (env[MCP_TRUST_ANNOTATIONS_ENV] ?? '').trim().toLowerCase()
  if (raw === '' || raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false
  if (raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes') return true
  throw new Error(`${MCP_TRUST_ANNOTATIONS_ENV}=${raw} 不认识：写 1/0（true/false、on/off 也认；不设 = 关）`)
}

const 警 = (m: string): void => console.warn(诊断单行(m))

export interface McpAssemblyHandle {
  /** 全部成功 server 的工具（mcp__<server>__<tool>）。 */
  tools: Tool[]
  /** 关所有连接（幂等）。 */
  close(): void
  /**
   * 轮换某个 server **后续请求**的 runtime headers（`headers === undefined` 回静态配置）。
   * 未知 server ⇒ 明确报错（拼错名字不该静默 no-op）；stdio server ⇒ no-op（没有 header 面，不炸）。
   */
  setRuntimeHeaders(serverName: string, headers?: Record<string, string>): void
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
  /**
   * 采信 MCP server 自报的 `annotations.readOnlyHint`（缺省 false）。见 `connectMcpServer` 的同名选项：
   * 这是**装配方级**的信任决定（对整个 env 装配出的 server 生效），不是单个 server 自报就能开的。
   * 产品入口 `agent/assembly.ts` 用 `DALUO_MCP_TRUST_ANNOTATIONS`（`mcpTrustAnnotations`）算它。
   */
  trustAnnotations?: boolean
  /**
   * 插件包声明的 server（由载体扫 `<configHome>/plugins` 后传入）。
   * **显式 `DALUO_MCP_SERVERS` 同名时胜出**；插件同名之间先者胜并 warn。
   */
  extraServers?: readonly McpEnvServer[]
}

export async function mcpAssemblyFromEnv(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
  opts?: McpAssemblyOptions,
): Promise<McpAssemblyHandle | undefined> {
  const parsed = parseMcpServersEnv(env)
  const extras = opts?.extraServers ?? []
  if (!parsed && env.DALUO_MCP_SERVERS) {
    警('DALUO_MCP_SERVERS 无效（期望 JSON 数组 [{name,transport?,command?,url?,headers?,timeoutMs?}]），该来源忽略')
  }
  if (!parsed && extras.length === 0) return undefined
  if (parsed) {
    for (const issue of parsed.issues) {
      警(`DALUO_MCP_SERVERS[${issue.index}] 跳过：${issue.reason}`)
    }
  }
  const servers: McpEnvServer[] = [...(parsed?.servers ?? [])]
  const names = new Set(servers.map((s) => s.serverName))
  for (const cfg of extras) {
    if (names.has(cfg.serverName)) {
      警(`插件 MCP server '${cfg.serverName}' 与显式 DALUO_MCP_SERVERS 同名，已忽略插件声明`)
      continue
    }
    names.add(cfg.serverName)
    servers.push(cfg)
  }
  if (servers.length === 0) return undefined
  // 并发 connect（各条 try/catch 吞错 warn 跳过；按原序归并保确定性；单条超时由各自 timeoutMs 兜底）
  const results = await Promise.all(
    servers.map(async (cfg: McpEnvServer) => {
      try {
        return {
          cfg,
          handle: await connectMcpServer(
            { ...cfg, ...(opts?.artifactDir === undefined ? {} : { artifactDir: opts.artifactDir }) },
            { trustAnnotations: opts?.trustAnnotations === true },
          ),
        }
      } catch (err) {
        警(`DALUO_MCP_SERVERS server '${cfg.serverName}' 连接失败：${err instanceof Error ? err.message : String(err)}（跳过该 server）`)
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
  return {
    tools,
    close,
    setRuntimeHeaders(serverName, headers) {
      const hit = ok.find((r) => r.cfg.serverName === serverName)
      if (hit === undefined) {
        throw new Error(`MCP server '${serverName}' 不在本装配里（可用 server：${ok.map((r) => r.cfg.serverName).join(', ')}）`)
      }
      hit.handle.setRuntimeHeaders?.(headers) // stdio / 不支持 ⇒ no-op（明确不炸）
    },
  }
}
