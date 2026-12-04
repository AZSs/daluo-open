# 工具组按需激活（`V-07`）

> 状态：**accepted（2026-11-29）**。把「工具面」从全量静态装配改成**可声明的分组 + 运行时按需激活**：
> 模型先用 `load_tools` 打开一组，下一请求才看得到、才调得动。**激活是显式的会话事件**（可见即已记录），
> 不是进程内开关。未配置分组时**逐字节零变化**。

## 用户故事

- 作为**工具面很大的用户**，我要**只把当前需要的那组工具发给模型**，以便**省 token、少被无关工具干扰选择**。
- 作为**排查「模型为什么没调 X」的人**，我要**在日志里看到哪一轮、因为哪次激活而改变了工具面**，以便**不需要猜**。

## 验收场景

- AC-1：假设没有配置任何工具组，当跑一次会话，则工具面与改动前**逐字节相同**（没有 `load_tools`、没有过滤）。
- AC-2：假设配置了组 `k` 含工具 `x`，当模型调 `load_tools(["k"])`，则下一请求出现 `x`、且 `prompt/system` 事件记录新的工具名与指纹。
- AC-3：假设 `x` 所属组尚未激活，当模型直接调用 `x`，则调用被**明确拒绝**（错误结果，不执行、不产生副作用）。
- AC-4：假设一次会话已激活 `k`，当从日志重放（新进程续跑），则 `x` 仍在工具面里（激活态来自 fold，不靠内存）。
- AC-5：假设 `DALUO_TOOL_GROUPS` 是坏 JSON / 组里有不存在的工具名 / 组名非法，当启动，则 fail loud 并点名。

## Problem Statement

本仓的工具面是**装配期一次定型**的（`spec/llm-protocols.md` 的「会话初冻结」）：profile 白名单只能整份收窄，
没有「先给一小部分、需要时再展开」的机制。工具一多，模型每轮都要为全部 schema 付 token，
而且选择面越大越容易挑错工具。

AgentScope 用 meta-tool 做按需加载。本仓要有同一效果，但必须满足自己的两条硬约束：
① **可见即已记录**——工具面变了要能在日志里重放出来（不能只在进程内存里）；
② **不破坏「默认稳定前缀」**——不配置时一个字节都不变；配置后，只有**模型显式调用 `load_tools`** 才变，
且这次变更由 `prompt/system` 事件如实记录（指纹 + 工具名）。

## 决策

### 1. 分组从 `DALUO_TOOL_GROUPS` 声明（单一来源）

```json
{ "browser": ["web_fetch"], "git": ["git_commit", "worktree"] }
```

- 值是**装配面里已存在的工具名**；名字不存在 / 重复组名 / 坏 JSON ⇒ fail loud（与 profile 白名单同一条纪律）。
- **未分组工具始终可见**；一个工具出现在多个组里时，**任一所属组激活即可见**（并集）。
- 该旋钮按仓规登记（`scripts/config-registry.ts`），并在 `spec/` 落点。

### 2. 激活落事件：`tools/activated`

```ts
{ type: 'tools/activated', groups: string[] }
```

- `fold` 折出 `activatedToolGroups: string[]`（并集、去重、保序）。
- **只增不减**（v1 不做反激活）；重复激活同一组**不重复落事件**（幂等，空增量时不写）。
- 因此「新进程续跑仍激活」是日志的纯函数（AC-4），不需要额外存储。

### 3. `load_tools` 元工具（仅配置了分组时注册）

- 入参 `{ groups: string[] }`；未知组 ⇒ 错误结果并列出可用组。
- 成功：追加事件 + 返回「已激活 / 已是激活态」的分组清单。
- 工具描述写明「激活后**下一轮**才可见」——不假装当轮就能调。

### 4. 两道门（同一份激活态）

| 面 | 行为 |
|---|---|
| request | 过滤掉「所属组全部未激活」的工具；`load_tools` 本身始终可见（配置了分组时） |
| dispatch | 调未激活的工具 ⇒ `{kind:'error'}`，点明「该工具属于组 X，未激活；先调 load_tools」 |

两道门必须读**同一个** `activatedToolGroups`（来自 fold），不允许一处内存一处日志。

### 5. 前缀变更如实记

激活导致工具面变化 ⇒ 请求侧 `prompt/system` 会追加一条（既有逻辑：内容或指纹变了才记）。
这是**有意的前缀失效**：由模型显式动作触发、有日志可查。spec 里写清「这不是缓存 bug」。

## 非目标（v1）

- **不做反激活/自动休眠**：只增不减；要收回就开新会话（触发条件 = 真出现「同一会话里需要反复换组」的现场）。
- **不做按需的工具 schema 分片**（一次全给或全不给；不搞两阶段 schema）。
- **不做 UI**：分组只经配置；页面不展示激活态（日志里有）。
- **不改 profile 白名单语义**：profile 是「会话初收窄」，本机制在收窄后的集合上再分组；两者叠加，先收窄后分组。

## 实现落点

- `packages/core/src/session/event/schema.ts`：新事件（`tools/activated`）。
- `packages/core/src/session/fold.ts`：`activatedToolGroups`。
- `packages/core/src/agent/tool-groups.ts`：解析配置、分组归属、激活态查询（纯函数优先）。
- `packages/core/src/agent/request-step.ts`：过滤 + 记录（沿用 `prompt/system`）。
- `packages/core/src/agent/tool-dispatch.ts`：未激活拒绝。
- `packages/core/src/agent/tools/load-tools.ts`：元工具。
- `packages/core/src/agent/runner.ts`：读配置、装配元工具、把激活态接进 ctx。
- 测试：`packages/core/test/agent/tool-groups.test.ts`（AC-1..5）+ 既有回归。

## 演进：对抗审查收口（2026-11-29）

**P0：工具名校验只做一次**。原实现每次 run 都用 `registry.list()`（已被 profile/子代理 restrict 的）
当「存在的工具」判据 ⇒ 组里含 `write` 时，验证者（只读+shell）与子代理子集启动即抛「不存在的工具名」。
现在：**只在 `assembleTools` 的全量装配目录（任何 restrict 之前）校验一次**；runner/子 run 只解析结构、
设置可见性，不再校验工具名。

**P1-1：组门单一实现下沉到 `executeCall`**。主路径与 REPL 内层（`replExec → executeCall`）走同一个入口，
REPL 脚本不能绕过；`tool-dispatch` 只把 fold 激活集传下去，不另写一道。

**子会话边界**：验证者 / 子代理 / 角色 / workflow node **各自从空激活集开始、不继承母会话**；
子会话配置了分组时自己也能调 `load_tools`（它在配置分组时恒可见）——激活不跨会话传播。

**旁路清单与决定**：
- `daluo mcp`（无会话）：配置了分组时**不暴露分组内工具**（没有激活通道，暴露 = 永远不可用）；
  组声明也挂到 registry，客户端硬调一个未暴露的分组工具会被 `executeCall` 的组门拒绝。
- workflow 波间门的 `runCommand`：包一层组可见性检查——`bash` 被分组且未激活 ⇒ 拒绝执行（不借门绕过）。
- `daluo run --workflow` 直跑：配置在**直跑分支之前**解析（坏配置仍 fail loud，不因直跑跳过校验）。
- TUI `!` 手敲命令：用户发起，**不受组门**（组门约束的是模型面；如实记）。

**并发与幂等**：两个并发的 `load_tools(['k'])` 可能各自读到同一激活集、各写一条 `tools/activated`。
`fold` 做并集去重 ⇒ **重复事件无害**；「空增量不写」只保证**串行**调用不重复落事件（并发窗口不承诺）。

**契约**：`tools/activated.groups` 在 schema 层 `min(1)`（空事件不允许）；fold 对事件**内部**重复组也去重。

## 演进：目录校验失败时要先把已起的资源收口（2026-12-04，外部审计 `session-runtime.md`）

**问题**：`assembleTools` 的 `校验工具组目录` 排在 `mcpAssemblyFromEnv`（起 MCP 子进程）与
`resolveSessionIndex` / `resolveDocIndex`（开索引句柄）之后。它抛错时函数直接退出，调用方拿不到
`ToolAssembly` ⇒ `close()` 永不可达：MCP 子进程成孤儿、索引句柄泄漏。同类问题在 `搜索端点` 那边
已经踩过一次（提前校验修掉了），但这条**提前不了**——组值可以写 MCP 工具名，校验必须等 MCP 工具并进来。

**决定**：把收口抽成函数内 `收口()`（成功路径由调用方 `close()`、失败路径由 catch 调），
`校验工具组目录` 包进 try；抛之前先 `await 收口()` 再原样 rethrow（保留原始错误，不替换成收口错误）。

**判据**：`tool-groups.test.ts`「工具组目录校验失败 ⇒ 已注入的 LSP 被 close」——用注入面 `lsp.close`
当可观测资源，撤回源码 ⇒ `expected +0 to be 1`（装配失败把资源留在外面）。

**边界**：`lsp` 是调用方注入的，本函数只承诺「我起的我收」；`close()` 幂等性由各资源自己保证。

**补（同日第三轮对抗）**：`收口` 第一版是顺序 `await`——`lsp.close()` 一抛，后面的 MCP 与两个索引
**全都不关**（正是本函数要防的事），而且在失败路径上把 close 的错误冒出去，**盖掉**原始错误
（「工具组写了不存在的工具名」）。现在每个资源各 try 一次、全都试一遍；成功路径抛第一个 close 错误，
失败路径吞掉 close 错误保住原始错误。判据：`tool-groups.test.ts`「收口逐个试、原始错误不被盖掉」
（`lsp.close` 抛错时仍抛 `/不存在的工具名/`），撤回 ⇒ `expected … to throw /不存在的工具名/ but got 'lsp close 炸了'`。
