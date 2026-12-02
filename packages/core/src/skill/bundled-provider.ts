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
 * 产品自带的技能表（`spec/code-review.md`）。
 *
 * `code-review` 的正文是**判据的载体**：Phase 0-4 的流程、十个角度、候选门槛（必须能说出
 * 「哪个输入/状态/时序」会错）、严重度定义。参数相关的段落（力度档说明、`--fix`、`--comment`）
 * 不写死在这里，由 `skill/hooks.ts` 按本次参数与托管方拼——否则一份正文要写四种组合。
 */
export const BUNDLED_SKILLS: readonly BundledSkillSource[] = [
  {
    name: 'code-review',
    skillMd: `---
name: code-review
description: 评审当前改动，只报能指明「哪个输入/状态/时序」才会错的缺陷；结论用 report_findings 结构化提交。支持力度档 low|medium|high|max 与 --fix / --comment。
---

# Code Review

评审本分支（或工作区）的改动。目标不是「看起来没问题」，是找出**能指明触发条件**的缺陷。

## Phase 0 — 取 diff

先确认范围，再读内容。diff 是事实，提交信息与你的猜测都是主张：

- 未提交：\`git diff HEAD\`
- 分支：\`git diff origin/HEAD...HEAD\`（没有 upstream 就用默认分支名 \`...HEAD\`）
- 看 \`git status\` 与 \`git diff --name-only\` 先掌握面，再逐文件读 hunk
- 改动落在某个函数里：连**未改动的行**一起读——新 bug 常常是「改了 A，B 的前提被破坏」

## Phase 1 — 找候选（按力度开角度）

- **A 逐行扫 diff**：每个 hunk 问「哪个输入/状态/时序/平台会让这行错」
- **B 被删行为**：删掉的守卫/校验/错误处理，新的代码里在哪重新建立？
- **C 调用方契约**：改了签名/返回形状，所有调用方跟上了吗
- **D 边界**：空数组、零、空串、Unicode、路径分隔符
- **E 并发与时序**：await 缺失、共享可变状态、事件顺序假设
- **F 错误路径**：catch 吞错、失败当成功、重试无限
- **G 资源**：句柄/定时器/监听器有没有对应释放
- **H 安全**：路径穿越、注入、凭据进日志
- **I 性能**：循环里的 IO、O(n²)、每次重建
- **J 复用与简化**：重复实现、可删的死代码（**低优先级**，不单独报）

**候选门槛**：必须能说出「哪个输入 / 状态 / 时序 / 平台」会让它错。说不出就不是候选。

## Phase 2 — 反驳

每条候选回到代码里找反证：有守卫吗？有测试覆盖吗？调用方保证了吗？反驳不掉的才留。

## Phase 3 — 定严重度

- **critical**：数据丢失、安全漏洞、不可恢复的状态破坏
- **high**：明确的错误路径，真实输入/操作会触发
- **medium**：触发条件苛刻，或影响有限
- **low**：可读性/一致性——**默认不报**，除非高置信且能给出具体改法

## Phase 4 — 提交

用 \`report_findings\` 提交，不要只在回复里写散文：

- 每条带 \`file\`；能定位到行就给 \`line\`
- \`title\` 一句话说清结论，\`detail\` 写**触发条件 + 影响**
- 没有发现就直说「没发现问题」，**不要凑数**
- 不报纯风格问题；不报测试文件里的测试本身（测的是测试，不是产品）

参数：\$ARGUMENTS
`,
  },
]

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
