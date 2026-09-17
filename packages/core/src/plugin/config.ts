/**
 * 插件配置的**来源与合并**（`spec/plugin-system.md` 决策 2）。
 *
 * 来源优先级（前者在，后者不问）：
 * 1. `DALUO_PLUGINS_FILE` 指定的文件——**显式指定却打不开 = 报错**（不是"悄悄当没有"，
 *    否则一个拼错的路径会表现成"配置生效了但什么都没加"）；
 * 2. `<cwd>/daluo.plugins.ts`（工作区自带）；
 * 3. `~/.config/daluo/plugins.ts`（用户全局）。
 * 另有 `DALUO_PLUGINS` env（逗号分隔 spec）**追加在文件之后**，与既有 `DALUO_MCP_SERVERS`/
 * `DALUO_LSP_SERVERS` 同一习惯；两处的 `id` 撞车按重复报错（loader 负责判）。
 *
 * 配置是 **TS 模块**（`export default PluginEntry[]`），不是 YAML：
 * 上游的 `!!js` 标签靠 `new Function('ctx','expr','with (ctx) { return eval(expr) }')` 求值，
 * 在**握着 bash 与写文件权限**的进程里等于把配置变成藏起来的代码执行面（决策 2 的完整理由在该节）。
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'

import { userConfigDir } from '../session/user-config.ts'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pluginFromExports, type PluginEntry } from './loader.ts'

export interface ResolvePluginConfigInput {
  cwd: string
  env: Record<string, string | undefined>
  /** 覆盖 home（测试隔离用；缺省 `env.HOME` 或 `os.homedir()`）。 */
  home?: string
}

export interface ResolvedPluginConfig {
  /** 相对条目名的基准（决策 1：**配置文件所在目录**，不是 cwd）。 */
  baseUrl: string
  entries: PluginEntry[]
  /** 实际用到的来源（人话，用于汇报与判据）。 */
  sources: string[]
}

/** 环境变量名（与 `DALUO_MCP_SERVERS` / `DALUO_LSP_SERVERS` 同类）。 */
export const PLUGINS_ENV = 'DALUO_PLUGINS'
export const PLUGINS_FILE_ENV = 'DALUO_PLUGINS_FILE'

/** 配置文件名：工作区里带前缀（一眼看出它属于谁），用户配置目录里由目录承担语义。 */
export const PLUGINS_FILE_NAME = 'daluo.plugins.ts'
export const USER_PLUGINS_FILE_NAME = 'plugins.ts'

/** 解析来源、读文件、合并 env，给出可直接交给 `loadPlugins` 的形状。 */
export async function resolvePluginConfig(input: ResolvePluginConfigInput): Promise<ResolvedPluginConfig> {
  const { cwd, env } = input
  const entries: PluginEntry[] = []
  const sources: string[] = []

  const explicit = env[PLUGINS_FILE_ENV]?.trim()
  let filePath: string | undefined
  if (explicit !== undefined && explicit !== '') {
    filePath = isAbsolute(explicit) ? explicit : resolve(cwd, explicit)
    if (!existsSync(filePath)) throw new Error(`插件配置文件不存在：${filePath}（来自 ${PLUGINS_FILE_ENV}）`)
  } else {
    const candidates = [
      join(cwd, PLUGINS_FILE_NAME),
      // **唯一规则**（XDG 优先）：见 session/user-config.ts 的 userConfigDir
      join(userConfigDir(input.env, homeOf(input)), USER_PLUGINS_FILE_NAME),
    ]
    filePath = candidates.find((p) => existsSync(p))
  }

  let baseUrl = pathToFileURL(join(cwd, '/')).href
  if (filePath !== undefined) {
    entries.push(...(await entriesFromFile(filePath)))
    sources.push(filePath)
    baseUrl = pathToFileURL(join(dirname(filePath), '/')).href
  }

  const inline = (env[PLUGINS_ENV] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
  if (inline.length > 0) {
    // id 用 spec 本身：**明确优于好看**——审计与报错要能直接指回那一行 env。
    entries.push(...inline.map((spec) => ({ id: spec, name: spec })))
    sources.push(`${PLUGINS_ENV}=${inline.join(',')}`)
  }

  return { baseUrl, entries, sources }
}

/** 读一个 TS 配置模块：`export default PluginEntry[]`（也接受 `{ entries: [...] }`）。 */
export async function entriesFromFile(filePath: string): Promise<PluginEntry[]> {
  let exported: unknown
  try {
    exported = pluginFromExports(await import(pathToFileURL(filePath).href))
  } catch (error) {
    throw new Error(`插件配置读不了：${filePath}：${error instanceof Error ? error.message : String(error)}`)
  }
  const list = Array.isArray(exported)
    ? exported
    : isRecord(exported) && Array.isArray((exported as { entries?: unknown }).entries)
      ? ((exported as { entries: unknown[] }).entries)
      : undefined
  if (list === undefined) {
    throw new Error(`插件配置的 default 导出必须是条目数组：${filePath}`)
  }
  return list as PluginEntry[]
}

function homeOf(input: ResolvePluginConfigInput): string {
  return input.home ?? input.env.HOME ?? homedir()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
