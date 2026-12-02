/**
 * 内置技能来源（`spec/builtin-skills.md` §1）：技能**正文随包发布**，不需要用户在项目里放 SKILL.md。
 *
 * 为什么实现成 provider 而不是特判在工具层：`spec/skill.md` 的分层就是「来源可插拔」——
 * 内置只是第三种来源（fs / plugin 之后的第三种），工具层与注册表都不知道它存在。
 *
 * **注册顺序在本模块之外**：装配方把它**最后**注册，于是项目 / 用户 / `.claude` / 插件的同名技能
 * 永远先胜（first-wins）。内置是最低优先，这是刻意的——产品自带的技能不该盖掉用户自己写的。
 */
import { parseSkillMd } from './fs-provider.ts'
import type { SkillCandidate, SkillDefinition, SkillLookupOptions, SkillProvider } from './provider.ts'

/** 一条内置技能：完整 SKILL.md（含 frontmatter）+ 可选资源目录。 */
export interface BundledSkillSource {
  /** 目录名（SKILL.md 里没写 `name` 时的回退名）。 */
  readonly name: string
  /** 完整 SKILL.md 正文（frontmatter 在头部，与文件形态逐字一致）。 */
  readonly skillMd: string
  /**
   * 技能目录绝对路径：正文里的 `${DALUO_SKILL_DIR}` 会替换成它（有随包示例/脚本时才给）。
   * 没有资源目录的技能不给——不编一个不存在的路径。
   */
  readonly dir?: string
}

export interface BundledSkillProviderOptions {
  /** 覆盖内置表（测试与「产品子集」装配用）；缺省用 `BUNDLED_SKILLS`。 */
  sources?: readonly BundledSkillSource[]
  /** warn 出口（缺省 `console.warn`）；坏条目不静默。 */
  warn?: (message: string) => void
}

/**
 * 产品自带的技能表。
 *
 * 现在是**空表**：内置 `code-review` 的正文与它的钩子一起落（见任务 `code-review`），
 * 这里不先塞一份占位正文——那会让「内置了什么」在测试里变成假绿。
 */
export const BUNDLED_SKILLS: readonly BundledSkillSource[] = []

/**
 * `DALUO_BUILTIN_SKILLS` 的取值口径：不设 / `1`/`true`/`on`/`yes` = 开；`0`/`false`/`off`/`no` = 关；
 * 其它 **fail loud**（与 `spec/builtin-skills.md` 的边界一致：坏值不退化成「当没设」）。
 */
export function 内置技能开着(env: Record<string, string | undefined>): boolean {
  const raw = env.DALUO_BUILTIN_SKILLS?.trim().toLowerCase()
  if (raw === undefined || raw === '') return true
  if (['1', 'true', 'on', 'yes'].includes(raw)) return true
  if (['0', 'false', 'off', 'no'].includes(raw)) return false
  throw new Error(`DALUO_BUILTIN_SKILLS 取值非法：'${raw}'（合法：1/true/on/yes 或 0/false/off/no）`)
}

export class BundledSkillProvider implements SkillProvider {
  readonly name = 'bundled'
  private readonly entries = new Map<string, { candidate: SkillCandidate; body: string }>()
  private readonly warn: (message: string) => void

  constructor(opts: BundledSkillProviderOptions = {}) {
    this.warn = opts.warn ?? ((m) => console.warn(m))
    for (const src of opts.sources ?? BUNDLED_SKILLS) {
      const parsed = parseSkillMd(src.skillMd, src.name)
      if (parsed === undefined) {
        this.warn(`内置技能 '${src.name}' 的 SKILL.md 无法解析（缺正文或 frontmatter 坏了）——已跳过`)
        continue
      }
      if (this.entries.has(parsed.name)) {
        // 表是常量，重复名只可能是装配错误：第一个胜，第二个点名（同 registry 的 first-wins 口径）。
        this.warn(`内置技能名 '${parsed.name}' 重复——保留先出现的那条`)
        continue
      }
      this.entries.set(parsed.name, {
        candidate: {
          name: parsed.name,
          description: parsed.description,
          provider: this.name,
          source: 'bundled',
          ...(src.dir !== undefined ? { resourceBase: src.dir } : {}),
          metadata: parsed.metadata,
        },
        body: parsed.body,
      })
    }
  }

  async list(_options: SkillLookupOptions): Promise<readonly SkillCandidate[]> {
    // 内置表与工作区无关（随包发布），cwd 不参与发现。
    return [...this.entries.values()].map((e) => e.candidate)
  }

  async get(candidate: SkillCandidate): Promise<SkillDefinition | undefined> {
    const entry = this.entries.get(candidate.name)
    if (entry === undefined) return undefined
    return { ...entry.candidate, content: entry.body }
  }
}
