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
  metadata?: SkillMetadata
  /**
   * **注册表盖章**：只有注册表认得的内置 provider（`BundledSkillProvider` 实例）产出的候选才带它。
   *
   * 为什么不用 `source === 'bundled'` 当信任边界：`source` 是 provider **自报**的字符串，任何 provider
   * 都能返回它。代码钩子是可执行面，判定必须基于「谁产出的」，而不是「它说它是什么」。
   */
  trustedBundled?: true
}

/** frontmatter 原样（标量 / 列表）。**在通用契约层定义**，`fs-provider` 与 `registry` 都从这里取—— */
/** 否则工具层（`agent/tools/skill.ts`）为了读声明面就得反向依赖某个具体 provider。 */
export type SkillMetadata = Readonly<Record<string, string | readonly string[]>>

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

/**
 * 技能的**声明面**（`K-01`）：frontmatter 里那三个「不是给人看的描述，而是行为声明」的键。
 *
 * - `aliases`：这个技能还能用哪些名字调用（`skill(name)` 都认，白名单也认别名）；
 * - `disallowed-tools`：加载本技能后**不该再用**的工具（CC 同款；本仓的落地边界见下）；
 * - `hooks`：本技能想挂的外部 hook（**本版只解析与告知，不执行**）。
 *
 * **为什么解析与执行分开**（本仓纪律：不做没有读者的解析）：`aliases` 有真实读者（注册表解析），
 * `disallowed-tools` 的读者是「加载结果里的硬性约束行」（模型可见、判据可钉）；而 `hooks` 的读者是
 * **生命周期装配**——要改 `hooks/external.ts` 的配置面并按技能激活态生效，那是另一笔账。
 * 所以本版把 `hooks` 解析出来并在加载结果里**如实告知「本版不执行」**，不假装它生效。
 */
export interface SkillDeclarations {
  /** 别名（去重、去空、**不含**自身 name）。 */
  aliases: readonly string[]
  /** 声明「加载后不该再用」的工具名（去重、去空）。 */
  disallowedTools: readonly string[]
  /** 声明要挂的 hook（本版只解析与告知，不执行）。 */
  hooks: readonly string[]
  /** 声明「加载后放行」的工具（`allowed-tools`，`spec/builtin-skills.md` §3：追加授权，不是限制）。 */
  allowedTools: readonly string[]
}

/** 从 frontmatter 里读声明面（纯函数；未知/坏形状一律当空，不抛）。 */
export function skillDeclarationsOf(metadata: SkillMetadata | undefined, name: string): SkillDeclarations {
  const 列表 = (键s: readonly string[]): string[] => {
    for (const 键 of 键s) {
      const 值 = metadata?.[键]
      if (值 === undefined) continue
      const 项s = (typeof 值 === 'string' ? 值.split(',') : [...值])
        .map((x) => x.trim())
        .filter((x) => x !== '')
      if (项s.length > 0) return [...new Set(项s)]
    }
    return []
  }
  return {
    // 别名与自身同名没有意义（会让 listing 出现 `x (别名: x)`）
    // 注意 `name` 是**技能名**（不带空格）；这里比较前也 trim 一下，` x ` 这类脏值才不会漏过
    aliases: 列表(['aliases', 'alias']).filter((a) => a !== name.trim()),
    disallowedTools: 列表(['disallowed-tools', 'disallowed_tools', 'disallowedTools']),
    hooks: 列表(['hooks', 'hook']),
    allowedTools: 列表(['allowed-tools', 'allowed_tools', 'allowedTools']),
  }
}

/**
 * **别名表**（`K-01`）：`别名 → 正名`。**唯一一份实现**——注册表与档收窄（`narrowSkills`）都从这里建表，
 * 免得两处各算一次、各裁一次冲突（第一轮审查 P1-2）。
 *
 * 顺序口径（**确定性**，不依赖 readdir/provider 顺序）：按 `name` 排序后依次登记，
 * 于是「先列者胜」= **名字字典序在前者**胜——同一次发现的结果在任何文件系统上一致（第一轮审查 P1-5）。
 *
 * 冲突处置（理由见 `spec/skill.md`）：①别名与某个真实技能名相同 ⇒ 别名不生效（真名优先）；
 * ②两个技能抢同一别名 ⇒ 字典序在前者胜。
 */
export function 别名表Of(candidates: readonly SkillCandidate[]): Map<string, string> {
  const 表 = new Map<string, string>()
  const 真名 = new Set(candidates.map((c) => c.name))
  for (const c of [...candidates].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const 别名 of skillDeclarationsOf(c.metadata, c.name).aliases) {
      if (真名.has(别名) || 表.has(别名)) continue
      表.set(别名, c.name)
    }
  }
  return 表
}
