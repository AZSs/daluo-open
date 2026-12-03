/**
 * 插件包内 MCP 声明（`spec/plugins-agents-mcp.md`）：
 * 插件根 `.mcp.json`（包裹/扁平）+ manifest `mcpServers`（对象）→ 现有 `McpEnvServer`。
 *
 * 两处参考的**同名优先级相反**，所以按 manifest 形状分流：
 * - CC（`.claude-plugin`）：manifest 高于 `.mcp.json`；
 * - Wave（`.wave-plugin`）：`.mcp.json` 高于 manifest（A-023）；
 * - 大罗根 `plugin.json`：按 CC（manifest 高于 `.mcp.json`）。
 *
 * 这里只读声明、只做校验；连接在 `mcpAssemblyFromEnv` 里发生。
 */
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { COMPONENT_PLUGIN_MANIFEST_PATHS, 读插件包 } from '../mods/packages.ts'
import type { McpEnvServer } from './env.ts'
import type { McpToolEffects } from './client.ts'

export const PLUGIN_MCP_ENV = 'DALUO_PLUGIN_MCP'

/** 插件 MCP 总开关：缺省开；0/off 关；坏值 fail loud（与其它旋钮同形状）。 */
export function 插件Mcp开着(env: Record<string, string | undefined>): boolean {
  const raw = (env[PLUGIN_MCP_ENV] ?? '').trim().toLowerCase()
  if (raw === '' || raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes') return true
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false
  throw new Error(`${PLUGIN_MCP_ENV}=${raw} 不认识：写 1/0（true/false、on/off 也认；不设 = 开）`)
}

export interface PluginMcpIssue {
  plugin: string
  source: string
  reason: string
}

export interface PluginMcpResult {
  servers: McpEnvServer[]
  issues: PluginMcpIssue[]
}

const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/

function 字符串表(v: unknown): Record<string, string> | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  const out: Record<string, string> = {}
  for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x
  return out
}

/** 把一条 CC/Wave server 声明映射成 daluo 配置；坏项返回 reason。 */
function 映射一条(name: string, raw: unknown): { server?: McpEnvServer; reason?: string } {
  if (!NAME_RE.test(name)) return { reason: `name 非法（仅允许 [A-Za-z0-9_-]{1,32}）：${name}` }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { reason: 'server 声明不是对象' }
  const it = raw as Record<string, unknown>
  const type = typeof it.type === 'string' ? it.type : typeof it.transport === 'string' ? it.transport : undefined
  if (type === 'sse' || type === 'sse-ide' || type === 'ws' || type === 'sdk') {
    return { reason: `transport ${type} 不支持（大罗只支持 stdio/http）` }
  }
  const timeoutMs = typeof it.timeoutMs === 'number' && Number.isFinite(it.timeoutMs) && it.timeoutMs > 0
    ? { timeoutMs: it.timeoutMs }
    : {}
  const effects: { effects?: McpToolEffects } = it.effects === 'none' || it.effects === 'local' || it.effects === 'world'
    ? { effects: it.effects }
    : {}
  const url = typeof it.url === 'string' ? it.url : undefined
  const isHttp = type === 'http' || url !== undefined
  if (isHttp) {
    if (url === undefined || !/^https?:\/\//i.test(url)) return { reason: 'http 缺合法 url（须 http(s)://）' }
    const headers = 字符串表(it.headers)
    return {
      server: {
        transport: 'http',
        serverName: name,
        url,
        ...(headers === undefined ? {} : { headers }),
        ...timeoutMs,
        ...effects,
      },
    }
  }
  if (typeof it.command !== 'string' || it.command.trim() === '') return { reason: 'stdio 缺 command' }
  const args = Array.isArray(it.args) ? it.args.filter((a): a is string => typeof a === 'string') : undefined
  const env = 字符串表(it.env)
  const cwd = typeof it.cwd === 'string' && it.cwd.trim() !== '' ? it.cwd : undefined
  return {
    server: {
      serverName: name,
      command: it.command,
      ...(args === undefined ? {} : { args }),
      ...(env === undefined ? {} : { env }),
      ...(cwd === undefined ? {} : { cwd }),
      ...timeoutMs,
      ...effects,
    },
  }
}

/**
 * 扫 `<configDir>/plugins` 下所有带 MCP 声明的包。
 * 显式 `DALUO_MCP_SERVERS` 的覆盖在 `mcpAssemblyFromEnv` 里做（这里只交插件自身）。
 */
export function pluginMcpServers(
  configDir: string,
  opts: { env?: Record<string, string | undefined>; warn?: (message: string) => void } = {},
): PluginMcpResult {
  const env = opts.env ?? {}
  const warn = opts.warn ?? (() => {})
  if (!插件Mcp开着(env)) return { servers: [], issues: [] }
  const pluginsDir = join(configDir, 'plugins')
  let entries: string[]
  try {
    entries = readdirSync(pluginsDir).sort()
  } catch {
    return { servers: [], issues: [] }
  }
  const servers: McpEnvServer[] = []
  const issues: PluginMcpIssue[] = []
  const seen = new Set<string>()
  for (const 目录名 of entries) {
    const 包目录 = join(pluginsDir, 目录名)
    let pkg
    try {
      const st = lstatSync(包目录)
      if (!st.isDirectory() || st.isSymbolicLink()) continue
      pkg = 读插件包(包目录, { manifestPaths: COMPONENT_PLUGIN_MANIFEST_PATHS })
    } catch (error) {
      issues.push({ plugin: 目录名, source: 'manifest', reason: error instanceof Error ? error.message : String(error) })
      continue
    }
    if (pkg === undefined) continue
    for (const w of pkg.warnings) {
      if (w.includes('manifest mcpServers')) issues.push({ plugin: pkg.name, source: 'manifest', reason: w })
      else if (w.includes('.mcp.json')) issues.push({ plugin: pkg.name, source: '.mcp.json', reason: w })
    }
    const json = pkg.mcpJsonServers ?? {}
    const manifest = pkg.mcpServers ?? {}
    // 同名优先级按 manifest 形状分流（CC vs Wave 相反；大罗根按 CC）
    const merged: Record<string, unknown> = pkg.manifestKind === 'wave'
      ? { ...manifest, ...json }
      : { ...json, ...manifest }
    for (const [name, raw] of Object.entries(merged)) {
      const 来源 = pkg.manifestKind === 'wave'
        ? (Object.prototype.hasOwnProperty.call(json, name) ? '.mcp.json' : 'manifest')
        : (Object.prototype.hasOwnProperty.call(manifest, name) ? 'manifest' : '.mcp.json')
      const r = 映射一条(name, raw)
      if (r.server === undefined) {
        issues.push({ plugin: pkg.name, source: 来源, reason: r.reason ?? '声明不合法' })
        continue
      }
      if (seen.has(name)) {
        issues.push({ plugin: pkg.name, source: 来源, reason: `同名 MCP server 已由更高优先级来源提供：${name}` })
        continue
      }
      seen.add(name)
      servers.push(r.server)
    }
  }
  for (const i of issues) warn(`插件 ${i.plugin} 的 ${i.source}：${i.reason}`)
  return { servers, issues }
}
