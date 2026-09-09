/** CLI 共享 helper（run/chat 共用）：极简 .env 读取 + session 目录构造 + 默认安全装配。 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  createPolicy, createDiagnosticsProbe, parseLspServersEnv,
  parseMcpServersEnv, connectMcpServer,
} from '@daluo/core'
import type { Context } from '@daluo/cordis'
import type { DiagnosticsProbe, Tool, McpEnvServer, McpServerHandle } from '@daluo/core'

/** 从 .env 读配置（极简 dotenv——core 不依赖 dotenv 包）。 */
export function loadDotEnv(file: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(file)) return out
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/)
    if (m && m[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2]
  }
  return out
}

/** daluo 工作目录（cwd/.daluo——session 日志 + 项目记忆），确保存在。 */
export function daluoDirOf(cwd: string): string {
  const dir = join(cwd, '.daluo')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 会话日志目录（.daluo/sessions）。 */
export function sessionsDirOf(cwd: string): string {
  return join(cwd, '.daluo', 'sessions')
}

/** 生成新 session 的 logFile 路径（cwd/.daluo/sessions/s-<ts>.jsonl），确保目录存在。 */
export function makeNewSessionLogFile(cwd: string, ts: number): string {
  const sessionsDir = sessionsDirOf(cwd)
  mkdirSync(sessionsDir, { recursive: true })
  return join(sessionsDir, `s-${ts}.jsonl`)
}

/** 项目记忆文件路径（cwd/.daluo/memory.jsonl——跨会话共享的项目知识真相日志）。 */
export function projectMemoryFile(cwd: string): string {
  return join(daluoDirOf(cwd), 'memory.jsonl')
}

/**
 * 工具结果溢出产物根（spec/result-budget.md）：cwd/.daluo/tool-results。
 * 须在 policy cwd 内（read_file 放行 → agent 可续读超限结果的完整内容）；确保目录存在。
 */
export function toolResultsDirOf(cwd: string): string {
  const dir = join(cwd, '.daluo', 'tool-results')
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 默认安全装配（spec/policy.md + sandbox.md）：把权限策略挂上决策点——
 * cwd 白名单 + bash 禁命令（DEFAULT_FORBIDDEN）+ bash OS 沙箱注入（darwin sandbox-exec）。
 * 让真实 CLI/server 会话默认受保护（agent 的 bash 不是裸执行）。run/chat/server 建 decision 后调用。
 */
export function applyDefaultPolicy(decision: Context, cwd: string): void {
  decision.on('before/tool', createPolicy({ cwd, enableBashSandbox: true }))
}

/**
 * write/edit 后置诊断 probe（spec/c3-lsp.md 演进）：从 DALUO_LSP_SERVERS env（JSON: [{command,args?,extensions?}]）装配。
 * 缺省/无效/坏 JSON → undefined（特性关，零回归）。返回 handle（probe + close）——生命周期归调用方（chat/tui 会话共享建一次、结束 close）。
 */
export function lspProbeFromEnv(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): DiagnosticsProbe | undefined {
  const configs = parseLspServersEnv(env)
  if (!configs || configs.length === 0) {
    if (env.DALUO_LSP_SERVERS) console.warn('DALUO_LSP_SERVERS 无效，write/edit 后置诊断关闭')
    return undefined
  }
  return createDiagnosticsProbe(configs)
}

export interface McpAssemblyHandle {
  /** 全部成功 server 的工具（mcp__<server>__<tool>）。 */
  tools: Tool[]
  /** 关所有连接（幂等）。 */
  close(): void
}

/**
 * MCP 多 server 装配（spec/mcp-client.md 演进）：从 DALUO_MCP_SERVERS env（JSON: [{name,transport?,command?|url?,headers?,timeoutMs?}]）
 * 并发 connect 各 server（stdio + http 混合），成功工具的扁平合并。坏 item/连接失败 → warn + 跳过该 server，
 * **不杀全**（多 server 语义）；零成功/未配置 → undefined（特性关）。生命周期归调用方（chat/tui 会话级、run 单发）。
 */
export async function mcpAssemblyFromEnv(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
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
        return { cfg, handle: await connectMcpServer(cfg) }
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
