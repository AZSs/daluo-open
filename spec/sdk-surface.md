# SDK 公开面：策展入口 + 内部入口（A3 后半）

> 状态：**accepted（已实现，2026-09-13）**。能力差距审计 A3 的后半——审计原话是「先定义**稳定 SDK 契约** + 编译产物（core 现在直接裸发源码，API 面无法冻结）」。编译产物（`build:sdk` / `verify:sdk`）此前已完成，本文件是**契约**那一半。
> 实现：`packages/core/src/index.ts`（策展入口）+ `packages/core/src/internal.ts`（内部入口）+ `packages/core/package.json` 的 `exports["./internal"]` + `test/sdk-surface.test.ts`（结构门）。

## Problem Statement

收窄前 `index.ts` 是 45+ 条 `export *`——**「公开面」不是任何人决定的，是没人拦着**。而 `exports` 只开了 `"."`（子路径全封），于是「core 的内部实现」和「对外契约」被迫挤在同一个门里。实测（2026-09-13，逐符号对仓库内 `@daluo/core` 的真实引用）：

| | 收窄前 |
|---|---|
| 导出总数 | 368（运行时 **226** + 纯类型 142） |
| 仓库内被**别的包**真正引用 | 48（其中运行时 38） |
| 未被任何包引用的运行时成员 | **188**（占运行时面 83%） |

`api-surface.json` 的快照只让变化**可见**，不代替决策——它自己的 `note` 就写着「要不要收窄仍未决策」。

**为什么是现在做**：外部消费者为 **0**。今天收窄是免费的；等有人在 npm 上装了它再收窄，就是 breaking change。这道题只会越来越贵。

## Solution

**两个入口，一份契约。**

| 入口 | 定位 | 纪律 |
|---|---|---|
| `@daluo/core`（`src/index.ts`） | **策展入口 = 对外契约** | 显式列举，**不许 `export *`**；新增导出必须显式加入并想清楚「契约还是实现」 |
| `@daluo/core/internal`（`src/internal.ts`） | 本仓各包（cli/server）与测试的实现面 | **无兼容承诺**，随时可改名/消失；内容 = 收窄前的 `export *` 清单逐字保留 |

### 判据（策展面的入列标准）

1. **嵌入 daluo 绕不开的**：`AgentRunner` + 运行输入/输出/结束原因、`LlmClient`/`loadLlmConfig`、事件真相（`SessionEvent` 词汇表 + `EventLog`/`loadEvents` + `fold*` 读态）、工具契约（`Tool`/`ToolRegistry`/`ToolAssembly`/`assembleTools`/`daluoTools`/`executeCall`）、`assembleSystemPrompt`（自建循环要用同一份行为指引）、上下文治理（压缩/预算/估算）；
2. **跨包在用的真 API**（那 48 个里属契约的部分）；
3. **插件形态的能力面**：policy 与五个决策点（`createPolicy` + `dispatch*` + 结果类型）、记忆、技能 provider、MCP **两端**、会话检索与派生索引、LSP 装配、SSRF 安全网。

### 明确不进策展面的（留 internal）

- **循环内建工具工厂**（`createGoalTool`/`createTodoWriteTool`/`createEnterPlanModeTool`/`createVerifyWorkTool`/`createDeclareUnverifiableTool`…）：它们由 `AgentRunner` 装配，不是嵌入方要自己串的东西。（**注意**：`UserQuestion`/`UserAnswer`/`AskQuestion` 这些**类型**在策展面，因为它们是 `RunInput` 的 ask 接缝的一部分。）
- **提示词常量**（`AGENT_SYSTEM_PROMPT`/`GOAL_PROMPT`/… 11 个）：行为指引的**装配产物**（`assembleSystemPrompt`）才是契约，逐条常量是实现细节。
- **判定与实现细节**：`inspectCompletion`/`isVerificationCommand` 等完成契约的判定函数、`file-gate`、重复提醒、text-loop/overflow step、guardian、搜索的 gram/扫描打分、LSP 协议客户端与诊断渲染、`deriveIndex` 表结构。
- **单工具实现**（`bashTool`/`grepTool`/`globTool`/…）：走 `daluoTools`/`assembleTools` 拿装配面，别逐个拿。

### 收窄效果

| | 收窄前 | 收窄后 | 说明 |
|---|---|---|---|
| 导出总数 | 368 | **199** | 策展面 199 / 内部面 368（超集） |
| **运行时成员** | 226 | **92** | 这才是吃兼容成本的硬契约（类型擦除后不构成运行时负担） |
| 纯类型 | 142 | 107 | 类型便宜，不为了数字好看硬砍 |

**没有丢任何符号**：策展面 ⊆ 内部面（有测试锁着），降级是无痛的，凭空消失会红。

### 为什么不用 `stripInternal` + `@internal`

原计划里有这条（参照 codex TS 的 `stripInternal`）。**显式入口更强，所以不用它**：`stripInternal` 只影响 `.d.ts`，运行时导出照旧漏（类型藏了、值还在），且要求每个内部符号都被标注——今天 0 处 `@internal`，等于给一个没人守的开关留口。显式列举从**两个面**同时收窄，而且「新增导出必须先写进 index.ts」这条纪律本身就是它的门。

## Testing 判据

- **结构门**（`packages/core/test/sdk-surface.test.ts` 4 例）：①`index.ts` 不许出现 `export *`（去注释后扫描——注释里就写着这个词，不能算违规）；②每条导出都是 `export { … } from '…'` 形式；③**策展面 ⊆ 内部面**（收窄不许丢符号）；④策展面确实**小于**内部面且仍 > 100（防止「窄到把嵌入方要用的砍掉」这种反向失败）。
- **契约快照**（`api-surface.test.ts`，快照已重新生成为 199）：策展面任何增删改必须显式 diff；编译器视角与运行时视角互证；纯类型导出被枚举到。
- **消费往返**（`scripts/verify-sdk.ts`）：载荷断言 + 仓库外 consumer 真装 tarball + 普通 `node` import 抽查**策展面**具名导出 + consumer 侧 `tsc --noEmit` 解析公开类型。抽查清单已从 internal 符号换成策展面符号（`assembleSystemPrompt` 等）——**正是这份清单抓出了我初次策展的一处错**（`assembleSystemPrompt` 被误降级：用 `Scheduler` 自建循环的人必须能拿到同一份系统提示词）。
- **变异验证**：往 `index.ts` 加一条 `export *` → 结构门第 1 条转红；从 `internal.ts` 删一条 `export *`（制造「凭空消失」）→ 子集门转红。

## Out of Scope

- **语义化版本政策**（什么时候算 breaking、要不要 major/minor 纪律）：等真有外部消费者再定；现在只有「变化必须可评审」。
- **多包切分**（dsh 的 protocol/client/server 三包）：daluo 一个包 + 两个入口已够；切成多包是发布/依赖管理问题，等有第二个发布物再谈。
- **收紧 `internal` 的可见性**（比如只在 workspace 内可解析）：`exports` 是包级声明，无法按消费者区分；靠文档与命名自律（`internal` 这个名字就是信号）。
- **自动重导出生成器**：策展是**手写决策**，不自动化——能自动生成的东西就不会有人想「它该不该是契约」。

## 演进：流程资产进策展面（2026-11-10）

**新增 5 个符号**（`api-surface.json` 356 → 361）：`createWorkflowRegistry`、`WorkflowRegistry`、
`WorkflowDefinition`、`WORKFLOW_DEF_MAX`、`WORKFLOW_DEF_NAME_MAX`。

判据①「嵌入 daluo 绕不开的」的补票：项目级流程注册表（`spec/workflow.md` 演进「流程注册表」）
此前只对**模型**可见（`workflow` 工具按 cwd 自动装配），宿主想自己管理流程资产没有编程入口——
只剩「靠模型调工具」「自己拼 `.daluo/workflows.jsonl`（第二份口径、绕过全部校验）」「fork CLI」
三条烂路。SDK 的用途是省掉复杂编程，把确定性编排能力留给模型碰运气说不通。

**形状选择**：只摊 `createWorkflowRegistry({ cwd })` 一个工厂，不摊
`defineWorkflow(file, …)` 那三个裸函数——它们的 `file` 参数是本仓路径约定，摊出去等于让宿主
自己算路径，改一次路径就是 breaking。路径仍是实现细节（`WorkflowRegistry.file` 只读暴露用于排查）。

**执行不进来**：`run()` 会连带背上子代理装配与事件记账，那是产品装配（同本文件
Out of Scope 的「batteries-included 工厂」）。宿主跑流程走会话里的模型或
`daluo run --workflow`。缺口与 cwd 口径的裂缝记在 `spec/workflow.md` 的对应演进节。

**连带改动**：`internal.ts` 里该模块从「只导 `readWorkflowDefinitions`」改成 `export *`
（结构门第③条要求策展面 ⊆ 内部面）；`packages/core/README.md` 补一节用法。

## 演进：因果树进策展面（2026-11-10）

**新增 6 个符号**（`api-surface.json` 361 → 367）：`buildTraceTree`、`TraceTree`、`TraceSpan`、
`TraceSpanKind`、`TraceStatus`、`TraceEvidence`。

起因是一处**发布物裂缝**：`buildTraceTree` 此前只在 `internal.ts`（`export *`），而 `internal`
不进发布物——`scripts/build-sdk.ts` 的 `entryPoints` 只有 `src/index.ts`，dist 里 236 个 `.d.ts`
+ **1 个** `index.js`，`internal` 的运行时代码被 tree-shake 掉；生成的 `dist/package.json`
`exports` 也只登记了 `.` 与 `./package.json`。⇒ `import { buildTraceTree } from '@daluo/core/internal'`
在 npm 包里报 `ERR_PACKAGE_PATH_NOT_EXPORTED`。仓内 monorepo 走源码（cli 就这么用），所以这个问题
在本仓看不见。

**判据①「嵌入 daluo 绕不开的」**：`loadEvents` / `foldSession` / `SessionEvent` 已在策展面，
宿主读事件流做根因分析与会话可视化是明摆的需求（cli `daluo log --tree` 是现成消费者），
缺这一层的话嵌入方只能自己重写上游追踪——第二份口径，且会与 cli 的树分叉。

**为什么不干脆发布 `./internal`**：那等于把整片内部面（367 → 500+ 符号）挂成外部可依赖，
与本文件「internal 无兼容承诺」的定义直接冲突，也废掉收窄的意义。按符号提上来是加法，
发布 internal 是把已有的收窄倒回去。`internal` 保持「本仓各包与测试的实现面」定位不变。

**判据形态**：`packages/core/test/session/trace-tree.test.ts` 加一条**引用相等**断言
（`(await import('../../src/index.ts')).buildTraceTree === buildTraceTree`）——若策展面另起一份
实现或拷贝，这条红。变异：删掉 `index.ts` 里那行 `export { buildTraceTree }` ⇒
`expected undefined to be [Function buildTraceTree]`。

**没进策展面的**：`createWorkflowTool`（workflow 工具工厂）仍只在 `AgentRunner` 内装配。
它的入参是 `subagentTools` + `runSubagent` + `annotate` 三件装配依赖，宿主自建循环拿到工厂也拼不出
可用实例；要用 workflow 就走 `createAgentSession` / `daluo run --workflow`。与「内建工具工厂不公开」
同一条口径（本文件「明确不进策展面的」一节）。
