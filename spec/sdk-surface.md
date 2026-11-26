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

> 这一节已迁出（2026-11）：正文见 `sdk-surface-history.md`（同名小节）。

## 演进：因果树进策展面（2026-11-10）

> 这一节已迁出（2026-11）：正文见 `sdk-surface-history.md`（同名小节）。

## 演进：宿主边界闸（`B-01`，2026-11-26）

**来源（有据）**：对齐 wave 的 [`scripts/check-sdk-surface.mjs`]（`~/Documents/myproject/wave-agent`）。它的现场是
「v1.2.5 一次『为复用两条文案而从桶入口 import』让宿主把整个 SDK 图连坐进产物，其中 `@vscode/ripgrep` 的
wrapper 在模块求值期抛错，桌面端与插件**装出来打不开**」。教训与本仓同构：**策展面一旦被顺手拉宽，代价由每个宿主承担**。

**四项判定**（`scripts/check-sdk-surface.ts`，`npm run check:sdk-surface`，已进 `check` 链与闸的必红表）：

1. **导入面**：外壳包（`SHELL_PACKAGES` = `web` / `protocol`）只许用策展面 `@daluo/core`，**不许**碰
   `@daluo/core/internal`（那是宿主与能力包之间的管道件，无兼容承诺）。深路径由 `check:architecture` 的 P3 管。
2. **策展面闭包**：从 `packages/core/src/index.ts` 沿**相对**导入走完的闭包里，裸导入只许是 `node:*` 与
   `WHITELIST`（`@daluo/cordis` / `@daluo/cosmokit` / `zod`）——多一个就意味着**每个宿主多装一份**。
3. **可选能力包必须惰性**：`OPTIONAL_PACKAGES`（lsp / terminal / team / memory / computer-use）不许出现在那个闭包里
   ——它们由宿主**注入**（`assembleTools({ lsp })` 那种形状），core 顶层 import 等于强制安装。
4. **声明**：可发布**库**包必须 `"sideEffects": false`（只声明它是应用：让打包器能摇树）；`exports` 在位、
   不许 `./*` 通配、`"."` 指向真实文件。**应用包（有 `bin`）不在此条**——它是被执行的产物，不是被 import 的库。

**实测读数**：策展闭包 **241 个文件 / 18 个裸导入**（全在白名单内）；16 个包的声明与外壳导入面合规。
这次闸上线时抓到 1 个**真缺口**：`@daluo/core` 缺 `sideEffects: false`（已补）。

**第一轮独立审查的 2 个 P0**（都已修）：

1. **闭包不是真闭包**：抽取用的是行正则，跨不过换行 ⇒ 多行 import、`await import(...)`、`require(...)`
   **全被漏掉**（实测 `llm/stream-tool-calls.ts` 与 `agent/code-graph.ts` 因此不在闭包里）。
   改成同仓的**编译器级抽取**（`scripts/code-graph.ts` 的 `extractFile`，与 `check:architecture` 同源）；
   闭包读数随之从 239/17 变成 **241/18**——多出来的那两个正是被漏掉的子图。抽取器本身也进了**自检**。
2. **`sideEffects: false` 没进发布物**：源码树写了、`dist/package.json` 没抄 ⇒ 宿主装到的那份仍摇不掉树，
   wave 那次的问题对真实产物依旧存在。修在 `scripts/build-sdk.ts` 的 `发布manifestOf`（源写了才抄、
   不凭空造），并在 `scripts/verify-sdk.ts` 里**断言 dist manifest 有它**。

**第一轮 P1 一并修**：`解到文件` 支持 `./a.js → a.ts`（NodeNext 写法）；`MIN_CLOSURE_FILES` 从 200 抬到
**230**（贴实测 241，留 4% 而不是 16%）、新增 `MIN_BARE_SPECIFIERS = 3`（全相对导入的闭包说明抽取器坏了）；
单测里那条「删掉 sideEffects ⇒ 1」原本只跑了一次真仓（**名不副实**），已改成真变异夹具。

**第二轮 2 个 P1**：①**越界相对导入原本是静默跳过**——那等于留了一条同时绕过判定 1/2/3 的暗道
（外壳包或 index 里写 `../../lsp/src/x.ts`，闭包看不见、架构闸也只建裸边）→ 现在**记进 `越界` 并判违规**，
外壳包里的跨包相对导入同样报红；②**入口守卫在 Windows 恒假**（按文件名后缀比 URL）→ 改
`pathToFileURL(process.argv[1]).href`，否则 `npm run check:sdk-surface` 在 Windows 上假装通过。

**判据**：`packages/core/test/scripts/sdk-surface-gate.test.ts` **16 条**（说明符抽取含**多行/动态/require/注释不算** /
闭包白名单 / 可选包 / **越界相对导入 = 违规** / **外壳包跨包相对导入红** / 外壳导入面 /
包声明四态 / 自检 / 下限 / **真跑：真仓 ⇒ 0 且夹具删 `sideEffects` ⇒ 1**）+ `build-sdk-manifest.test.ts` 2 条（`sideEffects` 透传 /
没写就不凭空造）+ 闸注册表必红（违规样本 = 闭包里 `import 'lodash'` ⇒ exit 1；闸失效 ⇒ exit 2）。

**边界（如实记）**：①只判**依赖与入口的形状**，不判宿主真实产物的大小（那要真打包，见 `check:build-externals` 的另一面）；
①′ `extractFile` 只收**字面量**说明符：`require(变量)` / 模板拼接的动态导入抽不到——那类写法本身也不该出现在策展面闭包里，
但闸**不会**替你证明这一点；
②`OPTIONAL_PACKAGES` / `SHELL_PACKAGES` 是**代码里的清单**（`check-sdk-surface.ts`），加包要同步改它——
「哪一包算外壳」是判断，做不到从目录名推导。
