/**
 * 插件包内 agents（`spec/plugins-agents-mcp.md`）：
 * `agents/` 下递归的 `.md` 变成 `AgentProfileRoot`（scope=plugin），按
 * `<manifest.name>:<相对路径去 .md，冒号连接>` 命名。
 *
 * **不执行插件代码**：这里只读文件名与 manifest 元数据；frontmatter 由 `parsePluginAgentProfile`
 * 在按名加载时解析。文件安全门在 `读插件包` 里（包内 realpath、普通文件、64KB、硬链）。
 */
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { COMPONENT_PLUGIN_MANIFEST_PATHS, 读插件包 } from '../mods/packages.ts'
import type { AgentProfileRoot } from './profile-roots.ts'

export interface PluginAgentRootsOptions {
  /** 诊断通道（越界/坏 manifest 等；缺省不打印）。 */
  warn?: (message: string) => void
}

/**
 * 扫描 `<configDir>/plugins`，为每个带 `agents/` 的插件包产出一个 profile root。
 * 没有插件/没有 agents 是常态，返回空数组，绝不抛。
 */
export function pluginAgentProfileRoots(
  configDir: string,
  opts: PluginAgentRootsOptions = {},
): AgentProfileRoot[] {
  const warn = opts.warn ?? (() => {})
  const pluginsDir = join(configDir, 'plugins')
  let entries: string[]
  try {
    entries = readdirSync(pluginsDir).sort()
  } catch {
    return []
  }
  const roots: AgentProfileRoot[] = []
  for (const 目录名 of entries) {
    const 包目录 = join(pluginsDir, 目录名)
    try {
      const st = lstatSync(包目录)
      if (!st.isDirectory() || st.isSymbolicLink()) continue
      const pkg = 读插件包(包目录, { manifestPaths: COMPONENT_PLUGIN_MANIFEST_PATHS })
      if (pkg === undefined) continue
      for (const w of pkg.warnings) if (w.includes('agent')) warn(`插件 ${pkg.name}：${w}`)
      if (pkg.agents.length === 0) continue
      const agentsRoot = join(pkg.dir, 'agents')
      const files = new Map<string, string>()
      for (const abs of pkg.agents) {
        const rel = abs.slice(agentsRoot.length + 1).replace(/\.md$/i, '')
        const name = `${pkg.name}:${rel.split(/[\\/]/).join(':')}`
        if (files.has(name)) {
          warn(`插件 ${pkg.name} 的 agent 重名：${name}（后一个忽略）`)
          continue
        }
        files.set(name, abs)
      }
      if (files.size === 0) continue
      roots.push({
        dir: agentsRoot,
        scope: 'plugin',
        plugin: pkg.name,
        files,
      })
    } catch (error) {
      warn(`插件 ${目录名} 的 agents 读不了（跳过）：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return roots
}
