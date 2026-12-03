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

import { COMPONENT_PLUGIN_MANIFEST_PATHS, PLUGIN_COMPONENT_MAX_PACKAGES, 读插件包 } from '../mods/packages.ts'
import type { AgentProfileRoot } from './profile-roots.ts'
import { 诊断单行 } from '../mods/diagnostics.ts'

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
  const 报 = (message: string): void => warn(诊断单行(message))
  const pluginsDir = join(configDir, 'plugins')
  let entries: string[]
  try {
    entries = readdirSync(pluginsDir).sort()
  } catch {
    return []
  }
  if (entries.length > PLUGIN_COMPONENT_MAX_PACKAGES) {
    报(`插件包数量超过 ${PLUGIN_COMPONENT_MAX_PACKAGES}，只扫前 ${PLUGIN_COMPONENT_MAX_PACKAGES} 个：${entries[PLUGIN_COMPONENT_MAX_PACKAGES] ?? ''}`)
    entries = entries.slice(0, PLUGIN_COMPONENT_MAX_PACKAGES)
  }
  const roots: AgentProfileRoot[] = []
  const 包名s = new Map<string, string>()
  for (const 目录名 of entries) {
    const 包目录 = join(pluginsDir, 目录名)
    try {
      const st = lstatSync(包目录)
      if (!st.isDirectory() || st.isSymbolicLink()) continue
      const pkg = 读插件包(包目录, { manifestPaths: COMPONENT_PLUGIN_MANIFEST_PATHS })
      if (pkg === undefined) continue
      const 已有 = 包名s.get(pkg.name)
      if (已有 !== undefined) {
        报(`插件 manifest.name 重复：${pkg.name}（${已有} 与 ${目录名}），后者跳过`)
        continue
      }
      包名s.set(pkg.name, 目录名)
      for (const w of pkg.warnings) if (w.includes('agent')) 报(`插件 ${pkg.name}：${w}`)
      if (pkg.agents.length === 0) continue
      const agentsRoot = join(pkg.dir, 'agents')
      const files = new Map<string, string>()
      for (const abs of pkg.agents) {
        const rel = abs.slice(agentsRoot.length + 1).replace(/\.md$/i, '')
        const name = `${pkg.name}:${rel.split(/[\\/]/).join(':')}`
        if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) {
          报(`插件 ${pkg.name} 的 agent 名含控制字符，已跳过：${name}`)
          continue
        }
        if (files.has(name)) {
          报(`插件 ${pkg.name} 的 agent 重名：${name}（后一个忽略）`)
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
      报(`插件 ${目录名} 的 agents 读不了（跳过）：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  // 插件之间按 manifest.name 码点序（目录名只做 tie-break）
  const 码点 = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
  return roots.sort((a, b) => 码点(a.plugin ?? '', b.plugin ?? ''))
}
