/**
 * **插件包发现/manifest 解析**（`spec/mods.md` 决策 5‴）。
 *
 * 插件是安装/分发单位；mod 是包内能力。manifest 按优先序认三种：
 * - `.claude-plugin/plugin.json`（Claude Code 形状，优先）
 * - `.wave-plugin/plugin.json`（Wave 形状；与 CC 同形，只是目录名不同）
 * - `plugin.json`（大罗最小形状）
 *
 * 声明面：`mods`（相对路径数组）与 `hooks/hooks.json` 的 `modules`（CC 形状）。
 * 只解析**路径**，不加载代码；加载仍由 loader 的沙箱负责。
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

/**
 * **mods 执行面**的 manifest 候选（按优先序）：CC 形状与大罗最小形状。
 *
 * **Wave manifest 故意不在这里**：`读插件包` 同时是 mods loader 的入口，而 mods 会执行
 * `hooks.json modules` / classic shell hooks。让 Wave 包仅仅因为「本轮要读它的 skills」就变成
 * 可执行 mods 包，等于给一条默认开、不可关的代码执行路径——本轮只做 skills，不扩这个面。
 */
export const PLUGIN_MANIFEST_PATHS = ['.claude-plugin/plugin.json', 'plugin.json'] as const

/**
 * **skills 发现面**的 manifest 候选：在 mods 两种之外再认 Wave 形状。
 * 只给 `PluginSkillProvider` 用；mods loader 仍走 `PLUGIN_MANIFEST_PATHS`。
 */
export const SKILL_PLUGIN_MANIFEST_PATHS = [
  '.claude-plugin/plugin.json',
  '.wave-plugin/plugin.json',
  'plugin.json',
] as const

/** 声明式组件（skills/agents/MCP）共用的 manifest 候选：CC + Wave + 大罗。 */
export const COMPONENT_PLUGIN_MANIFEST_PATHS = SKILL_PLUGIN_MANIFEST_PATHS

/** 声明式组件（agents/MCP）单次最多扫的插件包数；防十万空包逐个读 manifest。 */
export const PLUGIN_COMPONENT_MAX_PACKAGES = 100

export interface PluginPackage {
  /** 包名（manifest.name；也用作 mod id 前缀）。 */
  readonly name: string
  readonly version?: string
  /** 命中的 manifest 形状：MCP 同名优先级按它分流（CC/Wave 相反）。 */
  readonly manifestKind: 'cc' | 'wave' | 'daluo'
  readonly dir: string
  /** mod 模块的绝对路径。 */
  readonly mods: readonly string[]
  /** CC 社区写法：`hooks/hooks.json` 的 `modules`（走 CC 桥，不走自有 vm 沙箱）。 */
  readonly community: readonly string[]
  /** classic shell hooks（hooks.json 的 `hooks`，type=command）。 */
  readonly shellHooks: readonly { 事件: string; 命令: string; 超时秒?: number; asyncRewake?: boolean }[]
  /** 声明的命令 md（绝对路径；本版不加载，只登记）。 */
  readonly commands: readonly string[]
  /** `agents/` 下递归的 `.md`（绝对路径；已过包内 realpath/普通文件/64KB/硬链门）。 */
  readonly agents: readonly string[]
  /** `.mcp.json` 里的 server 对象（包裹/扁平都已归一；坏 JSON 进 warnings）。 */
  readonly mcpJsonServers?: Readonly<Record<string, unknown>>
  /** manifest 内联 `mcpServers` 对象；非对象进 warnings。 */
  readonly mcpServers?: Readonly<Record<string, unknown>>
  /**
   * manifest 是否**真的声明过** mods/modules（哪怕全部无效）。
   * 有声明但有效项为 0 时**不能**回退去扫包根全部源码——那等于「显式声明」形同虚设。
   */
  readonly declared: boolean
  /** 诊断：被跳过的声明（越界路径/缺文件等）。 */
  readonly warnings: readonly string[]
}

export interface PackageScan {
  readonly packages: readonly PluginPackage[]
  readonly bad: readonly { dir: string; reason: string }[]
}

function 越界(相对: string): boolean {
  // `..foo` 是包内的合法文件名：只认 `..` 本身或 `../` 前缀
  return 相对 === '..' || 相对.startsWith(`..${sep}`) || isAbsolute(相对)
}

function 在包内(dir: string, rel: string): string | undefined {
  if (isAbsolute(rel)) return undefined
  const abs = resolve(dir, rel)
  if (越界(relative(dir, abs))) return undefined
  /**
   * **symlink 逃逸**（对抗验收 P1）：词法上在包内不代表真实路径在包内——
   * `mods/link.ts -> /etc/passwd` 词法通过、`statSync` 也通过，加载的就是包外文件。
   * 存在就按 realpath 再判一次；不存在交给调用方报「文件不存在」。
   */
  if (!existsSync(abs)) return abs
  try {
    const 真包 = realpathSync(dir)
    const 真 = realpathSync(abs)
    if (越界(relative(真包, 真))) return undefined
  } catch {
    return undefined
  }
  return abs
}

/** manifest / hooks.json 的读取上限（与 SKILL.md 同口径；防巨型 JSON 与 FIFO 阻塞）。 */
const 包内文本上限 = 262_144

/**
 * 读一个**普通文件**并限大小。
 *
 * 为什么不用裸 `readFileSync`：manifest/hooks.json 来自不可信插件包。
 * - FIFO/设备文件在无写端时会让 `readFileSync` **永久阻塞**；
 * - 巨型文件会直接把内存吃掉。
 * `statSync` 对 FIFO 返回 `isFile() === false`（不会阻塞），先判形状再判大小。
 */
function 读受限文本(path: string, 上限 = 包内文本上限): string {
  const st = statSync(path)
  if (!st.isFile()) throw new Error('不是普通文件（FIFO/设备/目录不接受）')
  if (st.size > 上限) throw new Error(`文件过大（>${上限} 字节）`)
  return readFileSync(path, 'utf8')
}

/**
 * 读一个插件包目录；不是包（没有 manifest）返回 undefined。
 *
 * `manifestPaths` 缺省是 **mods 执行面**的候选；skills 发现面显式传
 * `SKILL_PLUGIN_MANIFEST_PATHS`（多认 Wave）。两件事不能共用一张表——那会把
 * 「读技能」悄悄升级成「执行 hooks」。
 *
 * `仅元数据`：skills 面只需要 `name/version/dir`，不要读 hooks/commands/mods。
 * 否则一个 Wave-only 包的 `hooks/hooks.json` 仍会被 skills 路径打开（本次对抗测试
 * 实测 FIFO 可冻住进程）。mods 面缺省 false，行为不变。
 */
export function 读插件包(
  dir: string,
  opts: { manifestPaths?: readonly string[]; 仅元数据?: boolean } = {},
): PluginPackage | undefined {
  const 候选 = (opts.manifestPaths ?? PLUGIN_MANIFEST_PATHS).map((p) => join(dir, p))
  const manifestPath = 候选.find((p) => existsSync(p))
  if (manifestPath === undefined) return undefined
  // manifest 也可能是软链：词法在包内不代表真实路径在包内（与 mod/commands 同一道门）
  if (在包内(dir, relative(dir, manifestPath)) === undefined) throw new Error('manifest 越界（软链指向包外）')
  let raw: unknown
  try {
    raw = JSON.parse(读受限文本(manifestPath))
  } catch (e) {
    throw new Error(`manifest 读不了/不是 JSON：${e instanceof Error ? e.message : String(e)}`)
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('manifest 必须是对象')
  const m = raw as Record<string, unknown>
  if (typeof m.name !== 'string' || m.name.trim() === '') throw new Error('manifest 缺 name')
  // name 会进 source / 诊断行：控制字符（含换行）会把一条日志伪造成多条；超长只配当噪音
  const 包名 = m.name.trim()
  if (包名.length > 128 || /[\u0000-\u001f\u007f]/.test(包名)) {
    throw new Error('manifest name 非法（含控制字符或超过 128 字符）')
  }
  if (opts.仅元数据 === true) {
    // skills 发现面：只交元数据，不碰 hooks/commands/mods（它们可能含 FIFO/巨型文件）
    return {
      name: 包名,
      ...(typeof m.version === 'string' ? { version: m.version } : {}),
      manifestKind: manifestPath.includes('.wave-plugin') ? 'wave' : manifestPath.includes('.claude-plugin') ? 'cc' : 'daluo',
      dir,
      mods: [],
      community: [],
      shellHooks: [],
      commands: [],
      agents: [],
      declared: false,
      warnings: [],
    }
  }
  const warnings: string[] = []
  const mods: string[] = []
  const community: string[] = []
  const 收 = (rel: unknown, 目标: string[] = mods, 基准: string = dir): void => {
    if (typeof rel !== 'string' || rel.trim() === '') return
    // hooks.json 的 modules 相对 `hooks/` 解析；manifest 的 mods 相对包根
    const abs = 在包内(基准, rel)
    if (abs === undefined) { warnings.push(`mod 路径越界：${rel}`); return }
    if (!existsSync(abs) || !statSync(abs).isFile()) { warnings.push(`mod 文件不存在：${rel}`); return }
    if (!目标.includes(abs)) 目标.push(abs)
  }
  let declared = Object.prototype.hasOwnProperty.call(m, 'mods')
  if (Array.isArray(m.mods)) for (const x of m.mods) 收(x)
  // CC 形状：hooks/hooks.json 的 modules + classic shell hooks
  const shellHooks: { 事件: string; 命令: string; 超时秒?: number; asyncRewake?: boolean }[] = []
  const hooksPath = join(dir, 'hooks', 'hooks.json')
  if (existsSync(hooksPath)) {
    try {
      // 与 manifest 同一套门：必须在包内（hooks.json 也能是越界软链）+ 普通文件 + 大小上限
      if (在包内(dir, relative(dir, hooksPath)) === undefined) throw new Error('hooks.json 越界（软链指向包外）')
      const hooks = JSON.parse(读受限文本(hooksPath)) as { modules?: unknown; hooks?: unknown }
      if (Array.isArray(hooks.modules)) {
        declared = true
        for (const x of hooks.modules) 收(x, community, join(dir, 'hooks'))
      }
      if (typeof hooks.hooks === 'object' && hooks.hooks !== null && !Array.isArray(hooks.hooks)) {
        for (const [事件, 条s] of Object.entries(hooks.hooks as Record<string, unknown>)) {
          if (!Array.isArray(条s)) continue
          for (const 组 of 条s) {
            const 内 = (组 as { hooks?: unknown }).hooks
            if (!Array.isArray(内)) continue
            for (const h of 内) {
              const r = (h ?? {}) as Record<string, unknown>
              if (r.type !== 'command' || typeof r.command !== 'string' || r.command.trim() === '' || r.command.length > 8192) continue
              shellHooks.push({
                事件,
                命令: r.command,
                ...(typeof r.timeout === 'number' && Number.isFinite(r.timeout) ? { 超时秒: Math.max(1, Math.min(120, r.timeout)) } : {}),
                ...(r.asyncRewake === true ? { asyncRewake: true } : {}),
              })
            }
          }
        }
      }
    } catch (e) {
      warnings.push(`hooks.json 读不了：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const commands: string[] = []
  const commandsDir = join(dir, 'commands')
  try {
    if (existsSync(commandsDir)) {
      for (const f of readdirSync(commandsDir)) {
        if (!/\.md$/i.test(f)) continue
        // 与 mod 路径同一套门：词法 + realpath（commands/x.md 也能是 symlink）
        const abs = 在包内(dir, relative(dir, join(commandsDir, f)))
        if (abs === undefined) { warnings.push(`命令路径越界：${f}`); continue }
        try {
          // 与 $.fs 读口径对齐：命令 md 不该无限大
          const st = statSync(abs)
          if (!st.isFile()) { warnings.push(`命令文件不是普通文件：${f}`); continue }
          if (st.size > 262_144) { warnings.push(`命令文件过大（>262144 字节）：${f}`); continue }
        } catch {
          warnings.push(`命令文件读不了：${f}`)
          continue
        }
        commands.push(abs)
      }
    }
  } catch { /* 只登记；读不了就空 */ }

  /**
   * 插件 agents：`agents/` 下递归的 `.md`；与 skills 同一套安全门。
   * 这里只登记**绝对路径**，命名空间与 frontmatter 映射在 `agent/plugin-agents.ts`。
   */
  const agents: string[] = []
  let agentCount = 0
  const 收Agent = (abs: string, rel: string): void => {
    if (agentCount >= 200) return
    try {
      const st = statSync(abs)
      if (!st.isFile()) { warnings.push(`agent 不是普通文件：${rel}`); return }
      if (st.nlink > 1) { warnings.push(`agent 是硬链接：${rel}`); return }
      if (st.size > 64 * 1024) { warnings.push(`agent 过大（>64KB）：${rel}`); return }
      agentCount += 1
      agents.push(abs)
    } catch {
      warnings.push(`agent 读不了：${rel}`)
    }
  }
  const 走Agents = (dirPath: string, depth: number): void => {
    if (depth > 8 || agentCount >= 200) return
    let entries
    try {
      entries = readdirSync(dirPath, { withFileTypes: true })
    } catch {
      warnings.push(`agents 目录读不了：${relative(dir, dirPath)}`)
      return
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (entry.isSymbolicLink()) {
        warnings.push(`agent 软链不跟随（越界风险）：${relative(dir, join(dirPath, entry.name))}`)
        continue
      }
      const abs = join(dirPath, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue
        走Agents(abs, depth + 1)
        continue
      }
      if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue
      const 收 = 在包内(dir, relative(dir, abs))
      if (收 === undefined) { warnings.push(`agent 路径越界：${relative(dir, abs)}`); continue }
      收Agent(收, relative(dir, 收))
    }
  }
  const agentsDir = join(dir, 'agents')
  try {
    const st = lstatSync(agentsDir)
    if (st.isSymbolicLink()) warnings.push('agents 目录是软链，不跟随')
    else if (st.isDirectory()) 走Agents(agentsDir, 0)
  } catch { /* 没有 agents/ 是常态 */ }

  /** 插件 MCP：`.mcp.json` + manifest 内联对象；只读 JSON，不连接。 */
  let mcpJsonServers: Record<string, unknown> | undefined
  const mcpJsonPath = join(dir, '.mcp.json')
  if (existsSync(mcpJsonPath)) {
    try {
      if (在包内(dir, relative(dir, mcpJsonPath)) === undefined) throw new Error('.mcp.json 越界（软链指向包外）')
      const parsed: unknown = JSON.parse(读受限文本(mcpJsonPath))
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('.mcp.json 必须是对象')
      const wrapped = (parsed as Record<string, unknown>).mcpServers
      const servers = typeof wrapped === 'object' && wrapped !== null && !Array.isArray(wrapped)
        ? wrapped as Record<string, unknown>
        : parsed as Record<string, unknown>
      mcpJsonServers = servers
    } catch (e) {
      warnings.push(`.mcp.json 读不了：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  let mcpServers: Record<string, unknown> | undefined
  if (m.mcpServers !== undefined) {
    if (typeof m.mcpServers === 'object' && m.mcpServers !== null && !Array.isArray(m.mcpServers)) {
      mcpServers = m.mcpServers as Record<string, unknown>
    } else {
      warnings.push('manifest mcpServers 只支持对象形态（string/array 不支持）')
    }
  }

  return {
    name: 包名,
    ...(typeof m.version === 'string' ? { version: m.version } : {}),
    manifestKind: manifestPath.includes('.wave-plugin') ? 'wave' : manifestPath.includes('.claude-plugin') ? 'cc' : 'daluo',
    dir,
    mods,
    community,
    shellHooks,
    commands,
    agents,
    ...(mcpJsonServers === undefined ? {} : { mcpJsonServers }),
    ...(mcpServers === undefined ? {} : { mcpServers }),
    declared,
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
