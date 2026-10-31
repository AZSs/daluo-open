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
  private lastOptions: SkillLookupOptions | undefined
  private readonly warn: (message: string) => void

  constructor(opts: { warn?: (message: string) => void } = {}) {
    this.warn = opts.warn ?? ((m) => console.warn(m))
  }

  /** 注册 provider（顺序即优先级：先注册者胜）。重名 → 抛（配置错误应响）。 */
  registerProvider(provider: SkillProvider): void {
    if (this.providers.some((p) => p.name === provider.name)) {
      throw new Error(`SkillRegistry: provider '${provider.name}' 已注册`)
    }
    this.providers.push(provider)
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
      for (const c of candidates) {
        if (c.provider !== provider.name) {
          this.warn(`skill "${c.name}" 的 provider 字段 "${c.provider}" 与来源 "${provider.name}" 不符，已跳过`)
          continue
        }
        if (merged.has(c.name)) {
          this.warn(`skill "${c.name}" from ${c.source} 被忽略：同名技能已由更高优先级来源提供`)
          continue
        }
        merged.set(c.name, c)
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
    for (const [name, c] of merged) {
      this.candidates.set(name, c)
      this.byName.set(name, this.providers.find((p) => p.name === c.provider)!)
    }
    return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  /**
   * 加载技能正文（阶段二）。未 `list()` 过的名字 → undefined（须先发现）。
   * provider 加载失败 → warn + undefined（不炸调用方）。
   */
  async get(name: string, options?: SkillLookupOptions): Promise<SkillDefinition | undefined> {
    const candidate = this.candidates.get(name)
    const provider = this.byName.get(name)
    if (!candidate || !provider) return undefined
    const opts = options ?? this.lastOptions
    if (!opts) return undefined
    try {
      return await provider.get(candidate, opts)
    } catch (error) {
      this.warn(`skill "${name}" 加载失败: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /** 已知候选名（供行为指引/工具 description 列出可用技能）。 */
  names(): string[] {
    return [...this.candidates.keys()].sort((a, b) => a.localeCompare(b))
  }
}
