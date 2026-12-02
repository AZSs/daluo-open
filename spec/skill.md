# Skill：技能加载（三层可插拔）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 dsh（`dsh-skill` / `dsh-skill-filesystem` / `dsh-tool-skill` 三包）、claudecode（`skills/loadSkillsDir.ts` + `tools/SkillTool/`）、sirius（`skill/index.ts` + `sdk/engine/tools/skill.ts`）三方实读。

## Problem Statement

agent 需要**领域指令集**：把「怎么部署」「怎么审查代码」这类预写流程交给模型，而不是每轮靠常识硬做。claudecode / dsh / sirius 都有此能力；daluo 此前**零实现**（`spec/compat-sirius.md:24,78` 记的「宿主侧已有，内核无需」是**错误判断**——daluo 是独立产品，用户不会同时用 Claude Code，「宿主」不存在）。

## 关键决策

### 1. 三层可插拔（对齐 dsh 的三角，非「loader + tool」两层）

```
SkillProvider（契约）  ← 来源抽象：文件系统 / 未来 MCP / 未来打包内置
       ↑ 实现
FileSystemSkillProvider
       ↑ 注册
SkillRegistry（合并 + 懒加载 + 隔离）
       ↑ 只依赖
createSkillTool / runner  ← 工具层不知道技能从哪来
```

**为什么必须有中间层**：dsh 有 4 个包（`dsh-skill` Service + `dsh-skill-filesystem` + `dsh-skill-badge` + `dsh-tool-skill`）；claudecode 有 `loadSkillsDir.ts` 与 `mcpSkillBuilders.ts` 两个来源。**技能来源不止文件系统一种**——把它抽象成契约后，加新来源只需实现接口 + 注册，**工具层与 runner 均不必改**（测试 `skill.test.ts` 的「分层价值」用例锁死这条）。

> 实现过程中曾先做「loader + tool」两层，被指出与参考项目分层不符后重构。两层的问题是**能力耦合**：加载来源写死在工具里，将来加 MCP 来源要改工具。

### 2. 候选与正文分离（`list()` / `get()`）

`list()` 返回 `SkillCandidate`（name + description + resourceBase，**不含正文**）；`get(candidate)` 才加载正文返回 `SkillDefinition`。

dsh 同款（`SkillCandidate` vs `SkillDefinition`）。**收益不在省 IO**（dsh 实现里 `parseSkillFile` 也读全文——frontmatter 必须读文件才知道 name/description），而在**契约清晰**：`get()` 可重新加载最新正文（文件可能已变），且工具层不必知道来源。

### 3. 两阶段渐进披露

| 阶段 | 内容 | 落点 |
|---|---|---|
| ① listing | 仅 name + description（截 200 字符） | **动态 context 块** `kind: 'skill'`（`request-step.ts`） |
| ② 加载 | SKILL.md 正文 | skill 工具的 tool result |

阶段一走**动态 context 块而非静态 system**：技能随文件变化，而 daluo 的静态前缀须**字节稳定**（`system-prompt.ts:82`）。这也与 claudecode（`system-reminder` 附件）、dsh（sourced user message）一致——sirius 把 listing 放 system prompt 是少数派做法，会破坏前缀稳定。

**listing 有两层预算，外层不是给技能用的**（2026-11-13）：

| 层 | 上限 | 超了怎么砍 |
|---|---|---|
| `renderSkillListing` 自己的 | `MAX_SKILL_LISTING_CHARS = 3600`（每条描述仍截 200） | **按行**装、装不下就停，尾巴写 `…另有 N 个技能未列出（超出清单预算 3600 字符）` |
| `[context:skill]` 块（`buildContextBlock`） | `MAX_CONTEXT_BLOCK_CHARS = 4000` | 按**字符**硬切 + `…[附加上下文已截断]` |

为什么必须有第一层：整块那层切点落在**行中间** ⇒ 最后一个技能的 name 可能是半截（模型会去调一个
不存在的名字），而丢掉几条没人说。用户在 30 个技能的实机上核出过一次：被切到 21 条，
`pmf-*` / `popo-*` / `web-search-codemaker` 静默消失，看上去还像「按相关性筛过了」。
留 400 的余量给块前缀、换行与尾巴那句。11 个技能 ≈ 2312 字符 ⇒ 余量约 1600（再 5–6 个就撞线）。

**真撞线的正确方向是收窄发现面，不是抬预算**（抬了就是拿「模型能不能看全」换「每轮多付 token」）。
两个收窄口：进程级 `DALUO_SKILL_USER=0`（摘掉用户级根）、请求级档声明 `skills: [a]`
（`spec/agent-profiles.md` 的「技能面必须三个出口一起收」——listing / 工具 description / 加载面
一起收，只收 listing 是假绿）。

### 4. 目录形态与 frontmatter 解析

- **单一形态** `<name>/SKILL.md`，不递归（claudecode 只认大写 `SKILL.md`；dsh 另支持扁平 `.md`；sirius 递归任意深度——daluo 取最窄，形态多则歧义多）。
- **frontmatter**：`name` / `description` 为核心（三方一致）。宽容回退：name 缺 → 目录名；description 缺 → 正文首行（对齐 claudecode `extractDescriptionFromMarkdown`）。
- **不做 YAML 全解析**（daluo 无 yaml 依赖）：逐行 `key: value`，切**第一个**冒号——description 常含冒号（「触发场景：(1) ...」），按最后一个切会截断。复杂 YAML 结构不支持（写入边界）。

### 5. 发现分层：自有优先

| 顺序 | 路径 | source |
|---|---|---|
| 0 | `DALUO_SKILL_ROOTS`（路径分隔符分隔的**绝对**路径）或装配方给的 `extraRoots` | `env` / 调用方自定 |
| 1 | `<cwd>/.daluo/skills` | `project` |
| 2 | `<configHome>/skills`（`~/.config/daluo`） | `user` —— **可整块关掉**（`DALUO_SKILL_USER=0`） |
| 3 | `<cwd>/.claude/skills` | `claude-project` |
| 4 | `<home>/.claude/skills` | `claude-user` —— **可整块关掉**（`DALUO_SKILL_USER=0`） |

**第 0 行不是「第五个默认根」，是任意目录的入口**（`R15`，详解见 `spec/skills-portability.md`）：
把它排在四个默认根**之前**而不是并进去看谁先扫到 —— 产品仓的 `skills/` 是「我的核心资产」，
同名技能该由它说了算，顺序定死才一眼看得出。三条约束：

- **只认绝对路径**，相对路径静默丢弃（基准会随 cwd 漂，不是可配项该有的样子）；
- 目录**存不存在不当场判**（装配期不做 IO；扫描时不存在就是没有技能）；
- **服务包本身不读这个环境变量**（那是 `ServerOptions.skillRoots`）：服务端缺省什么都不传
  = 现状，不去偷偷扫用户的 home。所以「挂一个 `backend/skills/`」在 CLI 系是设 env、
  在宿主里是传 option，两条路都已有，不必软链。
  **`daluo serve` 是 CLI 侧的宿主**（2026-11-12 补）：它从**合并后的** env（`.env` < `process.env`
  < 用户配置）读 `DALUO_SKILL_ROOTS`，解析后原样转成 `ServerOptions.skillRoots`。改前它一个字都没传
  ⇒ 同一个环境变量在 `run`/`chat`/`tui` 生效、在 `serve` 里静默无效（与本仓记过的 `DALUO_PLAN_MODE`
  漏传是同一个形状）。判据不看参数、看**模型请求体里的工具名**：真起服务 → `POST /chat` →
  工具面里得有 `skill`（`packages/cli/test/serve.test.ts`）。

**同名 first-wins + warn**（取 dsh 的 rank 思路而非 sirius 的 last-wins——readdir 顺序不定时 last-wins 不可预测，注册顺序是显式的）。兼容 `.claude/skills` 使既有技能资产**直接可用**（实测发现 17 个）。

**用户级那两个根可整块关掉**（`DALUO_SKILL_USER`，2026-11-13）：

| 值 | 行为 |
|---|---|
| 不设 / `1` / `true` / `on` / `yes` | 读（与改动前**逐字一致**） |
| `0` / `false` / `off` / `no` | **不读**第 2、4 行；项目内两个根（第 1、3 行）照读 |
| 其它 | fail loud（写成 `abc` 却当「读」，运维会以为已经项目独占） |

**为什么需要它**（`DALUO_SKILL_ROOTS` 解决不了）：那个走 `extraRoots`，只把根**排到最前**、**不排除**默认根
⇒ 设了它也挡不住 `~/.claude/skills`。后果三条，一条比一条难查：①**部署不一致**——开发机 30 个技能、
容器里 11 个（没有 `~/.claude`），同一个请求两套行为；②**每轮白付 token**——技能名 + 描述全进 system
（30 个量级实测 6000+ tokens）；③**选错技能**——语义相近的名字（`log-speckit-analysis` /
`analyse-highcode-execution`）可能把「分析代码生成 bug」路由过去。

**两个旋钮方向相反、不冲突**：`DALUO_SKILL_ROOTS` **加**根（产品仓资产排最前），`DALUO_SKILL_USER`
**减**根（本项目独占）。所以上面「服务包不读 skill env」那条口径不变——服务端仍然**不自己发现技能根**
（那是 `ServerOptions.skillRoots` / 宿主的事）；它读的只是一道「能不能读用户级根」的开关，与
`DALUO_MEMORY` / `DALUO_AGENT_PROFILE_USER` 同形状：判定集中在一个函数、坏值 fail loud、经 `opts.env`
（配置面的**唯一** env 来源）而不是 `process.env`。

**`daluo serve` 侧的可观测边界（如实记）**：serve 只在拿到 `DALUO_SKILL_ROOTS`（⇒ `ServerOptions.skillRoots`）
时才建技能注册表——一个根都没配时**一个技能都不装**（现状，不是这次引入的），那时这道门没有可摘的东西。

### 6. 正文带 resourceBase 头

工具返回渲染为：

```
[技能：<name>]
技能目录：<dir>
（工具参数里的相对路径按工作目录解析，不是按上面这个目录——要读这里的脚本/模板，请把上面这个路径与文件拼成绝对路径）

<正文>
```

对齐 claudecode 的 `Base directory for this skill: <dir>`：它给的是**位置**，不是「相对路径的基点」——
本 harness 不复制技能内容，工具参数里的相对路径按执行基点（工作目录）解析。静态前缀 `SKILL_PROMPT`
说的是同一件事；**两处必须同时改**，否则同一份上下文里两句话相反（模型更信每轮常驻的静态前缀）。
这句措辞曾写成「正文中出现的相对路径均相对该目录」，是错的；原委与实测读数见演进节（2026-11-13）。

### 7. provider 失败隔离

单 provider 抛错 → warn 并跳过，其余 provider 仍生效（对齐 dsh `skill provider "X" skipped: ...`）。**候选归属校验**：provider 返回的候选其 `provider` 字段必须等于自身名（防串），不符则跳过 + warn。

## 与其他能力的关系

- **`capability: 'skill'`**：装配 skill 工具时经 `assembleSystemPrompt` 追加 `SKILL_PROMPT` 行为指引（与 memory/todo/plan 同机制），引导「任务与技能描述匹配时先加载技能再动手」。它的**路径口径**必须与 `skill` 工具返回头一致（见 `### 6` 与演进节 2026-11-13）。
- **无技能则不装配工具**：runner 列出候选为空时不注册 skill 工具（模型看不到，免空转）——同 `ask_user_question`「无通道=模型不可见」先例。
- **只读**：`readOnly: true`——加载技能正文到上下文，无外部世界副作用。

## 未实现（明确边界，不铺空壳）

对齐上游时确认以下**三方均未做或 daluo 不需要**，故不做：

| 项 | 依据 |
|---|---|
| `allowed-tools` | dsh ADR 明确 Deferred；claudecode 的语义是「**追加授权**」而非「限制」（`SkillTool.ts:775-806` 并进 `alwaysAllowRules`）；sirius 无此概念。三方都不做「技能限制自己只能用某几个工具」 |
| `context: fork` 子 agent 执行 | dsh Deferred；claudecode 有但属产品细节；daluo 有 subagent 工具可自行组合 |
| 参数替换（`$ARGUMENTS` / `argument-hint`） | dsh Deferred；技能正文自带说明即可 |
| `` !`cmd` `` 内联 shell 执行 | 仅 claudecode/sirius 有；安全面大（claudecode 对 MCP 来源显式跳过），daluo v1 不做 |
| 动态发现（按操作文件路径上溯发现嵌套 skills） | claudecode 独有（Read/Write/Edit 三工具挂载）。daluo 的接入点是 `file-gate.ts`，**②排低**（非不做） |
| `paths:` glob 条件激活 | claudecode 独有。**②排低** |
| 远程技能（URL 拉取） | sirius 有；daluo 待 provider 场景 |

## Out of Scope

技能市场/远程分发、技能 hooks（claudecode 的 `registerSkillHooks`）、压缩后保活（`addInvokedSkill`）、内置打包技能（dsh 的 `skill-badge` / claudecode 的 bundled / sirius 的 compose bundle）——均为产品细节，且 daluo 无对应的分发形态。

## Testing 判据

`test/skill/skill.test.ts`（27 例）+ `test/agent/skill-tool.test.ts`（11 例）+ `cli/test/skill-user-roots.test.ts`（3 例，接线守卫）：

- **契约层**：内存 provider 与文件系统 provider 共存合并（验证可插拔性）；`list` 候选不含正文；`get` 加载正文；文件删除后 `get` → undefined
- **Registry**：多 provider merge；同名 first-wins + warn；懒加载（未 list 则 get 不到）；provider 抛错隔离；候选 provider 字段不符 → 跳过；重名 provider 注册 → 抛；结果稳定排序
- **fs provider**：自有优先（`.daluo` 胜 `.claude`）；非目录形态/无 SKILL.md → 跳过
- **用户级根门**（`DALUO_SKILL_USER`）：关掉 ⇒ 两个用户级根的**异名**技能不出现（阳性对照：同一夹具开门时两者都在）；同名时项目级赢、关掉后用户级那份**连候选都不是**；门三态（缺省读 / `0`、`off` 关 / 坏值 fail loud）；**接线守卫**——两处 `FileSystemSkillProvider` 装配点都必须传 `includeUserRoots`，serve 侧必须读 `配置env`（不是 `process.env`）
- **frontmatter**：完整解析；description 含冒号不截断；name/description 缺失回退链；空内容 → undefined
- **listing 总预算**：30 条（约 220 字符/条）⇒ 输出 ≤ 3600 且**每行完整**（没有半截 name）、尾巴报出未列条数；
  11 条（真实规模）⇒ 一个字不多（不出现「另有」），进 `[context:skill]` 块后**不触发**整块硬切
- **工具层**：加载正文；返回值含 resourceBase；未知技能名 → error；缺 name → error；元数据（readOnly/capability）；description 列可用技能

---

# 演进（2026-10-14 第 99 批）：「模型可查自身文档」在本仓的形态（`G2-52`，只读裁定）

条目是「自文档查询工具（模型可查自身文档）」、现状记「无」。核对后的结论：**运行时真正的「自身文档」
不是 `spec/*.md`，而是另外两面 —— 它们都已经在，而且都比「查文档」更贴运行时**。

| 「自身文档」的候选 | 运行时在不在 | 本仓现状（证据） |
|---|---|---|
| `spec/*.md`（产品契约） | **不在** —— `scripts/build.ts` 的 `dist/` 只有 `run.js` + `page.{css,js}`（页面资源的注释里明写「与 `run.js` 同级」）⇒ **装出来的产品里没有这份文档** | 在**本仓工作时**（cwd = 本仓）模型本来就能 `read_file` / `grep` 它们 —— 它们是纯文本，`README.md` 也在；**不需要新工具** |
| **系统提示的行为模块** | 在，而且**总在上下文里** | `assembleSystemPrompt` 按**在场能力**渲染各行为模块（`request-step.ts:143-163`：memory/todo/goal/plan/subagent/workflow/session-search/skill/team/verify/code-graph）—— 这本身就是「agent 对自己的描述」，比一份要额外查的文档更可靠（它**随装配面走**） |
| **技能**（`skill` 工具） | 在（分发路径 `.daluo/skills/**` + 打包来源） | 两阶段**渐进披露**：`list()` 只给 `name + description`（正文不进 listing、省上下文），模型选中后 `get()` 才加载正文（`spec/skill.md` 决策 2 + `agent/tools/skill.ts:25-27`）—— **这就是「按需查文档」的形态**，而且它自带分发路径与预算（listing 单条 ≤250 字符、正文 ≤60k 字符） |

**裁定：今天不做**，理由与**触发条件**都写清：

1. 想做的那个「查产品文档」在真实安装里**没有可查的那份**（`dist` 不带 docs）⇒ 要做得**先解决分发**
   （把 `docs/` 与一个索引进包，或安装时生成索引），否则工具会指到一片真空。
2. 运行时已经有两条真路径（系统提示 + 技能），而且其中一条（技能）**可分发、可扩展、有预算与两阶段披露**——
   新增一个「查 spec/」的工具只在**本仓工作时**才有内容，那正是 `read_file`/`grep` 已经覆盖的场景（不加壳）。
3. **触发条件**：真出现「用户装了这个产品之后问『你这东西怎么配沙箱 / 记忆怎么开』，而模型答不上来
   （因为提示里没有、技能里也没有）」的现场时 → 第一步是**把那份内容做成一个内置技能**（走既有分发与
   披露路径），而不是新做一个读 `spec/` 的工具。

# 演进（2026-10-31）：技能根**逐个隔离** + 发现不完整如实披露（P2 小加固，上游 dsh）

**缺陷**：`scanDirNames` 把每个根的 `readdir` 失败 catch 成 `return []`——一个根读不了（权限/挂载/把根
误配成普通文件）会让整份技能目录**静默变短**：用户以为没技能，其实只是那个根坏了；调用方也分不出
「没有技能」与「有技能但有个根坏了」。

**落法**：每个根单独 try/catch——失败根**跳过**（其余根的技能照常列出），并返回 `SkillProviderObservation
{ candidates, complete: false }`；`ENOENT`（根不存在）是常态，**不算**失败（四个默认根大多不存在）。
注册表收到 `complete:false` ⇒ **warn 出声**（点名 provider、说明「列出的技能可能不全」），候选仍照常
合并可用；完整发现仍返回数组简写（API 不变）。

**判据**（`core/test/skill/skill.test.ts` 新增 3 条）：①坏根（ENOTDIR）+ 好根 ⇒ 结果为 observation、
`complete:false`、好根技能仍在；②只有 ENOENT ⇒ 仍是数组（不误报）；③注册表对 incomplete 出声
（warn 点名 provider 且含「不完整」）。改动前 2 红；变异（回退静默 `continue` + 删 warn）⇒ 2 红后还原。

# 演进（2026-11-13）：技能发现面**可收窄**（`DALUO_SKILL_USER`）

**缺陷**（用户实机核出）：`DALUO_SKILL_ROOTS` 走 `extraRoots`——按 §5 上文，它只把根**排到最前**、
**不排除**默认根。所以「技能随我的代码仓走」这条既有能力**挡不住 `~/.claude/skills`**：开发机家目录里
30 个技能全部进 system prompt（name + description 每轮都付），容器里没有 `~/.claude` 就只剩 11 个 ——
同一个请求两套行为；且语义相近的名字会让「分析代码生成 bug」这类请求被路由到别的技能。

**落法**（与 `DALUO_AGENT_PROFILE_USER` 同一个模式，`agent/profile-roots.ts` 是先例）：

- `skill/roots-knob.ts`：`技能用户级根旋钮` + `技能用户级根开着(env)`——一处判定，坏值 fail loud；
- `FileSystemSkillProviderOptions.includeUserRoots`（缺省 `true`，与改动前逐字一致）：构造根表时
  **条件插入**第 2、4 行；`extraRoots` 与项目内两个根不动、相对顺序不变（先者胜的语义不能被这个门改变）；
- 两个装配点各一句：`cli/src/cli-shared.ts`（run / chat / tui 共用，读本会话 `env`）与
  `server/src/tool-assembly.ts`（读 `配置env = opts.env ?? process.env`）；
- `scripts/config-registry.ts` 登记（落点本文件）。

**判据**（`core/test/skill/skill.test.ts` 新增 4 条 + `cli/test/skill-user-roots.test.ts` 新增 3 条）：
①关掉 ⇒ 两个用户级根的**异名**技能都不出现（**阳性对照**：同夹具开门时 `user-only` / `claude-only` 都在）；
②同名时项目级赢，关掉后用户级那份**连候选都不是**（不是「读到了被盖住」）；③根不存在时两种状态同形
（「没有用户级技能」与「门关着」不混淆）；④门三态（缺省读 / `0`·`off` 关 / `abc` 抛）；⑤⑥⑦接线守卫
（扫 `cli/src` + `server/src` 的每一处 `new FileSystemSkillProvider(`，窗口内必须有 `includeUserRoots`；
serve 侧必须是 `配置env` 而不是 `process.env`；扫描面 ≥ 2 个装配点）。

**变异**：provider 忽略 `includeUserRoots`（恒 `true`）⇒ ①② 红；CLI 装配点删掉那一行 ⇒ ⑤⑦ 红；
serve 改成 `process.env` ⇒ ⑥ 红。三条都还原后全绿。

# 演进（2026-11-13）：listing 的**总预算**与按行截断（用户实机核出）

**缺陷**：listing 只有「单条描述截 200 字符」，**没有总预算**；唯一的兜底是 `[context:skill]` 块的
`MAX_CONTEXT_BLOCK_CHARS = 4000`，而它按**字符**硬切。两个后果叠在一起：①切点落在行中间 ⇒ 最后那个
技能的 name 是半截的，模型照着调只会得到一个「未知技能」；②丢掉几条**没人说**（块的尾巴只有一句
通用的「附加上下文已截断」）。用户在 30 个技能的实机上撞到过：listing 只列到 21 条，
`pmf-*` / `popo-*` / `web-search-codemaker` 按字母序从尾部消失——他一度把它误读成「按语义相关性筛过了」，
这正是静默变短最坏的样子：看起来像功能，实际是丢数据。

**落法**（`agent/tools/skill.ts`）：`MAX_SKILL_LISTING_CHARS = 3600`（比块预算少 400：块前缀、换行、
尾巴那句的余量）。逐行装、装不下就停（**切点只在行边界**），尾巴写
`…另有 N 个技能未列出（超出清单预算 3600 字符）`。极端长的单名可以一路收到 0 条——那时标签照样说出
「另有 N 个」，不假装列全。

**边界的量级（给运维的读数）**：11 条 ≈ 2312 字符 ⇒ 余量约 1600，**再加 5–6 个技能就撞线**；
真撞线时的方向是「收窄发现面」（`DALUO_SKILL_USER=0` / `DALUO_SKILL_ROOTS` 只留要用的），
而不是把预算往上抬——抬了就是把「模型能不能看全」换成「每轮多付 token」。

**判据**（`core/test/agent/skill-tool.test.ts` 9 → 11）：①30 条 ⇒ ≤3600、每行都是完整技能行或尾巴那句、
尾巴报出精确的未列条数；②11 条 ⇒ 不出现「另有」，且整块 `buildContextBlock` 不再触发
`附加上下文已截断`（端到端：外层兜底不再对技能块生效）。**变异**：去掉总预算（退回一次性 join）⇒ ①红；
尾巴只说「…」不报条数 ⇒ ①红。

# 演进（2026-11-13）：技能目录的口径纠正 —— 相对路径的基点是工作目录（两处）

**改了什么（两处，必须一起改）**：

1. `skill` 工具返回值头：从「（正文中出现的相对路径均相对该目录）」改成「（工具参数里的相对路径按工作
   目录解析，不是按上面这个目录——要读这里的脚本/模板，请把上面这个路径与文件拼成绝对路径）」。
2. 静态前缀 `SKILL_PROMPT`（`agent/system-prompt.ts`）：从「技能正文里的相对路径相对「技能目录」（加载
   结果中给出），需要其脚本/模板时按该目录读取」改成「技能正文里引用的脚本/模板：加载结果会给出技能目录
   的绝对路径，执行时把它与文件名拼成绝对路径（工具参数里的相对路径按工作目录解析，不是按技能目录）」。

**为什么第 2 处比第 1 处更要紧**：只改返回头会在同一份上下文里留下**两句相反的话**——下游自检脚本
（`daluo_selftest.py` 判据 [7]，从真实请求体里抓）读到 system（7890 字符）仍含「相对「技能目录」」，
而工具返回头已经说「不是按上面这个目录」。杀伤力不对称：静态前缀**每轮常驻、位置更靠前**，模型更信它，
于是执行裸相对名（`node fetch-e2e-runs.mjs`）→ ENOENT → 开始「找脚本」，正是把前端拖到 cancel 的
死循环形态。

**代价如实记**：`SKILL_PROMPT` 是静态前缀的一部分，改它炸一次前缀缓存。一次性成本，比每轮让模型猜路径便宜。

**为什么**：旧措辞假设「技能内容被复制进工作目录」或「执行基点就是技能目录」，本 harness 两条都不成立——
原地读（`resourceBase` 是技能根下的真实目录），而 `执行基点()` 只接受**边界根内**的候选
（越界 fail-closed 落回 cwd，`spec/session-working-directory.md`），技能目录当不了执行基点。于是照抄正文
里的相对路径会落到工作目录下。

**怎么发现的**（下游客服单的「本仓侧确认项」逼出来的）：`analyse-e2e-execution/SKILL.md:32` 写
`node ../analyse-codegen-bug/download-sandbox-logs.mjs`（引兄弟技能目录里的脚本）——上游 Python 侧把两个
技能都 provision 进 workspace，这条才成立。迁到本 harness 时「路径可达」这一半是**真的**，「照抄能用」
这一半是假的。

**实测读数**（`createPolicy` 直测，`readOnlyRoots` = 技能根，`cwd` = 工作目录）：

| 形态 | 判定 |
|---|---|
| `read_file` 拼好的绝对路径（`<技能根>/analyse-codegen-bug/download-sandbox-logs.mjs`） | `allow` |
| `read_file` 纯相对 `../analyse-codegen-bug/download-sandbox-logs.mjs` | `ask` —— 解析成 `<工作目录>/../analyse-codegen-bug/…`，**到不了文件** |
| `read_file` 同上，但技能根只配了**单个技能目录** | `ask`（跨根读是问一句，不是拒——刀60） |
| `bash` `cd <技能目录> && node ../analyse-codegen-bug/download-sandbox-logs.mjs` | `allow` |
| `bash` `node <绝对路径>` | `allow`（逃逸判只看程序本身与 `cd` 目标，不看普通参数） |

结论：**路径可达、拼法不可照抄**——缺的是「拼成绝对路径」这一步，不是权限；所以修的是措辞，不是解析基点
（把技能目录设成执行基点等于让它越过边界根）。

**为什么不改上游那 27 处 `SKILL.md`**（下游统计：裸相对调用 20 处 + 跨技能引用 7 处 + `memory.md` 一处）：
口径修好后 `node fetch-e2e-runs.mjs` 会被拼成 `<技能目录>/fetch-e2e-runs.mjs`、`../analyse-codegen-bug/x.mjs`
会被拼成 `<技能目录>/../analyse-codegen-bug/x.mjs`，两条都对。改那 27 处是治标——system 里那句反话还在，
模型照样按它理解。**这一条是推断，不是实测**：它依赖「模型遵守新文案」，端到端验不了（要真模型跑），
能验的只有「两个口口径一致」。若日后实测发现模型仍照抄裸相对名，兜底是在下游 e2e/highcode 的跨技能那几处
加一句显式说明，不是回来放宽本仓的措辞。

**判据**（`skill-tool.test.ts` 两条）：
①返回头：必须出现 `按工作目录解析`（阳性前提：`技能目录：`），且**不再**出现 `均相对该目录`；
②两个口一致：`assembleSystemPrompt({ skill: true })` 与真实 `skill` 工具的返回头**同时**满足
`绝对路径` + `按工作目录解析` + 不含 `相对「技能目录」`（两端各有阳性前提，否则提示词没装配时阴性断言恒绿）。
**变异**：①措辞改回旧文案 ⇒ 只红①那条（其余 15 绿）；②`SKILL_PROMPT` 改回旧文案 ⇒ 只红②那条（其余 15 绿）。

## 演进：技能级 frontmatter 声明面（`K-01`，2026-11-26）

**缺口**：frontmatter 此前只读 `name` / `description`（还有 R17 的「原样保留」），技能没法声明**行为**：
「我还能用哪些名字调用」「加载我之后别再用这些工具」「我想挂哪些 hook」。

**落法**（`packages/core/src/skill/fs-provider.ts` 的 `skillDeclarationsOf`）：

| 键 | 落地程度 | 读者 |
|---|---|---|
| `aliases` / `alias` | **完整** | **一份别名表**（`provider.ts` 的 `别名表Of`）：注册表 `resolveName()` / listing 展示 / `skill` 工具白名单 / 档的 `skills` 白名单（`narrowSkills`）**全走它** |
| `disallowed-tools` / `disallowed_tools` | **声明面**：加载结果里一条**禁令**（只说不许用，**不写**「policy 不拦」——那等于教模型照用） | 模型 + 判据；配置者另外收一条 warn |
| `hooks` / `hook` | **只解析与告知**：加载结果明说「本版不执行」，同时给**配置者**一条 warn | 模型与配置者都知情 |

**冲突处置都出声**（不静默）：①别名与某个**真实技能名**相同 ⇒ 别名不生效（真名优先，否则 `skill(x)`
会指到另一个技能）；②两个技能抢同一别名 ⇒ 先列出者胜（与 first-loads 的 first-wins 同口径）；
③别名等于自身 name ⇒ 丢掉（否则 listing 会出现 `x (别名: x)`）。

**两条诚实边界**（写清，不假装）：

1. **`disallowed-tools` 不由 policy 强制**（加载结果里只给**禁令**，不写「policy 不拦」——那等于教模型照用；"不强制"这条事实只给**配置者**，走注册表 warn）。要按「当前激活的技能」去拦工具，就得有「激活态」这种**会话域状态**
   ——按原则 1 它必须进事件日志（新增事件类型 + fold 投影 + rewind/压缩的读数面），那是独立的一刀。
   本版给的是**模型可见的硬性约束**（`skill` 加载结果里那句「不要使用这些工具」），并在同一句里写明
   「policy 不替你拦」——不让人误以为有强制。
2. **`hooks` 不执行**。技能 hook 要真生效，得改 `hooks/external.ts` 的装配面（按技能激活态决定挂哪些），
   同样依赖那份激活态。本版只解析 + 在加载结果里告知「本版不执行」。

**第一轮独立审查 4 个 P1**（都已修）：

1. **别名在白名单路径整体失效**：`skill` 工具的 `allowed` 检查与 `装配技能面` 的 allowlist 都只认正名 ⇒
   带白名单的档里「用别名调用」被误判成「不在名单里」。修：先 `resolveName` 再比；allowlist 同时接受别名。
2. **通用层反向依赖具体 provider**：`skillDeclarationsOf` 原来放在 `fs-provider.ts`，而工具层为读声明面
   得 import 它 —— 违反「工具层只依赖契约」。修：把 `SkillDeclarations` / `skillDeclarationsOf` /
   `SkillMetadata` 都挪进 `skill/provider.ts`（契约层）。
3. **别名在产品面不可发现**：listing/description 不含别名，参数说明却写「须是列出的名字之一」。
   修：listing 渲染 `（别名：a、b）`。
4. **声明面对配置者静默 no-op**：`hooks` 不执行、`disallowed-tools` 不强制，写 SKILL.md 的人永远不知道。
   修：注册表 `list()` 时各给一条 **warn**；同时把「policy 不替你拦」从**模型上下文**里删掉
   （那句话等于教模型「可以照用」）。

**第二轮审查 1 个 P0 + 4 个 P1**（都已修）：①**别名在档白名单（`narrowSkills`）被 400 拦死**——那才是生产路径，
   第一版只改了工具层 ⇒ 假绿；②allowlist 过滤读**原始 metadata**（绕过冲突裁决，被裁掉的别名照样能塞技能进面）；
   ③listing 与别名表是**两套真相**（`aliasesOf` 无生产读者）；④spec 里「加载结果写 policy 不拦」与实现相反；
   ⑤「先列者胜」依赖 readdir/provider 顺序（跨文件系统 flaky）。
   收口方式：**别名表只留一份**（`别名表Of`，按 name 字典序建表 ⇒ 确定性），注册表 / `narrowSkills` /
   allowlist / listing 全走它；冲突被裁掉的别名逐条 warn。

**判据**：`packages/core/test/skill/skill.test.ts`（K-01 段 **12 条**：解析三种写法 / 别名丢自身与空 /
无声明零回归 / 别名真的能调用 / 别名撞真名 / 抢别名先列者胜（**方向**）/ 别名 × 白名单 / allowlist 认别名 /
listing 展示别名 / no-op 出声）+ `packages/core/test/agent/skill-tool.test.ts` 3 条
（禁用工具渲染成禁令且**不含**「policy」字样 / hooks 明说不执行 / 无声明零回归）。
**变异验证 12 处**逐个变红后还原：别名不解析 · 别名可抢真名 · 冲突静默 · 禁用工具不渲染 · hooks 假装执行 ·
别名在白名单处失效 · allowlist 不认别名 · listing 不展示别名 · no-op 不出声 · 模型看到「policy 不拦」·
`narrowSkills` 不认别名 · 别名表顺序随输入漂。

# 演进（2026-12-02）：插件包内 skills 来源（默认关，`DALUO_PLUGIN_SKILLS`）

**缺口**：技能此前只有文件系统来源（项目/用户/`.claude`）。CC/Wave 插件把 `skills/<name>/SKILL.md`
随包分发；不扫它们，装了插件也拿不到插件自带技能。契约与验收场景在 `spec/mods-cc.md`
（「插件包内 skills」+ AC-20..27），这里只记它对 skill 分层的影响。

**落法**：新增 `PluginSkillProvider`（`skill/plugin-provider.ts`），实现既有 `SkillProvider` 契约；
注册表与 `skill` 工具**一行都不用改**——这正是 `spec/skill.md` 决策 1「来源抽象」的价值。

- **来源**：`<configHome>/plugins/<pkg>/skills/<name>/SKILL.md`（`skills/` 下可递归，深度 ≤ 8）；
  `source = plugin:<manifest.name>`；`resourceBase` = 技能目录。
- **manifest**：skills 面认 CC `.claude-plugin/plugin.json`、Wave `.wave-plugin/plugin.json`、大罗 `plugin.json`；
  **mods 执行面不跟着扩**（Wave-only 包不进 mods loader）。
- **开关**：默认关；`DALUO_PLUGIN_SKILLS=1` 才在 FS provider **之后**注册（项目/用户同名技能先者胜）。
  关闭时零 IO、技能列表与改动前逐字一致。
- **路径**：正文/description 的 `${CLAUDE_PLUGIN_ROOT}` / `${WAVE_PLUGIN_ROOT}` 展开到包根 realpath；
  加载期不执行脚本。
- **listing**：插件来源渲染 `〔来源：plugin:<包名>〕`；项目/用户技能保持逐字不变（不替所有技能付这段 token）。
- **限额**：单文件 262144 字节、单次 200 条技能、300 个目录、`plugins/` 100 个条目、深度 8；
  越界软链/硬链/manifest/坏文件点名跳过；
  `complete:false` 只表示发现面不完整（目录/manifest 读不了或上限截断），单个坏文件不冒充「列表不全」。
  256KB 是安全上限，不是完整性承诺：`skill` 工具单次结果 60k 字符，接近上限的正文会被工具层截断。
- **边界**：插件 `agents/` 与插件自带 MCP 声明未接；依赖它们的技能在验收时显式报缺口。
  插件技能目录不在默认 `readOnlyRoots` 里：`bash` 绝对路径脚本可跑，`read_file` 读插件模板可能走跨根 ask
  （与用户级技能同款的既有边界）。
