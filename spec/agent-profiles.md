# agent 装配档：请求只点名字，档内容由目录提供

> 来源：外部产品接入清单第 2 条「请求级的 agent 装配选择」（2026-11-13）。用户裁定走
> **A 方案**：请求里只带**档名**，档内容（persona / 模型 / 工具 / MCP 子集 / 技能子集）放在项目目录的
> 文件里。理由：产品侧接入方（如缺陷分析器）要的是「按 agent 类型走不同装配」，而不是
> 把一套装配 JSON 从每个请求里塞进来——装配是产品资产，该跟项目一起版本化。
>
> 承接：`spec/tool-registry.md`（`restrict()` 的机制）、`spec/subagent-roles.md`（同一份白名单
> 既定义主 agent 也定义子代理角色）、`spec/llm-transport.md`（同一批 `/chat` 请求级字段）。

## Problem Statement（实测）

`/chat` 的请求体能改的东西只有 `prompt` / `images` / `meta` / `llmHeaders`（`spec/llm-transport.md`
演进节）与 `model`（会话级）。**装配面一个都改不了**：

1. **工具面是进程级一份**：`deps.buildTools()` + 决策点装配产出 `plugins.tools`，每个请求拿到的是
   同一份 31 个工具。想给「只看日志的取证 agent」只给 `bash/read_file/grep`，产品侧只能自己起第二个
   服务进程。
2. **模型只能是会话级**：`/session-model` 改的是整条会话的下一个请求，不是「这一次」。分类用便宜
   模型、深挖用强模型这种**同一会话内按 agent 类型切换**做不到。
3. **system 附加指令没有入口**：`extraSystem` 是 `RunInput` 的字段，但服务端只喂 `REFERENCE_PROMPT`。

## Solution

### 档文件：`.daluo/agents/<name>.md`

```
---
description: 从缺陷单到根因（只读）
model: cheap-classifier
tools: [read_file, grep, bash]
mcp: [jira]
skills: [analyse-codegen-bug]
subagents: [log-digger]
---
你是根因分析 agent。只读，不改产物；每条结论要挂证据。
```

- **目录顺序**：用户级 `<configDir>/agents` 先，项目级 `<root>/.daluo/agents` 后；**同名先者胜**
  （用户能覆盖项目里的档，与技能发现同一口径）。目录不存在不算错（没有档 = 没有这个能力）。
- **目录组成可声明**：`DALUO_AGENT_PROFILE_USER=0` ⇒ **只读项目级**（本项目独占这套 agent）。
  为什么需要它：先者胜意味着家目录里一份同名调试档会**静默**顶掉项目里那份——开发者本机能跑、
  容器里是另一套工具面/模型/提示词，而成本归因（`feature-phase-name`）跟着漂、没有一处说清用了哪份。
  判定只有一处（`agentProfileRoots`），坏值 fail loud。
- **每 run 读一次**，不缓存（不做 mtime 失效）：档是几十行的 prompt 文件，`read` 的 IO 相对一次
  LLM 调用可忽略；换来的是「改 prompt → 下一轮立刻生效，不用重启服务」。
  切根（`invalidate()`）因此天然正确：路径每一轮都从 `deps.root()` 现算。
- **按名直读，不扫全目录**（`loadAgentProfile`）：每 run 只 parse 这一档（+ 它声明的子档）。
  `loadAgentProfiles`（扫全目录 + parse 每一个）只用于**能力盘点与报「可用：…」**，且那一步用
  `listAgentProfileNames`（只 `readdir`、不 parse）。理由是**爆炸半径**：9 个 agent 是彼此独立的
  工作流，`bug-analysis.md` 里拼错一个键不该让 `bug-fix` 的请求也 400。
- **能说清「用了哪一份」**：`AgentProfile.source` 是命中的真实文件路径，`AgentProfile.scope`
  （`user` / `project`）由 `agentProfileRoots` 给出、`loadAgentProfile` 在循环里**顺手带上**；
  `/chat` 响应里的 `agentProfile: { name, scope }` 只回档名与层级，不回绝对路径（同 `logFile` 的理由）。
  **`scope` 不许从 `source` 反推**：`dirname(source) === join(configDir, 'agents')` 依赖三个没写进
  任何契约的前提（拼接结果逐字相同、无尾斜杠差异、无 symlink / 大小写差异），任一处不成立就静默
  判成 `project`——而那正是「看起来正常」的值，判错了没人会发现。能结构性给出的信息不靠字符串反推。
- **frontmatter 键**（只有这六个，拼错/多写**抛**，因为拼错的表现是「静默不生效」）：
  `description`（人对人）、`model`（本档的模型）、`tools`（白名单名字）、`mcp`（MCP server 子集）、
  `skills`（技能发现面子集）、`subagents`（可派的具名子代理角色）。
  - 列表三种写法都认：块式 `- a`、内联 `[a, b]`、逗号分隔。
  - 空档 / 超过 64KB 一律抛；`tools: []` 也抛（空工具面没有意义，几乎总是漏写）。
  - **`subagents` 三态**（对齐 `meta` 的先例）：**省略 = 继承**进程级的 `subagentRoles`；
    **`[]` = 显式清空**（这个档不许派任何角色）；**数组 = 覆盖**。「我明确不要」与「我没说」是两件事。
  - **`mcp` 两态**：**省略 = 全挂**；**`[]` = 一个 MCP 工具都不挂**。后者是最省的一档（内置工具与
    技能照常），不是写错——尤其在「档只能筛 MCP、不能重装配」的架构下，「挑零个」是唯一能表达
    「这个 agent 不碰任何 MCP」的方式。
  - **`skills` 三态**（与 `mcp` 同形，见下一节「技能面」）：省略 = 全量；`[]` = 这个档没有技能面
    （skill 工具不注册）；数组 = 只认这几个。点名了**发现不到**的技能 ⇒ 抛。
- **body 进 `extraSystem`**（per-run 附加指令），**不替换** `coreSystem`：档是「这次任务的职责」，
  不是「换一个人格」（人格系统走 `personaId` 那条独立的路）。

### 档里的字段，一样比一样靠下

| 档里写的 | 生效处 | 边界 |
|---|---|---|
| body | `RunInput.extraSystem` | 与参考指令拼接，不替换身份 |
| `model` | `RunInput` 里这一轮的模型 | 优先级 **会话内显式切换 > 档 > 设置缺省 > 客户端自带** |
| `tools` | `RunInput.tools` + `RunInput.toolAllowlist` | 缺名 ⇒ 400（不静默少给） |
| `mcp` | `narrowMcpTools` | 只收窄**工具面**；server 仍会连（见 v1 边界）。`[]` = 一个都不挂 |
| `skills` | `narrowSkills` → `RunInput.skillAllowlist` | 三态（省略/`[]`/数组）；三个出口一起收，缺名 ⇒ 400 |
| `subagents` | `RunInput.subagentRoles` | 三态（省略/`[]`/数组）；每个角色的 persona/工具/模型来自同名档 |

**`model` 为什么档压不过会话**：`/session-model` 是人对**这条会话**的当下意图（「这个活儿太大，换强的」），
档是产品写死的 agent 属性。档一律压回，用户刚切的模型下一轮就静默失效——他不会再切一次，只会以为坏了。
反过来档压得过设置缺省与客户端自带：那两项不是针对这一轮的决定。

### 硬约束：档只**筛工具**，不重新装配资源

装配（`assembleTools`）是**进程级一份**：它 spawn MCP 子进程、起 LSP server、开 sqlite 索引。
如果「每个档一份装配」，9 个档就是 9 组 MCP 子进程 + 9 个 sqlite 句柄——产品侧的 worker 槽位
（`worker_slots.py` 的三层闸门）会形同虚设。

所以档做的是**对同一份 `tools` 数组的过滤视图**：一份进程级 `ToolAssembly` 按档取子集，
切档的成本是一次 `filter`。收益是 `assembleTools` 一行不用改、切档零连接开销。

代价如实记：**档改不了 MCP server 集合，只能挑子集**（`mcp: [jira]` 保证模型看不见别的 server 的工具，
但那些 server 仍被连着）。见 v1 边界与 Out of Scope 的「多份装配」。

### 白名单必须收两层（这一条是安全面，不是便利面）

`tools` 白名单**同时**喂给 `RunInput.tools`（装配目录）与 `RunInput.toolAllowlist`（全量过滤）：

- 只收装配目录不够——**工厂工具**（`subagent` / `workflow` / `goal` / `skill` / `team` …）是
  `AgentRunner.run()` 内部按开关注册的，装配方在 `tools` 里根本够不到它们。只做上游收窄，
  「这个 agent 只能读文件」的档**仍然拿得到派子代理、改文件的手段**，而那是安全面。
- `toolAllowlist` 在 `registry.restrict()` 上装一次谓词：模型面（`schemas()`）、派发面（`get()`）、
  完成门的动作工具推导（`registry.list()`）三处一次性一致。

**完成门联动**（同一个「不能要求 harness 提供不了的手段」原则，`spec/a2-plan-goal.md` 已有先例）：

- 白名单挡掉 `goal` ⇒ 不因「目标未表态」判 `goal-incomplete`（否则会话里已有活跃目标时，档会把 run
  拦死在门口——模型拿不到表态手段）。
- 白名单挡掉 `verify_work` ⇒ 不要求「独立验证」；**命令级验证门照旧**（那条靠 `bash`，挡没挡得看白名单）。

**工厂工具可点名的范围（只在真有角色时放行）**：`subagent` / `subagent_send` / `subagent_stop` 由 runner
内部注册，装配目录里没有它们，所以 `tools` 里直接写会命中「工具点不着」。为此 `narrowTools` 接受一份
**允许点名**清单，chat-routes 只在**这一轮的最终角色非空**时给它这三个名字。

### 技能面必须**三个出口一起收**（2026-11-13 补）

技能面有三个独立的出口，都从 registry 直接读、彼此不通气：

| 出口 | 位置 | 收窄方式 |
|---|---|---|
| listing | `runner` 的 `skillCandidates` → `renderSkillListing` | 过滤候选（`skillAllowlist`） |
| 工具 description | `skill.ts` 的 `可用技能：…` | `SkillToolOptions.allowed` |
| 加载面 | `skill.ts` 的 `registry.get(name)` | 同上——名单外 ⇒ `kind: 'error'` |

**只收 listing 是假绿**：显示面变了、行为没变。模型从 description 或历史里知道那个名字，照样
`registry.get` 到正文。所以 `allowed` 同时喂 description 与 run，三处同源于「过滤后的候选」
（`runner` 传 `skillCandidates.map(c => c.name)`），不是各自去 `registry.names()`。

**`skills` 非空 ⇒ 自动放行 `skill` 工具**：它是 runner 内部注册的工厂工具，而 `tools` 白名单会挡掉
一切不在里面的工具。档写 `tools: [read_file]` + `skills: [a]`（最常见的形态：只读 + 只认一个技能）
时若不放行，结果是**技能工具被挡、`skills` 白名单静默作废**。与 `subagent` 那一组同一条纪律：
按档真实声明的内容放行，`skills: []` 与省略都不放行。

**校验在装配方，不在 runner**：`narrowSkills` 在 chat-routes 里跑（`deps.buildSkills()` 已经建好，
多了 `list()` 一次），错误走 `400` + `零 LLM 调用`，与工具白名单/MCP 子集完全一致。放 runner 里抛
的话，那时 SSE 头可能已经发出——用户只看到一条 failed run 加断流，看不出「档里写错一个技能名」。
代价如实记：声明了 `skills` 的档会扫两次发现面（校验一次、runner 开跑一次）；省略 `skills` 的档
一次都不多。

**点名了发现不到的技能必须抛**（`narrowSkills`），不能静默取交集。两种成因表现一样、修法完全不同：
①名字写错；②**那个技能的根这次没读**——`DALUO_SKILL_USER=0` 摘掉了用户级根，或 `DALUO_SKILL_ROOTS`
没配上。错误消息两部分都要说（「发现到：…」+ 提示 `DALUO_SKILL_USER=0`），否则「这个档少给了
几个技能」这件事没有任何观测面——模型只是不知道那个技能存在。

### 权限逃逸面：`subagents: []` × 点名 `subagent` ⇒ 400（独立一条 ★）

纯结构判定，**不是**对自然语言 prompt 做角色名匹配：`tools` 含 `subagent` **且** `subagents === []`。

- 角色非空（档 `subagents` 或继承来的进程级角色）⇒ 放行，`subagents: [x]` 的档才能真的派 `x`。
- 角色为空（`subagents: []`）⇒ **不放行**：否则 runner 会注册一个没有角色白名单的 `subagent`
  （`role` 参数退化成自由字符串），「只读档」就能派一个子代理去跑 `bash`——白名单就白写了。
  这时档若仍写了 `tools: [subagent]` ⇒ 400（fail loud，而不是悄悄少给）。

**为什么它必须是一条独立判据**：曾把它埋进「`subagents` 三态」那一例当子断言。那样实现坏了可能是
「可选角色」那条先红，**定性就糊了**——看起来像语义问题（角色没继承），实际是权限面塌了一个口子。
独立成例后变异才做得干净：去掉这条检查 ⇒ 断言「role 枚举无约束」时红，红的理由直指逃逸面。

### 错误一律 400，且发生在**装配之前**

未知档名、档里点名了不存在的工具 / 不存在的 MCP server / **发现不到的技能**：
`json(400, { code: 'bad-request' })`，**一次 LLM 调用都不发生**。这些是「请求点名的档有问题」，
让模型跑一轮再报错只会白烧一次调用。

**400 的正文不回服务器绝对路径**（同 `spec/web-static.md` 的 404：别把服务器目录结构告诉调用方）。
`loadAgentProfile` 把真实文件路径作为 `source` 传给 `parseAgentProfile`（报错要能定位到文件），
于是「超 64KB」「空档」两类错误的消息里带绝对路径，而「未知键」「未知档名」只带档名——**漏得还不一致**，
自查时最容易漏掉的就是「只有两种错误漏」这种。

修法在**出口一处**（`redactServerPaths`，`packages/server/src/redact-paths.ts`），不逐个 throw 点改：
一处管全部、将来加新错误类型自动覆盖，core 也不必知道谁是 workspace / configDir。把 `<root>` /
`<configDir>` 前缀换成 `<workspace>` / `<config>`（**长的先换**——configDir 可能落在 root 之内），
**保留相对后半段**：可定位性不能一起脱掉，否则「哪个档写坏了」又得靠猜。
替换按**路径边界**做（前缀后必须紧跟分隔符或结尾），不是纯子串：`/Users/z/code` 不许吃
`/Users/z/codegen/x.md`（那会得到 `<workspace>gen/x.md`——失真，不是脱敏）。本调用点触发不了
（错误里的路径都来自 `join(dir, name + '.md')`），但它是导出函数，边界语义该由替换器负责。

## 判据

> 写这一节的判据时先守一条通用约定：**阴性断言必须配对阳性前提**（断言「不存在 / 未发生」时，
> 同一例内先证明「流程真的走完了」）——见 `spec/gate-red-proof.md` 的同名演进节。

- `packages/core/test/agent/profile.test.ts`（22 例）：解析（三种列表写法 / 未知键 / 空值 / 超长 /
  `subagents: []`、`mcp: []`、`skills: []` 是「显式挑零个」而 `tools: []` 仍抛）、目录先者胜、
  `narrowTools` 缺名抛（含**允许点名**的放行）、`narrowMcpTools` **最长前缀**匹配（`mcp__a__b` 与
  `mcp__a` 并存时）、`narrowSkills` 三条（三态 / 缺名抛且点出两种成因 / 一个技能都没有时「点名」与
  `[]` 是两件事）、`profileSubagentRoles` 转换；`loadAgentProfile` 四条（**坏档不连坐**：
  `bug-analysis.md` 写坏了，`bug-fix` 照读，同一目录下 `loadAgentProfiles` 对照着抛；同名先者胜且
  `source` 指过去；找不到时报的「可用：…」不受坏档影响；档名带路径抛；`scope` 跟着命中的那一层）、
  `agentProfileRoots` 两条（缺省两级 / `DALUO_AGENT_PROFILE_USER=0` 只项目级且 scope 仍是
  `project` / 坏值 fail loud）。
- `packages/core/test/agent/skill-tool.test.ts`（15 例，其中 4 条是技能白名单）：listing 的
  单条/总预算与按行截断；`装配技能面` 三态（**`[]` ⇒ 一条候选都没有、不造工具、listing 也不注入**，
  这条钉住「`[]` 不许被 `allowlist?.length > 0` 抹成省略」）+ 无注册表 ⇒ 空面；`allowed` 收
  description（**带阳性前提**：不给它时两个技能都在）、`allowed` 挡加载面（名单外 ⇒ `error`、
  registry 里**确实有**那个技能以保证拒绝来自白名单、「可用：」段只列名单内）。
- `packages/core/test/agent/tool-allowlist.test.ts`：模型面收窄 + **派发面调不动**（模型硬调被挡的名字
  ⇒ 「未注册工具」）+ goal / verify_work 两处联动（**带对照**：不传白名单时那两条判据必须红——
  否则绿是空判据）。判定本体已搬到 `agent/tool-allowlist.ts` 的 `工具面闸门`，这四条判据跑的是
  同一条路的端到端行为（抽出去不改语义的反证）。
- `packages/server/test/redact-paths.test.ts`（4 例）：前缀换掉但后半段保留 / **`configDir` 在 `root`
  之内时长的先换**（否则 `<config>` 永远出不来）/ **前缀必须有路径边界**（`/Users/z/code` 不吃
  `/Users/z/codegen`，带正向对照）/ 极端前缀不动手（`root === '/'`、尾斜杠、缺项）。
- `packages/server/test/chat-agent-profile.test.ts`（端到端，17 例，★ = 安全面 / 架构约束）：
  ①四样生效 ②不带档逐字不变 ③未知档名 400 且零调用（消息带可用档名）④档里工具点不着 400 且零调用
  ⑤会话内切过的模型压过档 ⑥**档每 run 读**（改文件下一轮立刻生效）⑦`subagents` 三态
  **★ ⑧权限逃逸面**（`tools: [read_file, subagent]` + `subagents: []` ⇒ 400，独立一条）
  **★ ⑨`mcp: []`**（⇒ 200、这一轮零 `mcp__*` 工具、内置工具照常在）
  **★ ⑩档不放大资源**：两个不同档并发跑，`ps` 里 MCP 子进程**只有 1 个**
  ⑪切根后读**新根**的档（B 根没有同名档 ⇒ 400，切回 A 又读到 A 的）
  **★ ⑫别的档写坏了不影响本档**  **⑬响应说清用了哪一份档**（`agentProfile.scope` = `project` / `user`）
  **★ ⑭400 不回绝对路径**（空档与超限档两类，断言不含 `root` / `configDir` 子串，**但含档名**）
  **★ ⑮`skills` 收技能面**：`[context:skill]` 条数与 `skill` 工具的 `可用技能：` 集合**都精确等于**
  名单（不是 ≤）；同一例里带工具白名单 `[read_file]` ⇒ 工具面是 `read_file + skill`（钉住「技能面
  非空时放行 `skill` 工具」，否则 `skills` 白名单静默作废）
  **★ ⑯`skills: []`** ⇒ 这一轮**没有 `skill` 工具**、listing 不注入（带阳性前提：不声明时有）
  **★ ⑰`skills` 点名发现不到的技能 ⇒ 400 且零调用**（消息含「发现到：…」与 `DALUO_SKILL_USER=0` 提示）。
- 变异验证（每条判据都要能真红）：把档解析结果缓存成进程级一份 ⇒ ⑥⑪红；`档可提名` 改成恒继承 ⇒
  ⑦⑧红；runner 侧 `subagentRoles` 强制继承 ⇒ ⑦红；装配缓存去掉 `??=`（每请求一份装配）⇒ ⑩红
  （`expected 2 to be 1`）；`mcp` 的 `listOf` 去掉「允许空」⇒ `mcp: []` 在解析层就 400，⑨红
  （core + server 双红）；`loadAgentProfile` 退回全量扫 ⇒ ⑫红；`agentProfileRoots` 忽略
  `DALUO_AGENT_PROFILE_USER` ⇒ ⑬红；`scope` 恒填 `project` ⇒ ⑬红；400 出口去掉
  `redactServerPaths` ⇒ ⑭红；`redactServerPaths` 改成短前缀先换 ⇒ 纯函数那条红；`档可提名` 恒放行 ⇒ ⑧红（`expected 200 to be 400`）。
  ——**⑨那条变异暴露过一个假绿**：`mcp: []` 在解析层抛时请求直接 400、请求体为空，「没有 MCP 工具」
  自动成立，判据绿得毫无意义；所以 ⑨ 先断言 `status < 300`。
- **技能白名单的变异（六条，每条只红在对应那条）**：①description 恒用 `registry.names()`
  （`allowed` 只收 listing）⇒ ⑮红在 description 段、`skill-tool` 的 `allowed 收 description` 红；
  ②`run` 里去掉名单拦截 ⇒ 只红 `allowed 挡加载面`（其余 12 例绿）；③`narrowSkills` 不抛（静默取交集）
  ⇒ core 两条 + ⑰红；④`装配技能面` 把 `[]` 当省略（`allowlist?.length > 0`）⇒ `装配技能面` 三态
  那条红 + ⑯红；⑤chat-routes 不把 `skillAllowlist` 传进 runner ⇒ ⑮⑯红；⑥技能面非空时不放行
  `skill` 工具 ⇒ 只红 ⑮（工具面少了 `skill`）——第 ⑥ 条正是「安全面之外的活缺陷」：它不报错、
  不告警，只表现为「档写了 `skills` 却一个技能都加载不了」。

## v1 边界（如实记）

- **MCP 仍全连**：档只保证「模型看不见别的 server 的工具」。按档不连要动装配缓存与 `close()` 收口
  （装配是进程级一份，见上面的硬约束），等真出现「账面上的 MCP 连接数」需求再改。
- **档要在 `tools` 里点名工厂工具才有派活入口**：`tools` 写了白名单却不含 `subagent`，这一轮就派不了
  子代理（工厂工具由 runner 内部注册，装配目录里看不见）。想让「5 个取证子 agent」的档工作，
  就在 `tools` 里写 `subagent` **并**给出非空 `subagents`。
- **档名有项目/用户/插件三层**：插件 agent 走 `<plugin>:<相对路径>` 命名空间（`spec/plugins-agents-mcp.md`），只由 server `/chat` 的 `agentProfile` 选中；CLI/run/tui 仍没有 `--agent` 入口。没有 managed 档，也没有档继承/叠加。
- **档名不来自 env 旋钮**：档的选择是**请求级事实**（这一次调用是哪个 agent），写在请求体里；
  `DALUO_AGENT_PROFILE` 之类进程级默认值会让「同一进程里两种 agent 混跑」这件事失去表达方式。
  唯一的旋钮是 `DALUO_AGENT_PROFILE_USER`，它管**读不读用户级目录**（装配面），不碰档内容、不选档。
- **每 run 只读 1 份档**：`loadAgentProfile` 命中即返回，只有请求的档 + 它声明的子档被 parse；
  全量扫（`loadAgentProfiles`）不再出现在每 run 路径上。

## Out of Scope

- **每个档一份独立装配**（`assembleTools` 按档跑）：能让「只连这个档要的 MCP server」成立，但代价是
  每档一组 MCP 子进程 + 一个 sqlite 句柄，且 `close()` 要按档收口。**v1 明确不做**——档只筛工具视图。
- **档内联 MCP server 配置**：参考项目 `claudecode` 的 `loadAgentsDir.ts` 允许 `mcpServers` 写内联配置
  （url/headers/凭据）。**有意不抄**：档是项目目录里的文件，跟着仓库走——内联凭据会随提交进 git，
  而 MCP 连接是装配面（`mcpAssemblyFromEnv`）的事，档只**选择**已声明的 server。
- **`disallowedTools` 黑名单**：同上参考实现有它；本仓立场是「硬编码的黑板单正是要消灭的形态」
  （白名单之外一律不可见，不需要第二份否定清单）。
- **档改权限档**（`spec/permission-*.md`）：权限是「谁能做什么」的横切事实，不该被请求体点名改写。

## 参考实现（对照，2026-11-13 读）

`claudecode` 的 `src/tools/AgentTool/loadAgentsDir.ts`：schema 含 `description` / `tools` /
`disallowedTools` / `skills` / `mcpServers`（string 引用**或**内联配置）/ `model`（支持 `'inherit'`）/
`effort` / `permissionMode` / `maxTurns`；目录分 user / project / managed 三级。本实现取它三处：
①「请求点名字、内容在目录」②目录分级 + 先者胜 ③frontmatter 键拼错要响。
两处有意不取：内联 MCP 配置、`disallowedTools`（见 Out of Scope）。
