/**
 * **插件包内 skills 来源**（`spec/mods-cc.md`「插件包内 skills」）。
 *
 * 与 `FileSystemSkillProvider` 的分工：那个扫「技能根」（项目/用户/`.claude`），
 * 这个扫**插件包**（`<configHome>/plugins/<pkg>/skills/**\/SKILL.md`）。
 * 两者都实现 `SkillProvider`，注册表与 `skill` 工具**完全不改**——这就是分层的目的。
 *
 * 三条边界（不假装）：
 * - **默认关**：开关是 `DALUO_PLUGIN_SKILLS`；关着时调用方根本不注册本 provider（零 IO、零行为变化）。
 * - **只读**：加载期只读 SKILL.md、替换 `${CLAUDE_PLUGIN_ROOT}` / `${WAVE_PLUGIN_ROOT}`，
 *   绝不执行脚本（不 import / 不 spawn / 不 eval 正文）。
 * - **包内**：插件根与 SKILL.md 都按 realpath 校验；越界软链跳过并点名，目录软链一律不跟随。
 */
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

import { SKILL_PLUGIN_MANIFEST_PATHS, 读插件包 } from '../mods/packages.ts'
import { 诊断单行 } from '../mods/diagnostics.ts'
import { parseSkillMd } from './fs-provider.ts'
import type {
  SkillCandidate,
  SkillDefinition,
  SkillLookupOptions,
  SkillProvider,
  SkillProviderObservation,
} from './provider.ts'

/** 开关名（`scripts/config-registry.ts` 登记同一份，闸双向穷尽校验）。 */
export const PLUGIN_SKILLS_ENV = 'DALUO_PLUGIN_SKILLS'

/** 单个 SKILL.md 上限（与命令 md 同一口径：262144 字节）。 */
export const PLUGIN_SKILL_MAX_BYTES = 262_144

/** 单次发现最多收多少条技能（跨全部插件包）。 */
export const PLUGIN_SKILL_MAX_SKILLS = 200

/** `skills/` 下的最大递归深度（防止病态目录把扫描拖死）。 */
export const PLUGIN_SKILL_MAX_DEPTH = 8

/** 单次发现最多遍历多少目录（含 skills 根；与「最多收 200 条技能」分开记账）。 */
export const PLUGIN_SKILL_MAX_DIRS = 300

/** `<configHome>/plugins` 下最多扫多少个条目（防十万个空包目录逐个 lstat/读 manifest）。 */
export const PLUGIN_SKILL_MAX_PACKAGES = 100

/** 技能正文/描述里认的两个根路径变量（CC / Wave 各一个）。 */
// 用拼接构造而不是字面量：本仓的工具名结构门会把单/双引号里的 `${大写常量}` 当成
// 「常量插值没生效」的静默 bug；这两个是**插件契约里的字面 token**，不是本仓常量。
const 根变量 = (名: string): string => '$' + '{' + 名 + '}'
export const PLUGIN_ROOT_TOKENS = [根变量('CLAUDE_PLUGIN_ROOT'), 根变量('WAVE_PLUGIN_ROOT')] as const

/**
 * **插件技能开关**（缺省关，与「装插件即悄悄改系统提示」相反）。
 *
 * 为什么默认关：插件里的 skill 会进每轮 system 的技能清单（name + description 都付 token），
 * 而且会改变模型的调用面。装一个插件是「装能力」，不是「改系统提示」——要开请显式开。
 *
 * 坏值 fail loud（与 `DALUO_SKILL_USER` / `DALUO_MEMORY` 同形状）：写 `abc` 若当关，
 * 用户会以为自己开了；若当开，则又悄悄改了系统提示。两种静默都不行。
 */
export function 插件技能开着(env: Record<string, string | undefined>): boolean {
  const raw = (env[PLUGIN_SKILLS_ENV] ?? '').trim().toLowerCase()
  if (raw === '' || raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false
  if (raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes') return true
  throw new Error(`${PLUGIN_SKILLS_ENV}=${raw} 不认识：写 1/0（true/false、on/off 也认；不设 = 关）`)
}

function 越界(相对: string): boolean {
  return 相对 === '..' || 相对.startsWith(`..${sep}`) || isAbsolute(相对)
}

/** 只替换两个根变量；不做任意模板展开（不做没有半毛钱读者的语法）。 */
export function 展开插件根(文本: string, 插件根: string): string {
  let out = 文本
  for (const token of PLUGIN_ROOT_TOKENS) out = out.split(token).join(插件根)
  return out
}

export interface PluginSkillProviderOptions {
  /**
   * `<configHome>/plugins`。**由载体算好传进来**：core 不猜用户目录
   * （与 `createModManager` / settings / 凭证同一条纪律）。
   */
  pluginsDir: string
  /** 诊断面（缺省 `console.warn`；不进模型上下文）。 */
  warn?: (message: string) => void
}

interface 技能定位 {
  /** 词法路径（用于读；symlink 在 get 时重新 realpath 校验）。 */
  mdPath: string
  /** 技能目录（resourceBase；词法路径，与 skills 树一致）。 */
  dir: string
  /** 插件包根的 realpath（路径变量展开用）。 */
  pkgRoot: string
  pkgName: string
  /** 包内相对路径（诊断点名用）。 */
  rel: string
}

function 单行(s: string, max = 240): string {
  // 控制字符（含 ESC）先压成空格：warn 会进 stderr/TUI，不能把终端序列原样写出去
  const t = s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

function 净化文本(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f]/g, ' ')
}

/** frontmatter 的别名/描述等也会进 listing：统一剥控制字符（只对插件来源做）。 */
function 净化元数据(
  metadata: Record<string, string | readonly string[]> | undefined,
): Record<string, string | readonly string[]> | undefined {
  if (metadata === undefined) return undefined
  const out: Record<string, string | readonly string[]> = {}
  for (const [k, v] of Object.entries(metadata)) {
    out[k] = typeof v === 'string' ? 净化文本(v) : v.map((x) => 净化文本(x))
  }
  return out
}

/**
 * 插件包来源。`list()` 每次重新扫盘（热重载/删除在下一次发现即生效），候选/正文分离；
 * `get()` 重新 realpath + 大小校验，先 list 再删文件也不会留下悬空技能。
 */
export class PluginSkillProvider implements SkillProvider {
  readonly name = 'plugin-skills'
  private readonly pluginsDir: string
  private readonly warn: (message: string) => void
  private readonly paths = new Map<string, 技能定位>()

  constructor(opts: PluginSkillProviderOptions) {
    this.pluginsDir = opts.pluginsDir
    const 原 = opts.warn ?? ((m: string) => console.warn(m))
    this.warn = (m) => 原(诊断单行(m))
  }

  async list(options: SkillLookupOptions): Promise<readonly SkillCandidate[] | SkillProviderObservation> {
    this.paths.clear()
    const out: SkillCandidate[] = []
    /**
     * 技能名 → 来源（包间按 manifest.name、包内按相对路径的**码点序** first-wins）。
     * 两个字段都留下：冲突时说得出「谁赢了、在哪」。
     */
    const seen = new Map<string, { source: string; rel: string }>()
    /** `complete:false` 只表示「发现面不完整」（读不了目录/manifest），单个坏文件只点名。 */
    let 发现不完整 = false
    let 中断 = false
    let 已报技能满 = false
    let 已报目录满 = false
    let 已访问目录 = 0

    const 记 = (message: string): void => this.warn(message)
    const 记不完整 = (message: string): void => {
      发现不完整 = true
      this.warn(message)
    }
    /** 真 Unicode 码点序（`<` 是 UTF-16 code unit；不用 localeCompare，跨机器 ICU 不同会让「谁赢」漂）。 */
    const 码点 = (a: string, b: string): number => {
      const A = Array.from(a)
      const B = Array.from(b)
      for (let i = 0; i < Math.min(A.length, B.length); i += 1) {
        const x = A[i]!.codePointAt(0)!
        const y = B[i]!.codePointAt(0)!
        if (x !== y) return x - y
      }
      return A.length - B.length
    }

    let 目录s: string[]
    try {
      目录s = (await readdir(this.pluginsDir)).sort(码点)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      this.warn(`插件技能目录读不了（按没有技能继续）：${单行(String(error))}`)
      return { candidates: [], complete: false }
    }
    if (目录s.length > PLUGIN_SKILL_MAX_PACKAGES) {
      记不完整(
        `plugins 目录条目数超过 ${PLUGIN_SKILL_MAX_PACKAGES}，只扫前 ${PLUGIN_SKILL_MAX_PACKAGES} 个：` +
          `${单行(目录s[PLUGIN_SKILL_MAX_PACKAGES] ?? '')}`,
      )
      目录s = 目录s.slice(0, PLUGIN_SKILL_MAX_PACKAGES)
    }

    interface 包定位 {
      目录名: string
      包目录: string
      包根: string
      name: string
    }
    const 包s: 包定位[] = []
    for (const 目录名 of 目录s) {
      if (options.signal?.aborted) {
        中断 = true
        break
      }
      const 包目录 = join(this.pluginsDir, 目录名)
      let 包状态
      try {
        包状态 = await lstat(包目录)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          记不完整(`插件包 ${单行(目录名)} 读不了（跳过）：${单行(String(error))}`)
        }
        continue
      }
      if (包状态.isSymbolicLink()) {
        // 目录软链不跟（避免逃逸与环）；但**不能静默**：开发期 ln -s 是最自然的装法
        记(`插件包 ${目录名} 是目录软链，不跟随（跳过）`)
        continue
      }
      if (!包状态.isDirectory()) continue
      let pkg
      try {
        // skills 发现面额外认 Wave manifest；mods 执行面仍走 PLUGIN_MANIFEST_PATHS
        pkg = 读插件包(包目录, { manifestPaths: SKILL_PLUGIN_MANIFEST_PATHS, 仅元数据: true })
      } catch (error) {
        记不完整(`插件包 ${目录名} 读不了（跳过）：${单行(error instanceof Error ? error.message : String(error))}`)
        continue
      }
      if (pkg === undefined) continue // 没有 manifest 的目录不算插件包
      let 包根: string
      try {
        包根 = await realpath(包目录)
      } catch (error) {
        记不完整(`插件包 ${目录名} 的 realpath 读不了（跳过）：${单行(String(error))}`)
        continue
      }
      包s.push({ 目录名, 包目录, 包根, name: pkg.name })
    }
    if (中断) return { candidates: out, complete: false }
    // 包间顺序按 **manifest.name**（spec 口径），目录名只做 tie-break
    包s.sort((a, b) => 码点(a.name, b.name) || 码点(a.目录名, b.目录名))

    for (const 包 of 包s) {
      if (options.signal?.aborted) {
        中断 = true
        break
      }
      const 技能根 = join(包.包目录, 'skills')
      let 技能根状态
      try {
        技能根状态 = await lstat(技能根)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          记不完整(`插件 ${包.name} 的 skills 读不了（跳过）：${单行(String(error))}`)
        }
        continue // 没有 skills/ 是常态（绝大多数插件只有 commands/hooks/mods）
      }
      if (技能根状态.isSymbolicLink()) {
        记(`插件 ${包.name} 的 skills 是目录软链，不跟随：${单行(技能根)}`)
        continue
      }
      if (!技能根状态.isDirectory()) continue

      const 文件s: { mdPath: string; realMd: string }[] = []
      const 走 = async (dir: string, depth: number): Promise<void> => {
        if (options.signal?.aborted) {
          中断 = true
          return
        }
        已访问目录 += 1
        if (已访问目录 > PLUGIN_SKILL_MAX_DIRS) {
          if (!已报目录满) {
            已报目录满 = true
            记不完整(
              `插件技能目录数超过 ${PLUGIN_SKILL_MAX_DIRS}，后续不再遍历：` +
                `${单行(relative(包.包目录, dir))}`,
            )
          }
          return
        }
        if (depth > PLUGIN_SKILL_MAX_DEPTH) {
          记(`插件 ${包.name} 的 ${单行(relative(包.包目录, dir))} 超过最大深度 ${PLUGIN_SKILL_MAX_DEPTH}（跳过）`)
          return
        }
        let entries
        try {
          entries = await readdir(dir, { withFileTypes: true })
        } catch (error) {
          记不完整(`插件 ${包.name} 的 ${单行(relative(包.包目录, dir))} 读不了（跳过）：${单行(String(error))}`)
          return
        }
        entries.sort((a, b) => 码点(a.name, b.name))
        for (const entry of entries) {
          if (options.signal?.aborted) {
            中断 = true
            return
          }
          const abs = join(dir, entry.name)
          if (entry.isSymbolicLink()) {
            // 先判名字再 realpath：任意名字的软链都做 realpath/stat 会被一个目录里的 N 个软链放大
            if (entry.name !== 'SKILL.md') continue
            let real: string
            try {
              real = await realpath(abs)
            } catch (error) {
              记(`插件 ${包.name} 的 ${单行(relative(包.包目录, abs))} 是坏软链（跳过）：${单行(String(error))}`)
              continue
            }
            if (越界(relative(包.包根, real))) {
              记(`插件 ${包.name} 的 ${单行(relative(包.包目录, abs))} 越界（realpath 不在插件包内，跳过）`)
              continue
            }
            let 目标
            try {
              目标 = await stat(real)
            } catch {
              记(`插件 ${包.name} 的 ${单行(relative(包.包目录, abs))} 读不了（跳过）`)
              continue
            }
            if (目标.isDirectory()) {
              // 目录软链一律不跟：包内软链目录也可能形成环，且没有真实插件依赖它
              记(`插件 ${包.name} 的 ${单行(relative(包.包目录, abs))} 是目录软链，不跟随（跳过）`)
              continue
            }
            if (entry.name === 'SKILL.md') 文件s.push({ mdPath: abs, realMd: real })
            continue
          }
          if (entry.isDirectory()) {
            if (entry.name === 'node_modules' || entry.name === '.git') continue
            await 走(abs, depth + 1)
            continue
          }
          if (entry.isFile() && entry.name === 'SKILL.md') {
            // 普通文件也要在 list 阶段 realpath：walk 后、stat/read 前可能被换成包外软链
            let real: string
            try {
              real = await realpath(abs)
            } catch (error) {
              记(`插件 ${包.name} 的 ${单行(relative(包.包目录, abs))} 读不了（跳过）：${单行(String(error))}`)
              continue
            }
            if (越界(relative(包.包根, real))) {
              记(`插件 ${包.name} 的 ${单行(relative(包.包目录, abs))} 越界（realpath 不在插件包内，跳过）`)
              continue
            }
            文件s.push({ mdPath: abs, realMd: real })
          }
        }
      }

      await 走(技能根, 0)
      if (中断) break

      // 包内顺序按**相对路径码点序**（不依赖 readdir 顺序）
      文件s.sort((a, b) => 码点(relative(包.包目录, a.mdPath), relative(包.包目录, b.mdPath)))
      for (const { mdPath, realMd } of 文件s) {
        if (out.length >= PLUGIN_SKILL_MAX_SKILLS) {
          if (!已报技能满) {
            已报技能满 = true
            记不完整(
              `插件技能数超过 ${PLUGIN_SKILL_MAX_SKILLS}，后续文件不再加载：` +
                `${单行(relative(包.包目录, mdPath))}`,
            )
          }
          break
        }
        // 单一形态是 `skills/<name>/SKILL.md`；`skills/SKILL.md` 没有独立的技能目录，
        // resourceBase 会退化成整个 skills/ —— 这不是一个技能，点名跳过。
        if (relative(技能根, mdPath) === 'SKILL.md') {
          记(`插件 ${包.name} 的 skills/SKILL.md 不是 <name>/SKILL.md 形状（跳过）`)
          continue
        }
        const rel = relative(包.包目录, mdPath)
        let 状态
        try {
          状态 = await stat(realMd)
        } catch (error) {
          记(`插件 ${包.name} 的 ${rel} 读不了（跳过）：${单行(String(error))}`)
          continue
        }
        if (!状态.isFile()) {
          记(`插件 ${包.name} 的 ${rel} 不是文件（跳过）`)
          continue
        }
        if (状态.nlink > 1) {
          // realpath 只能证明**路径**在包内，证明不了 inode 不是包外文件的硬链
          记(`插件 ${包.name} 的 ${rel} 是硬链接（nlink=${状态.nlink}，跳过：无法保证目标在包内）`)
          continue
        }
        if (状态.size > PLUGIN_SKILL_MAX_BYTES) {
          记(`插件 ${包.name} 的 ${rel} 过大（>${PLUGIN_SKILL_MAX_BYTES} 字节，跳过）`)
          continue
        }
        let content: string
        try {
          content = await readFile(realMd, 'utf8')
        } catch (error) {
          记(`插件 ${包.name} 的 ${rel} 读不了（跳过）：${单行(String(error))}`)
          continue
        }
        // stat 与 read 之间文件可能被换大（TOCTOU）：读完再按字节复检一次。
        if (Buffer.byteLength(content, 'utf8') > PLUGIN_SKILL_MAX_BYTES) {
          记(`插件 ${包.name} 的 ${rel} 过大（>${PLUGIN_SKILL_MAX_BYTES} 字节，跳过）`)
          continue
        }
        // 二进制（NUL）不是技能正文；避免把随机字节当 description 送进 listing
        if (content.includes('\u0000')) {
          记(`插件 ${包.name} 的 ${rel} 是二进制/NUL（跳过）`)
          continue
        }
        // 用技能目录名做回退（与 FileSystemSkillProvider 同一份解析）
        const parsed = parseSkillMd(content, basename(dirname(mdPath)))
        if (parsed === undefined) {
          记(`插件 ${包.name} 的 ${rel} 是空技能（没有 frontmatter 也没有正文，跳过）`)
          continue
        }
        // name 会进 listing/warn：与 manifest.name 同一道门（控制字符/超长拒绝）
        const 名 = parsed.name.trim()
        if (名 === '' || 名.length > 128 || /[\u0000-\u001f\u007f]/.test(名)) {
          记(`插件 ${包.name} 的 ${rel} 技能名非法（控制字符或超过 128 字符，跳过）`)
          continue
        }
        const source = `plugin:${包.name}`
        const 已有 = seen.get(名)
        if (已有 !== undefined) {
          if (已有.source === source) {
            记(`插件技能 "${parsed.name}" 在 ${source} 被忽略：同名技能已由同包的 ${已有.rel} 提供（本次是 ${rel}）`)
          } else {
            记(
              `插件技能 "${parsed.name}" 在 ${source}（${rel}）被忽略：同名技能已由 ` +
                `${已有.source}（${已有.rel}）提供`,
            )
          }
          continue
        }
        seen.set(名, { source, rel })
        this.paths.set(名, {
          mdPath,
          dir: dirname(mdPath),
          pkgRoot: 包.包根,
          pkgName: 包.name,
          rel,
        })
        out.push({
          name: 名,
          description: 展开插件根(净化文本(parsed.description), 包.包根),
          provider: this.name,
          source,
          resourceBase: dirname(mdPath),
          metadata: 净化元数据(parsed.metadata),
        })
      }
    }

    if (中断) return { candidates: out, complete: false }
    return 发现不完整 ? { candidates: out, complete: false } : out
  }

  async get(candidate: SkillCandidate, _options?: SkillLookupOptions): Promise<SkillDefinition | undefined> {
    const loc = this.paths.get(candidate.name)
    if (loc === undefined) return undefined
    let real: string
    try {
      real = await realpath(loc.mdPath)
    } catch {
      return undefined // 文件已被删/移动：不悬空
    }
    if (越界(relative(loc.pkgRoot, real))) {
      this.warn(`插件 ${loc.pkgName} 的 ${loc.rel} 在加载时越界（realpath 不在插件包内），已拒绝`)
      return undefined
    }
    let 状态
    try {
      状态 = await stat(real)
    } catch {
      return undefined
    }
    if (!状态.isFile()) return undefined
    if (状态.nlink > 1) {
      this.warn(`插件 ${loc.pkgName} 的 ${loc.rel} 是硬链接（nlink=${状态.nlink}），已拒绝`)
      return undefined
    }
    if (状态.size > PLUGIN_SKILL_MAX_BYTES) {
      this.warn(`插件 ${loc.pkgName} 的 ${loc.rel} 过大（>${PLUGIN_SKILL_MAX_BYTES} 字节），已拒绝`)
      return undefined
    }
    let content: string
    try {
      content = await readFile(real, 'utf8')
    } catch {
      return undefined
    }
    if (Buffer.byteLength(content, 'utf8') > PLUGIN_SKILL_MAX_BYTES) {
      this.warn(`插件 ${loc.pkgName} 的 ${loc.rel} 过大（>${PLUGIN_SKILL_MAX_BYTES} 字节），已拒绝`)
      return undefined
    }
    const parsed = parseSkillMd(content, candidate.name)
    if (parsed === undefined) return undefined
    return {
      ...candidate,
      description: 展开插件根(净化文本(parsed.description), loc.pkgRoot),
      content: 展开插件根(parsed.body, loc.pkgRoot),
      resourceBase: loc.dir,
    }
  }
}
