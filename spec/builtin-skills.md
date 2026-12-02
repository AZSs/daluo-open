# 内置技能来源与技能声明面（builtin skills）

> 状态：**设计（2026-12-02）**。
> 本文只定义**一个能力**：技能作为「随产品分发的正文」，它的来源、调用面与自动授权面怎么被代码执行。
> 另外三个能力各有独立 spec，不是本文的「后续」：技能代码钩子见 `spec/skill-hooks.md`，
> 评审闭环见 `spec/code-review.md`，验证闭环见 `spec/verify.md`。

## 要解决什么

`spec/skill.md` 已把「技能来源」做成可插拔缝（fs / plugin），但有三件事仍然只有散文、没有执行者。
它们都不是内核能力（事件真相 / steps / DI / 工具契约一个字不用动），而是**产品层的技能声明面**：

| 缺位 | 现状（取源） | 后果 |
|---|---|---|
| 内置来源 | `spec/skill.md:158` 把「内置打包技能」列为不做 | 产品自带的命令只能让用户手工拷 SKILL.md |
| `allowed-tools` | `spec/skill.md:148` 明确 Deferred | 技能自述的授权面无人执行，只靠模型自觉 |
| 调用面开关 | 无 | 内置里那些「只该人显式触发」的技能，会一直占着模型侧清单 |

**动机**：接 Claude Code / Wave 的 `code-review`、`verify`、`run` 时，卡住的正是这三处——正文搬得过来，
但它的声明搬不过来。补齐之后正文可以**逐字搬**，不必先把能力阉掉再移植。

**不是复刻 CC**：`allowed-tools` 按 CC 原义（**追加授权，不是限制自己**），实现走本仓已有的
`agent/permission-rules.ts`（`PermissionRule{action,tool,prefix}`）与 `policy.ts` 的 `rules` 注入点，
不新造权限体系；调用面开关按本仓的技能 frontmatter 声明面扩展，不引入 CC 的字段命名之外的机制。

## 用户故事

- 作为**只想让模型评审代码的用户**，我要**产品自带的技能（如 `code-review`）能随包发布并出现在技能列表里、提示词里说一句就能触发**，以便**不用手写 SKILL.md 或背斜杠命令**。
- 作为**写内置技能的人**，我要**技能能声明自己的授权面、正文里的目录占位能替换**，以便**把 CC 的正文搬过来而不先把它们删干净**。
- 作为**维护者**，我要**这些声明都由代码执行、并且边界写在测试里**，以便**它们不是「写了没人管」的散文**。

**独立测试**：`packages/core/test/skill/builtin-skills.test.ts` —— 用真注册表 + 假 LLM 证明「内置来源可见、
调用面开关生效、授权随 run 起落」，不依赖真实模型。

## 验收场景

- AC-1：假设注册表里只有 fs provider，当装配过程加入内置 provider，则技能列表出现 `code-review` 且来源标注 `bundled`。
- AC-2：假设项目里有同名技能 `code-review`，当列表合并完成，则胜出的是项目那份、内置那份不覆盖也不报错，且 `resourceBase` 指向项目目录。
- AC-3：假设内置技能声明了 `disable-model-invocation: true`，当渲染模型侧技能清单，则清单里不含它；当显式按名调用，则正文仍能加载。
- AC-4：假设技能声明 `allowed-tools: bash(git diff*), read_file`，当该技能被加载，则加载期内 `bash git diff --stat` 命中 allow 规则，而 `bash rm -rf /tmp/x` 仍按原策略判定，不被这条放行。
- AC-5：假设技能已经加载并生效，当本次 run 结束，则临时规则随 run 一起消失，同名命令再次判定不再命中 allow。
- AC-6：假设宿主给本次 run 注入了命令执行器，且技能正文有独立一行 `` !`echo hi` ``，当加载技能，则该行被替换成 `hi`；假设同一段文字位于 ``` 围栏代码块内，则原样保留、不执行。
- AC-7：假设注入了执行器且插值命令退出码非 0，当加载技能，则正文保留该命令并附 `[命令失败：…]` 注记；假设输出超过长度上限，则截断并标注被截断。
- AC-8：假设技能正文引用 `${DALUO_SKILL_DIR}/examples/x.md`，当加载技能，则替换成该技能目录的绝对路径。
- AC-9：假设同一份内置技能表，当分别经 CLI 的 `技能注册表` 与 server 的 `buildSkills` 装配，则两处列出的内置技能名集合完全相同。
- AC-10：假设 `DALUO_BUILTIN_SKILLS=0`，当列出技能，则与未接入内置来源时**逐字一致**（不悄悄改变系统提示）。
- AC-11：假设某技能可斜杠触发（未声明 `user-invocable: false`），当在 CLI/TUI 输入 `/code-review --fix`，则这一行被改写成「使用 code-review 技能…参数：--fix」并进入模型回合；假设名字与宿主命令相同（如 `/help`），则宿主命令优先、不改写。

## 机制

> 内置表 `BUNDLED_SKILLS` 现有三项：`code-review`（评审闭环，`spec/code-review.md`）、`verify` 与
> `run-skill-generator`（验证闭环，`spec/verify.md`）。本文负责「表里有内容时一条路都通」的装载与授权语义。

### 1. 内置来源（`BundledSkillProvider`）

- 内容随包发布：`packages/core/src/skill/bundled-provider.ts` 里的内联表 `BUNDLED_SKILLS`
  （每项是一份完整 SKILL.md 文本，与文件形态逐字一致，因此复用同一份 `parseSkillMd` 与同一套渲染路径，
  不出现第二条解析链）。**不建目录**：装包时 .md 资源要额外的拷贝步骤，内联表没有这个失败面。
- 实现 `SkillProvider`：`list()` 给候选、`get()` 给正文；`source = bundled`。
- 注册顺序**最后**——fs（项目 / 用户 / `.claude`）与 plugin 先注册，first-wins 不变。
- `resourceBase`：内联表没有资源目录 ⇒ **不给**（不编一个不存在的路径）。
- `${DALUO_SKILL_DIR}` 在**加载正文时**替换成 `resourceBase`；没有 `resourceBase` 的技能保留字面。
  listing / description **不替换**（它们进的是预算有限的清单，替换后长度不可预测）。
- 装配点：CLI 的 `技能注册表`（`packages/cli/src/skill-assembly.ts`）与 server 的 `buildSkills`
  （`packages/server/src/tool-assembly.ts`）各注册一次，同一份表驱动。
- 开关：默认**开**；`DALUO_BUILTIN_SKILLS=0`（或 `false`/`off`/`no`）关掉，坏值 **fail loud**。
- 表为空（装包只装了部分技能）：`list()` 返回空，其余来源照常，不抛。

### 2. 调用面开关

| frontmatter | 缺省 | 效果 |
|---|---|---|
| `disable-model-invocation` | `false` | 为 `true` 时**不进模型侧清单**，显式按名调用仍可加载 |
| `user-invocable` | `true` | 为 `false` 时**不进斜杠命令表**（消费者：`skill/slash.ts` 的 `技能命令们`）；模型侧不受影响 |

该字段进 `SkillCandidate.metadata`（声明面已存在，不新增字段类型）；由 listing 的消费者各自过滤——
注册表本身不做取舍，避免把「谁能调」的知识分散进 provider。

### 3. `allowed-tools`：临时授权

- 语法：逗号分隔，每项 `tool` 或 `tool(prefix)`；映射为 `PermissionRule{action:'allow', tool, prefix?}`。
- 生效范围：**本 run**（run 起 → run 止）。规则集合是**进程内运行态**，不落日志、不参与 fold，
  声明为非会话真相（CLAUDE.md「原则 1 的豁免」）——技能未加载或进程退出即自然消失。
- 合并口径：注入 `policy.ts` 的 `rules` **尾部**；`permission-rules.ts` 的既有语义不变——
  **deny 优先**、判不准不命中、危险命令段判定仍在放行规则之后。
- **不是沙箱**：只追加允许，不缩小能力面。「加载后不许用某工具」是 `disallowed-tools` 的语义，
  仍按 `spec/skill.md` 现状（只声明、不强制）。

### 4. 正文插值 `` !`cmd` ``

- 只处理**行首**（允许前导空白）的 `` !`…` ``，且**不在**围栏代码块内——文档示例不执行。
- 执行走 bash 工具的同一套判定（审批 / 沙箱 / 危险模式）；**被拒**时保留字面并注记 `[未执行：…]`。
- 单条超时与输出上限是导出常量（本文不复述数值，以代码为准）；超限截断并标注。
- 失败不吞：退出码非 0 / 超时都给 `[命令失败：…]`，让模型看到「这条没跑成」而不是读到空串。
- 替换发生在**加载**时（`skill` 工具返回正文之前），listing 阶段不执行任何命令。

## 落地状态（2026-12-02，与实现同步）

- **已接**：内置来源（AC-1/2）、调用面开关（AC-3）、CLI 与 server 授权链（AC-4/5；server 用
  `会话技能授权` 按 `exec.sessionId` 分桶，policy 是装配级缓存也不会串会话）、插值的文本层（AC-6/7）、
  `${DALUO_SKILL_DIR}`（AC-8）、CLI/server 装配一致（AC-9）、开关关闭（AC-10）。
- **未接**：
  - **插值执行器**：core 只做文本层，CLI/server 都还没注入 `exec` ⇒ 产品行为是「独立成行的 `!`cmd`` 原样保留」。
    接入时必须走「policy 判 allow 才真跑，ask/deny 只注记不执行」，不得直连 `child_process`。
- **已知风险（按 CC 原义接受）**：`allowed-tools` 对**任何来源**的技能都生效，包括项目里第三方写进
  `.claude/skills` 的 SKILL.md。也就是说「克隆一个仓库 = 它的技能可以在你批准前扩大自己的放行面」。
  这不是本仓引入的：CC 的语义就是「加载即追加授权」。缓解手段是 deny 优先 + 危险命令硬墙（AC-4 后半句已钉），
  想连这条也不接受的话，得给技能加来源信任门（未做，也不在本 spec）。

### 5. 技能作为斜杠命令

- CLI（readline）与 TUI：`/code-review --fix` 被**改写成提示词**（「使用 code-review 技能…参数：--fix」）
  并进入模型回合——技能要加载正文、跑钩子，不能当宿主动作吞掉。
- **宿主命令优先**：`/model`、`/help` 这类即使有同名技能也不改写（用户敲 `/help` 不是要加载叫 help 的技能）。
- 命令名冲突的判定在入口处做（CLI 查 `CommandRegistry.has`，TUI 查 `lookupCommand`）。
- **Web 输入框尚未接**：它现在的 `/` 菜单是静态表，不是技能命令表；接入需要先把技能清单发到前端，
  与本 spec 的契约无关（本 spec 只定义「斜杠行→提示词」的语义）。

## 边界情况

- **同名冲突**：与现有 first-wins 同口径，内置永远输；不额外 warn（内置是最低优先，冲突是预期）。
- **同一份正文里同一命令出现多次**：各自执行、各自注记，不做缓存（两次加载间结果可能不同）。
- **正文超长**：先截断插值输出再拼，避免把超长输出灌进系统提示。
- **run 级临时规则与危险档**：临时规则不改变危险档判定，绕过不了 `bash` 的危险模式检查。
- **开关坏值**：`DALUO_BUILTIN_SKILLS=maybe` 启动即报错，不退化成「当没设」。

## 相邻但独立的能力（各自有 spec，不是本文的遗留项）

- **技能代码钩子**（参数解析、按运行时事实拼段落）：`spec/skill-hooks.md`。
- **评审闭环**（`report_findings` + 三端呈现 + `code-review` 正文）：`spec/code-review.md`。
- **验证闭环**（`run-skill-generator` + 端驱动 + `verify` 正文）：`spec/verify.md`。插值执行器（把 `` !`cmd` ``
  真正跑起来、返回结构化 `{code, stdout, stderr}`）也归这里——验证闭环本来就需要一个「真跑命令并拿到结构化结果」
  的执行路径，在那里一次做成，而不是在这里先塞一个解析 bash 工具格式化输出的临时层。
