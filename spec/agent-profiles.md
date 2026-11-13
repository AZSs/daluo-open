# agent 装配档：请求只点名字，档内容由目录提供

> 来源：外部产品接入清单第 2 条「请求级的 agent 装配选择」（2026-11-13）。用户裁定走
> **A 方案**：请求里只带**档名**，档内容（persona / 模型 / 工具 / MCP 子集）放在项目目录的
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
subagents: [log-digger]
---
你是根因分析 agent。只读，不改产物；每条结论要挂证据。
```

- **目录顺序**：用户级 `<configDir>/agents` 先，项目级 `<root>/.daluo/agents` 后；**同名先者胜**
  （用户能覆盖项目里的档，与技能发现同一口径）。目录不存在不算错（没有档 = 没有这个能力）。
- **frontmatter 键**（只有这五个，拼错/多写**抛**，因为拼错的表现是「静默不生效」）：
  `description`（人对人）、`model`（压过会话模型）、`tools`（白名单名字）、`mcp`（MCP server 子集）、
  `subagents`（可派的具名子代理角色）。
  - 列表三种写法都认：块式 `- a`、内联 `[a, b]`、逗号分隔。
  - 空列表 / 空档 / 超过 64KB 一律抛——空列表写成 `tools:` 几乎总是漏写内容。
- **body 进 `extraSystem`**（per-run 附加指令），**不替换** `coreSystem`：档是「这次任务的职责」，
  不是「换一个人格」（人格系统走 `personaId` 那条独立的路）。

### 四样能力，一样比一样靠下

| 档里写的 | 生效处 | 边界 |
|---|---|---|
| body | `RunInput.extraSystem` | 与参考指令拼接，不替换身份 |
| `model` | `RunInput.llm.withModel(...)` | **压过** `/session-model`：模型是该 agent 的固有属性，不是会话偏好 |
| `tools` | `RunInput.tools` + `RunInput.toolAllowlist` | 缺名 ⇒ 400（不静默少给） |
| `mcp` | `narrowMcpTools` | 只收窄**工具面**；server 仍会连（见 v1 边界） |
| `subagents` | `RunInput.subagentRoles` | 每个角色的 persona/工具/模型来自同名档 |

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

### 错误一律 400，且发生在**装配之前**

未知档名、档里点名了不存在的工具 / 不存在的 MCP server：`json(400, { code: 'bad-request' })`，
**一次 LLM 调用都不发生**。这些是「请求点名的档有问题」，让模型跑一轮再报错只会白烧一次调用。

## 判据

- `packages/core/test/agent/profile.test.ts`：解析（三种列表写法 / 未知键 / 空值 / 超长）、
  目录先者胜、`narrowTools` 缺名抛、`narrowMcpTools` **最长前缀**匹配（`mcp__a__b` 与 `mcp__a` 并存时）、
  `profileSubagentRoles` 转换。
- `packages/core/test/agent/tool-allowlist.test.ts`：模型面收窄 + **派发面调不动**（模型硬调被挡的名字
  ⇒ 「未注册工具」，日志里零 `tool/call`）+ goal / verify_work 两处联动（**带对照**：不传白名单时那两条
  判据必须红——否则绿是空判据）。
- `packages/server/test/chat-agent-profile.test.ts`：端到端四样生效 / 不带档逐字不变 /
  未知档名 400 且零调用 / 档里工具点不着 400 且零调用。

## v1 边界（如实记）

- **MCP 仍全连**：档只保证「模型看不见别的 server 的工具」。按档不连要动装配缓存与 `close()` 收口
  （装配是进程级一份），等真出现「账面上的 MCP 连接数」需求再改。
- **声明了 `tools` 白名单 ⇒ 这一轮的 agent 派不了子代理**：`subagent` 不在装配目录里，白名单点不着它。
  想保留子代理能力，就别在档里写 `tools`（只写 `subagents` 时子代理照旧可用）。
- **档名只到「项目目录」这一层**：没有 managed/插件级档，也没有档继承/叠加。
- **不新增 env 旋钮**：档的选择是**请求级事实**（这一次调用是哪个 agent），写在请求体里；
  `DALUO_AGENT_PROFILE` 之类进程级默认值会让「同一进程里两种 agent 混跑」这件事失去表达方式。

## Out of Scope

- **档内联 MCP server 配置**：参考项目 `claudecode` 的 `loadAgentsDir.ts` 允许 `mcpServers` 写内联配置
  （url/headers/凭据）。**有意不抄**：档是项目目录里的文件，跟着仓库走——内联凭据会随提交进 git，
  而 MCP 连接是装配面（`mcpAssemblyFromEnv`）的事，档只**选择**已声明的 server。
- **`disallowedTools` 黑名单**：同上参考实现有它；本仓立场是「硬编码的黑板单正是要消灭的形态」
  （白名单之外一律不可见，不需要第二份否定清单）。
- **档改权限档**（`spec/permission-*.md`）：权限是「谁能做什么」的横切事实，不该被请求体点名改写。
- **按档换技能白名单**：技能发现是每次 run 一份（跟着工作区走），暂不做档级过滤。

## 参考实现（对照，2026-11-13 读）

`claudecode` 的 `src/tools/AgentTool/loadAgentsDir.ts`：schema 含 `description` / `tools` /
`disallowedTools` / `skills` / `mcpServers`（string 引用**或**内联配置）/ `model`（支持 `'inherit'`）/
`effort` / `permissionMode` / `maxTurns`；目录分 user / project / managed 三级。本实现取它三处：
①「请求点名字、内容在目录」②目录分级 + 先者胜 ③frontmatter 键拼错要响。
两处有意不取：内联 MCP 配置、`disallowedTools`（见 Out of Scope）。
