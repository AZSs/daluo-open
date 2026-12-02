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
  {
    name: 'verify',
    skillMd: `---
name: verify
description: 用运行时观察证明改动真的生效——把应用跑起来、驱动到改动执行的地方、抓证据；不是跑测试或类型检查。第一次会沉淀「怎么跑起来」到 .daluo/skills/verifier-<scope>/SKILL.md。
---

# Verify

**验证是运行时观察**：把应用跑起来、驱动到改动执行的地方、抓到你看到的东西。那个抓取就是证据，
别的都不算。

## 不要做

- **不要跑测试、不要跑类型检查**：它们证明「没弄坏别的」，证明不了这次改动生效；也不要当热身或回归扫。
- **不要 import 内部函数再 console.log**：那是你写的一个单元测试，应用根本没跑。
- 不要用「命令退出码 0」当生效证据——除非这条命令本身就是你改动的那条路径。

## 1. 找到改动

\`git status\` + \`git diff HEAD\`（未提交）或 \`git diff origin/HEAD...HEAD\`（分支）。先列文件，再读 diff。
diff 是事实，提交信息是主张；两者不一致时以 diff 为准。

## 2. 判端类型

- 改**前端/界面/样式** ⇒ 用 \`web_verify\` 工具驱动**浏览器**（打开页面 → click/fill → 截图）
- 改**CLI/命令入口** ⇒ 用 \`bash\` 驱动**终端**：真跑命令，抓 stdout/stderr 与退出码
- 改**桌面端** ⇒ 用 \`desktop_verify\` 工具（appPath = 应用 main 入口）启动窗口并驱动、截图
- 改**库/包内实现** ⇒ 从**包边界**调用公开导出，不在内部函数上冒充
- 只有文档 / 类型声明 ⇒ **SKIP**：\`SKIP（没有运行时面）\` 这句就是结论，不要为了「有结论」硬跑一轮

**判不准就不按 web 跑**：跑无关的一端产出的「证据」比没有证据更坏。

## 3. 找项目自己的验证技能

先看 \`.daluo/skills/verifier-*/SKILL.md\`（会话工作目录，或改动所在子目录）。有就按它的启动与驱动方式来。

没有就写一份：\`.daluo/skills/verifier-<scope>/SKILL.md\`，写清：

1. 怎么构建/启动（命令、依赖、端口）
2. 怎么驱动到本改动生效的位置（脚本路径或命令）
3. 怎么抓证据（截图路径 / 终端输出 / 接口响应）

写进去就提交，让后续会话复用——不要每次重新摸启动方式。

## 4. 给结论

- \`PASS\`：附证据（截图路径、命令输出、时间点），说明「看到了什么」证明它生效
- \`FAIL\`：附现象与复现步骤，说明卡在哪
- \`SKIP\`：只有文档/类型改动时用；写明原因

没抓到证据就不许给 PASS。
`,
  },
  {
    name: 'run-skill-generator',
    skillMd: `---
name: run-skill-generator
description: 为项目写一份 run-<unit> 技能：怎么构建、启动并驱动这个项目。用户显式要求时使用。
disable-model-invocation: true
---

# Run Skill Generator

产出一份**项目级技能**：\`<unit>/.daluo/skills/run-<unit>/SKILL.md\` + 驱动脚本，让后续 agent 从干净机器
就能构建、启动并**驱动**这个项目。

## 产出形态

\`\`\`
<unit>/.daluo/skills/run-<unit>/
  SKILL.md     ← 面向 agent 的短说明，指向驱动脚本
  driver.mjs   ← （或 driver.py / smoke.sh；web 可用内联 Playwright）真正能驱动应用的脚本
\`\`\`

**只写 markdown 不够**：应用有交互面（GUI/TUI/长驻服务/REPL）就必须给一个可编程驱动方式（Playwright / curl / pty）。

## 完成判据（同时成立）

1. **真的在一个干净环境里启动并驱动过**——不是跑测试套件，是运行中的应用；
2. **驱动脚本与技能一起提交**（或内联在 SKILL.md 里的 Playwright 片段）；
3. \`SKILL.md\` 把驱动方式写成**首选路径**，并说明怎么确认启动成功（端口/日志/截图）。

## 不要做

- 不要写一份「大概这样启动」的猜测文档：跑不通就删掉，留一份跑不起来的技能比没有更糟。
- 不要把测试命令当启动方式。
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
