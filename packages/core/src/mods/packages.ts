/**
 * **插件包发现/manifest 解析**（`spec/mods.md` 决策 5‴）。
 *
 * 插件是安装/分发单位；mod 是包内能力。首版认两种 manifest：
 * - `.claude-plugin/plugin.json`（Claude Code 形状，优先）
 * - `plugin.json`（大罗最小形状）
 *
 * 声明面：`mods`（相对路径数组）与 `hooks/hooks.json` 的 `modules`（CC 形状）。
 * 只解析**路径**，不加载代码；加载仍由 loader 的沙箱负责。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

export interface PluginPackage {
  /** 包名（manifest.name；也用作 mod id 前缀）。 */
  readonly name: string
  readonly version?: string
  readonly dir: string
  /** mod 模块的绝对路径。 */
  readonly mods: readonly string[]
  /** 声明的命令 md（绝对路径；本版不加载，只登记）。 */
  readonly commands: readonly string[]
  /** 诊断：被跳过的声明（越界路径/缺文件等）。 */
  readonly warnings: readonly string[]
}

export interface PackageScan {
  readonly packages: readonly PluginPackage[]
  readonly bad: readonly { dir: string; reason: string }[]
}

function 在包内(dir: string, rel: string): string | undefined {
  if (isAbsolute(rel)) return undefined
  const abs = resolve(dir, rel)
  const 相对 = relative(dir, abs)
  if (相对.startsWith('..') || isAbsolute(相对)) return undefined
  return abs
}

/** 读一个插件包目录；不是包（没有 manifest）返回 undefined。 */
export function 读插件包(dir: string): PluginPackage | undefined {
  const 候选 = [join(dir, '.claude-plugin', 'plugin.json'), join(dir, 'plugin.json')]
  const manifestPath = 候选.find((p) => existsSync(p))
  if (manifestPath === undefined) return undefined
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (e) {
    throw new Error(`manifest 读不了/不是 JSON：${e instanceof Error ? e.message : String(e)}`)
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('manifest 必须是对象')
  const m = raw as Record<string, unknown>
  if (typeof m.name !== 'string' || m.name.trim() === '') throw new Error('manifest 缺 name')
  const warnings: string[] = []
  const mods: string[] = []
  const 收 = (rel: unknown): void => {
    if (typeof rel !== 'string' || rel.trim() === '') return
    const abs = 在包内(dir, rel)
    if (abs === undefined) { warnings.push(`mod 路径越界：${rel}`); return }
    if (!existsSync(abs) || !statSync(abs).isFile()) { warnings.push(`mod 文件不存在：${rel}`); return }
    if (!mods.includes(abs)) mods.push(abs)
  }
  if (Array.isArray(m.mods)) for (const x of m.mods) 收(x)
  // CC 形状：hooks/hooks.json 的 modules
  const hooksPath = join(dir, 'hooks', 'hooks.json')
  if (existsSync(hooksPath)) {
    try {
      const hooks = JSON.parse(readFileSync(hooksPath, 'utf8')) as { modules?: unknown }
      if (Array.isArray(hooks.modules)) for (const x of hooks.modules) 收(x)
    } catch (e) {
      warnings.push(`hooks.json 读不了：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const commands: string[] = []
  const commandsDir = join(dir, 'commands')
  try {
    if (existsSync(commandsDir)) {
      for (const f of readdirSync(commandsDir)) if (f.endsWith('.md')) commands.push(join(commandsDir, f))
    }
  } catch { /* 只登记；读不了就空 */ }
  return {
    name: m.name,
    ...(typeof m.version === 'string' ? { version: m.version } : {}),
    dir,
    mods,
    commands,
    warnings,
  }
}

/** 扫描 root 下一层的插件包目录（没有 manifest 的目录跳过）。 */
export function 发现插件包s(root: string): PackageScan {
  const packages: PluginPackage[] = []
  const bad: { dir: string; reason: string }[] = []
  let entries: string[]
  try {
    entries = readdirSync(root).sort()
  } catch {
    return { packages, bad }
  }
  for (const 名 of entries) {
    const dir = join(root, 名)
    try {
      if (!statSync(dir).isDirectory()) continue
      const pkg = 读插件包(dir)
      if (pkg !== undefined) packages.push(pkg)
    } catch (e) {
      bad.push({ dir, reason: e instanceof Error ? e.message : String(e) })
    }
  }
  return { packages, bad }
}
