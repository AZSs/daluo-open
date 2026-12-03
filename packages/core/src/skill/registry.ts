/**
 * Skill 注册表（spec/skill.md）：合并多 provider 的候选，解析唯一胜出者，按需加载正文。
 *
 * 对齐 dsh `SkillRegistry` 的核心语义：
 * - **多 provider merge**：同层内 **first-wins**（注册顺序 = 优先级；先注册者胜），
 *   冲突 warn 不静默。取 first-wins 而非 sirius 的 last-wins——readdir 顺序不定时,
 *   last-wins 不可预测；注册顺序是**显式**的。
 * - **候选/正文分离 + 懒加载**：`list()` 合并候选不读正文；`get(name)` 才委托原 provider 加载
 *   ——listing 不必读全部 SKILL.md。
 * - **provider 失败隔离**：单 provider 抛错只 warn 并跳过，不炸整次发现（对齐 dsh
 *   `skill provider "X" skipped: ...`）。
 * - **候选归属校验**：provider 返回的候选 provider 字段必须等于自己的名字（防串）。
 */
import { BundledSkillProvider } from './bundled-provider.ts'
import { skillDeclarationsOf, 别名表Of } from './provider.ts'
import { 诊断单行 } from '../mods/diagnostics.ts'
import type {
  SkillCandidate,
  SkillDefinition,
  SkillLookupOptions,
  SkillProvider,
  SkillProviderObservation,
} from './provider.ts'

function isObservation(v: readonly SkillCandidate[] | SkillProviderObservation): v is SkillProviderObservation {
  return !Array.isArray(v)
}

export class SkillRegistry {
  private readonly providers: SkillProvider[] = []
  private readonly candidates = new Map<string, SkillCandidate>()
  private readonly byName = new Map<string, SkillProvider>()
  /**
   * **别名 → 正名**（`K-01`）。别名来自 frontmatter 的 `aliases`，在 `list()` 时重建。
   *
   * 冲突处置（都出声，不静默）：①别名是**某个真技能名** ⇒ 别名不生效（真名优先，否则
   * `skill(x)` 会指到另一个技能）；②两个技能抢同一个别名 ⇒ 先列出者胜（与 first-wins 同口径）。
   */
  private readonly aliasToName = new Map<string, string>()
  private lastOptions: SkillLookupOptions | undefined
  private readonly warn: (message: string) => void

  constructor(opts: { warn?: (message: string) => void } = {}) {
    const 原 = opts.warn ?? ((m: string) => console.warn(m))
    this.warn = (m) => 原(诊断单行(m))
  }

  /** 注册 provider（顺序即优先级：先注册者胜）。重名 → 抛（配置错误应响）。 */
  registerProvider(provider: SkillProvider): void {
    if (this.providers.some((p) => p.name === provider.name)) {
      throw new Error(`SkillRegistry: provider '${provider.name}' 已注册`)
    }
    this.providers.push(provider)
  }

  /** 已注册的来源名（注册顺序）。诊断与装配判据用——看不到「装了哪些来源」，漏装就只能靠现象猜。 */
  providerNames(): readonly string[] {
    return this.providers.map((p) => p.name)
  }

  /**
   * 合并全部 provider 的候选（first-wins）。单 provider 失败 → warn 跳过（隔离）。
   * 结果按 name 排序——listing 输出稳定，不随 provider/readdir 顺序漂。
   */
  async list(options: SkillLookupOptions): Promise<SkillCandidate[]> {
    this.lastOptions = options
    const merged = new Map<string, SkillCandidate>()
    /** 发现不完整的 provider（`complete:false`）：候选照用，但**必须出声**（静默变短是缺陷）。 */
    const 不完整: string[] = []
    for (const provider of this.providers) {
      let result: readonly SkillCandidate[] | SkillProviderObservation
      try {
        result = await provider.list(options)
      } catch (error) {
        this.warn(`skill provider "${provider.name}" skipped: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      const candidates = isObservation(result) ? result.candidates : result
      if (isObservation(result) && !result.complete) 不完整.push(provider.name)
      // **信任盖章**：只认注册表自己认得的 provider 实例（`instanceof`），不认 `source` 字符串。
      const 可盖章 = provider instanceof BundledSkillProvider
      for (const c of candidates) {
        if (c.provider !== provider.name) {
          this.warn(`skill "${c.name}" 的 provider 字段 "${c.provider}" 与来源 "${provider.name}" 不符，已跳过`)
          continue
        }
        const 已有 = merged.get(c.name)
        if (已有 !== undefined) {
          // 点名**胜出者**：只说「更高优先级」等于让人猜是项目技能还是另一个 provider
          this.warn(`skill "${c.name}" from ${c.source} 被忽略：同名技能已由 ${已有.source} 提供`)
          continue
        }
        merged.set(c.name, 可盖章 ? { ...c, trustedBundled: true } : c)
      }
    }
    if (不完整.length > 0) {
      this.warn(
        `技能发现不完整（provider: ${不完整.join(', ')}）——部分发现源/根不可读，已跳过失败项、其余照常列出；` +
          `这次列出的技能可能不全`,
      )
    }
    this.candidates.clear()
    this.byName.clear()
    this.aliasToName.clear()
    for (const [name, c] of merged) {
      this.candidates.set(name, c)
      this.byName.set(name, this.providers.find((p) => p.name === c.provider)!)
    }
    /**
     * **声明面里有「本版不生效」的项时，给人一次出声**（第一轮审查 P1-4）：
     * `hooks` 不执行、`disallowed-tools` 不由 policy 强制——这两条如果只写在模型上下文里，
     * 配置者（写 SKILL.md 的人）永远不会知道自己的声明是 no-op。
     */
    for (const [name, c] of merged) {
      const 声明 = skillDeclarationsOf(c.metadata, name)
      if (声明.hooks.length > 0) {
        this.warn(`skill "${name}" 声明了 hooks（${声明.hooks.join('、')}）——本版不执行（只解析与告知）`)
      }
      if (声明.disallowedTools.length > 0) {
        this.warn(`skill "${name}" 声明了 disallowed-tools（${声明.disallowedTools.join('、')}）——本版不由 policy 强制（只是模型可见的约束）`)
      }
    }
    /**
     * **别名表**：唯一实现在 `provider.ts` 的 `别名表Of`（档收窄 `narrowSkills` 也用它）。
     * 口径：真名优先、字典序在前者胜（确定性，不依赖 readdir/provider 顺序）。
     *
     * **冲突要出声**（用户配置写错了得知道）：`别名表Of` 内部只返回「胜出的那些」，
     * 所以这里再扫一遍全部声明，把被裁掉的逐条 warn 出来。
     */
    const 胜出 = 别名表Of([...merged.values()])
    for (const [别名, 正名] of 胜出) this.aliasToName.set(别名, 正名)
    for (const c of [...merged.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      for (const 别名 of skillDeclarationsOf(c.metadata, c.name).aliases) {
        if (胜出.get(别名) === c.name) continue
        if (merged.has(别名)) {
          this.warn(`skill "${c.name}" 的别名 "${别名}" 与一个真实技能同名，别名忽略（用真名调用）`)
        } else {
          const 胜者 = 胜出.get(别名)
          this.warn(`skill "${c.name}" 的别名 "${别名}" 已被 "${胜者 ?? '另一个技能'}" 占用，忽略`)
        }
      }
    }
    return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  /**
   * 加载技能正文（阶段二）。未 `list()` 过的名字 → undefined（须先发现）。
   * provider 加载失败 → warn + undefined（不炸调用方）。
   */
  async get(name: string, options?: SkillLookupOptions): Promise<SkillDefinition | undefined> {
    const 正名 = this.resolveName(name)
    const candidate = this.candidates.get(正名)
    const provider = this.byName.get(正名)
    if (!candidate || !provider) return undefined
    const opts = options ?? this.lastOptions
    if (!opts) return undefined
    try {
      const def = await provider.get(candidate, opts)
      // 盖章跟着定义走：调用方据 `trustedBundled` 决定要不要执行代码钩子。
      if (def !== undefined && provider instanceof BundledSkillProvider) return { ...def, trustedBundled: true }
      return def
    } catch (error) {
      this.warn(`skill "${name}" 加载失败: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /** 已知候选名（供行为指引/工具 description 列出可用技能）。 */
  names(): string[] {
    return [...this.candidates.keys()].sort((a, b) => a.localeCompare(b))
  }

  /** **别名 → 正名**（`K-01`）：不是别名就原样返回（含「压根不存在」）。 */
  resolveName(name: string): string {
    return this.aliasToName.get(name) ?? name
  }

  /** 这个正名有哪些别名（listing/description 展示用；无则空数组）。 */
  aliasesOf(name: string): string[] {
    return [...this.aliasToName.entries()].filter(([, 正]) => 正 === name).map(([别名]) => 别名).sort()
  }
}
