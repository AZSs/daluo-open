/**
 * Skill Provider 契约（spec/skill.md）：技能来源的**可插拔缝**。
 *
 * 为什么单独一层（对齐 dsh 的 `dsh-skill` Service Definition 角色）：
 * 技能来源不止文件系统一种——dsh 有 `skill-filesystem`（目录）与 `skill-badge`（打包内置）；
 * claudecode 有 `loadSkillsDir.ts`（目录）与 `mcpSkillBuilders.ts`（MCP）。把「来源」抽象成
 * 契约后，加新来源只需实现接口 + 注册，**工具层不必改**。
 *
 * 核心是**候选与正文分离**（dsh 的 `SkillCandidate` vs `SkillDefinition`）：
 * `list()` 只给候选（name + description + 定位信息），`get()` 才加载正文——
 * 这是注册表层的两阶段，与「目录进上下文、正文按需加载」的工具层两阶段呼应，
 * 使 listing 不必读全部 SKILL.md 正文。
 */

/** 技能的来源标签（用于装配优先级与调试；provider 可自定义字符串）。 */
export type SkillSource = string

/** 技能候选（阶段一：listing 用；不含正文）。 */
export interface SkillCandidate {
  name: string
  description: string
  /** 拥有该技能正文的 provider 名（注册表校验/回查用）。 */
  provider: string
  /** 来源标签（如 `project`/`user`/`bundled`）。 */
  source: SkillSource
  /** 附带资源的基准目录——正文里相对路径的落点（模型据此读脚本/模板）。 */
  resourceBase?: string
  /**
   * frontmatter 的原样内容（R17）：标量是 `string`、列表是 `string[]`，块标量已折叠成一行/多行。
   * 有它是为了让"解析列表"这件事**有读者**——产品/工具层可以按它过滤或展示
   * （`spec/skills-portability.md` 的自律：不做没有读者的解析分支）。
   */
  metadata?: Readonly<Record<string, string | readonly string[]>>
}

/** 技能定义（阶段二：加载后的完整正文）。 */
export interface SkillDefinition extends SkillCandidate {
  /** SKILL.md 正文（frontmatter 之后）。 */
  content: string
}

/** 查询上下文：provider 据此返回与工作区相关的技能。 */
export interface SkillLookupOptions {
  /** 工作目录（workspace-sensitive 技能按此发现）。 */
  cwd: string
  /** 取消信号（provider 应尽快响应）。 */
  signal?: AbortSignal
}

/**
 * provider 观测：当候选来自**不完整**发现（并发变更/部分失败）时显式返回，
 * 供注册表决定是否缓存。完整发现可直接返回数组（简写）。
 * 对齐 dsh 的 `SkillProviderObservation.complete`。
 */
export interface SkillProviderObservation {
  candidates: readonly SkillCandidate[]
  /** 本次发现是否权威（false → 注册表不缓存该结果）。 */
  complete: boolean
}

/**
 * 技能来源契约。实现在 `list()` 中完成发现（本地目录扫描 / 远程拉取 / 打包解压），
 * 在 `get()` 中按候选加载正文。
 */
export interface SkillProvider {
  /** 注册表内的唯一 provider 名。 */
  readonly name: string
  /**
   * 列出当前查询上下文下的候选。
   * 返回数组 = 完整发现简写；返回 observation = 显式声明完整性。
   */
  list(options: SkillLookupOptions): Promise<readonly SkillCandidate[] | SkillProviderObservation>
  /**
   * 按候选加载完整正文。候选已不可加载（文件被删/远程失效）→ undefined。
   */
  get(candidate: SkillCandidate, options: SkillLookupOptions): Promise<SkillDefinition | undefined>
}
