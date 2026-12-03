# CLI `--agent`：把 agent 装配档接到 run / chat / tui

> 状态：**设计稿（2026-12-03）**。目标是把 server `/chat` 已有的 agent 档能力扩到 CLI 三入口；
> 不改变「请求点名字、内容由目录提供」的契约，也不把 HTTP 的 400 语义搬进 CLI。

## 用户故事

- 作为**在终端里工作的人**，我要在 `daluo run/chat/tui` 启动时用一个已有 agent 档，以便模型/工具/MCP/技能/正文/子代理按档生效，而不是每个入口都去改 env。
- 作为**大罗维护者**，我要 CLI 与 server 共用同一份档解析与收窄逻辑，以便两边不会在「mcp: [] 收不收插件工具」「未知档怎么报」这类细节上漂。

## 入口与参数

- 语法：`daluo run "<prompt>" --agent <name>`、`daluo chat --agent <name>`、`daluo tui --agent <name>`。
- `--agent` 进共享 `VALUE_OPTIONS`；缺值、重复给、未知档、坏档都按**输入错误 42** 处理（与 `--persona`/`--resume` 缺值同档），不进入 runner、不产生 LLM 调用。
- 档名解析根：`agentProfileRoots(cwd, configHome, env)`——user → project → plugin；插件档名是 `<plugin>:<path>`。
- 不带 `--agent`：与改动前逐字一致（不扫描 agent 根、不改模型/工具/正文）。

## 档的应用语义

| 项 | 规则 |
|---|---|
| 模型 | 优先级：会话内显式切换/日志模型 > `档.model` > 设置/env 缺省；`model: inherit` = 不覆盖 |
| 工具 | `档.tools` 只做收窄（未知工具名 ⇒ 42）；`档.disallowedTools` 做减法；`tools:"*"` = 不收窄 |
| MCP | `档.mcp` 只做选择：省略 = 全部；`[]` = 一个 MCP 工具都不留；数组 = 只留声明的 server（含插件 server）；未知 server ⇒ 42 |
| 技能 | `档.skills` 只做选择：省略 = 全量；`[]` = 没有 skill 工具/listing；数组 = 只留名单；未知技能 ⇒ 42 |
| 正文 | `档.prompt` 作为 `extraSystem` 注入；`coreSystem`（人格）优先且不被档替换 |
| 子代理 | `档.subagents` → `subagentRoles`；插件档只允许同插件；未知/跨 scope ⇒ 42 |

## 与 server `/chat` 的差异

| 面 | server `/chat` | CLI `--agent` |
|---|---|---|
| 错误形态 | HTTP 400 + `bad-request` | 进程退出码 42 + 可读错误 |
| 生命周期 | 每请求按 `agentProfile` 重新解析 | 启动时解析一次；TUI/chat 会话内不自动重读（下一次启动生效） |
| 档名来源 | 请求体 | 命令行 `--agent` |
| 无点名的请求 | 不扫 agent 根 | 不传 `--agent` 不扫 |
| 共享逻辑 | 必须复用同一份 `applyAgentProfile`（收窄/错误文案） | 同左 |

## 验收场景

- AC-1：假设 `--agent <name>` 指向一个声明 `model/tools/prompt` 的项目档，当 `run` 启动，则 mock LLM 收到的请求体模型 = 档模型、工具面 = 档白名单、system/extraSystem 含档正文；不带 `--agent` 时三者与改动前逐字一致。
- AC-2：假设 `chat`/`tui` 用 `--agent` 启动，则会话装配使用同一份档；`chat` 每轮仍用该档，TUI 首轮即生效；不带 `--agent` 零变化。
- AC-3：假设 `--agent` 缺值、档名不存在、档解析失败，当启动，则退出码 42、错误点名档名/可用档、零 LLM 调用。
- AC-4：假设档声明 `tools` 含未知工具或 `tools:"*"`，当启动，则未知 ⇒ 42、`"*"` ⇒ 不收窄；`disallowedTools` 真能做减法。
- AC-5：假设档声明 `mcp: []`/`[server]` 且装配面含插件 MCP，当启动，则 `[]` 连插件 MCP 工具一起收掉、`[插件server]` 可用、未知 server ⇒ 42。
- AC-6：假设档声明 `skills: []`/`[skill]`，当启动，则 `[]` 不注册 skill 工具/不注入 listing、`[skill]` 只留该技能、未知技能 ⇒ 42。
- AC-7：假设插件 agent 档被 `--agent <plugin>:<name>` 选中，则 user/project 的 plain 档不遮蔽它；`subagents` 跨 scope ⇒ 42，同插件可用。
- AC-8：假设抽取共享 `applyAgentProfile` 后跑 server `/chat` 现有 agent 档测试，则行为与抽取前逐字一致（400 文案、零 LLM、三态收窄都不回归）。

## 实现切片

1. `p2-cli-spec`：本文件 + `check-spec-scenarios` 绑定（测试文件在实现 commit 一起加）。
2. `p2-cli-core`：core 抽 `applyAgentProfile`（模型/工具/MCP/技能/正文/子代理）；server 改用它，先锁 server 回归。
3. `p2-cli-wiring`：`--agent` 进 `VALUE_OPTIONS`；run/chat/tui 解析并传给 `setupSession`；错误码 42；mock LLM 请求体断言。
4. 每 slice 完成后 Claude Code 对抗测试，再提交。

## 不做/边界

- 不做会话内 `/agent` 切换（`--agent` 是启动期决定；TUI 的 `/model` 仍可切模型）。
- 不做 GUI agent 选择器、ACP 入口、managed/远程档。
- 不把 server 的 HTTP 400 语义搬进 CLI；CLI 错误码统一 42。
- 档不重读：TUI/chat 运行中改档文件，下一次启动生效（与 server 每请求重读不同，如实记）。
