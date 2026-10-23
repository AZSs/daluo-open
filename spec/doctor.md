# 环境健康检查 + 日志落点（`daluo doctor`）

> 状态：**accepted（实现与本文同批，2026-10-12）**。`TODO.md` 的 **`G8-07`**（`TODO.md:1683`
> 「环境健康检查命令（rivet doctor / codex doctor / cline doctor）」）+ **`G8-08`**（`TODO.md:1684`
> 「日志落点与日志检视 CLI」）—— 两条**合成一片**：`G8-08` 的「日志**检视** CLI」半**已由 `G3-10` 落地**
> （`packages/cli/src/log.ts`，`spec/session-log-inspect.md`），本片补它的另一半「**落点**」
> 与 `G8-07` 的「**医生命令**」——两者是同一件事的两面（「我的 daluo 怎么了」与「日志在哪」），
> 分两片会造出两条几乎一样的只读命令。
> 契约底座：`spec/b1-cli.md`（退出码）、`spec/tech-stack.md`（Node 下限）、`spec/jsonl-io-discipline.md`（真相日志注册表）。

## Problem Statement

1. **环境坏了没人能问。** 本仓有几个**只在测试里看得到**的运行时事实：
   平台沙箱后端（`agent/tools/sandbox.ts:468` `sandboxAvailability()`：本机究竟是 `seatbelt` / `bwrap` / `none`）、
   Node 版本是否满足 `>=22.18.0`（`package.json` 的 `engines.node`；`spec/tech-stack.md:9`：type stripping
   默认开启的下限，本仓源码依赖它）、用户配置目录与会话目录是否完好。
   用户遇到「跑不起来 / 沙箱没了 / 凭证不生效」只能靠猜，或让 agent 去读源码。
   上游（rivet / codex / cline）都有一条 `* doctor`：**一条命令问出「我这台机器哪里不对」**。
2. **日志落点散在多处源码里，没有任何一处能列出来。** 会话日志、项目记忆、全局记忆、工作区注册表、
   设置文件各有自己的 getter（`session/project-paths.ts`），但**全仓没有一个入口把它们列出来**。
   「把你的日志贴来」这类排障要求，用户没法自助完成 —— 他不知道文件在哪。

## 参考语义（逐条带 `文件:行号`）

- **路径规则的单一来源**：`packages/core/src/session/project-paths.ts` ——
  `sessionsDirOf:29` / `projectMemoryFile:46` / `globalMemoryFile:51` /
  `globalWorkspaceRegistryFile:119` / `globalSettingsFile:132`；
  配置根 `userConfigDir`（`packages/core/src/session/user-config.ts:194`，**纯函数**：`XDG_CONFIG_HOME` 优先）。
- **沙箱可用性**：`agent/tools/sandbox.ts:468` `sandboxAvailability()` → `{ backend, enforcement, detail }`
  （进程级缓存一次，探针**真跑**）；`:476` `platformSandboxKind()` / `:481` `hasActiveSandbox()` 是它的两个投影。
  判定链见 `:430` `selectSandboxBackend`。
- **真相日志注册表**：`session/storage/log-io.ts:181` `JSONL_LOGS`（三种：`session` / `memory` / `workspace`）。
- **Node 下限**：`package.json` 的 `engines.node = ">=22.18.0"`；依据 `spec/tech-stack.md:9`。
- **凭证解析（纯读）**：`packages/cli/src/user-config.ts:48` `resolveLlmEnv`（优先级 env > 用户配置 > 项目 `.env`）。
- **退出码码表**：`packages/cli/src/exit-codes.ts`（`EXIT`）。
- **★ 只读先例**：`project-paths.ts:153` `shadowGitDirOf` 与 `:163` `worktreesDirOf` 的注释 ——
  「**不 mkdir**：读侧调用（list）不该因为『看一眼』就把目录建出来」。本片沿用这条取舍（见决策 4）。
- **同族命令的范式**：`packages/cli/src/log.ts`（`LogCommandIO { out, err, cwd }` + `runLogCommand(): Promise<number>`：
  纯逻辑、假 `io`、临时目录，不碰真 stdout）；分发位置 `packages/cli/src/run.ts:40-49`（usage）
  / `:53-62`（**与 `log` 合并**的 `log || doctor` 分支，见边界「零位移」）。

## Solution

### 决策 1：一条命令、两节输出；放在凭据引导之前

`daluo doctor`（**无参数**）。分发与 `daluo log` **共用同一个分支**（`run.ts:53-62`），在目录信任 /
凭证引导**之前**（与 `ls` / `usage` / `log` 同组）：诊断命令必须在**还没配好凭证**的环境里也能跑 ——
那正是它最该被用到的场合。

输出两节。检查行以**检查项 id**（= 决策 2 表里的 key，ASCII）开头，便于脚本/判据解析：
```
daluo doctor · 环境检查
  ✓ node              v22.22.2（需要 ≥ 22.18.0）
  ✓ config-dir        /Users/me/.config/daluo（尚未创建）
  ⚠ sessions-dir      /repo/.daluo/sessions（不存在 —— 这个工作区还没有会话）
  ✓ settings          /Users/me/.config/daluo/settings.json（不存在 · 用缺省）
  ⚠ llm-credentials   未配置（daluo run/chat 需要；doctor 本身不需要）
  ⚠ sandbox           none —— 裸跑（无 OS 沙箱）
日志落点
  session              /repo/.daluo/sessions（缺失）
  memory/project       /repo/.daluo/memory.jsonl（缺失）
  memory/global        /Users/me/.config/daluo/memory.jsonl（缺失）
  workspace            /Users/me/.config/daluo/workspaces.jsonl（缺失）
  settings             /Users/me/.config/daluo/settings.json（缺失）
```
三态标记：`ok` = `✓`、`warn` = `⚠`、`fail` = `✗`（`MARKERS`）。

### 决策 2：检查项**固定枚举**、三态 `ok|warn|fail`；**只有 `fail` 影响退出码**

| id | `ok` | `warn` | `fail` |
|---|---|---|---|
| `node` | 版本 ≥ 下限 | —— | 低于下限 |
| `config-dir` | **不存在**（尚未创建）**或**是目录 | —— | 存在但**不是目录** |
| `sessions-dir` | 是目录（明细带会话数） | **不存在**（这个工作区还没有会话） | 存在但不是目录 |
| `settings` | **不存在**（用缺省）或 是可解析的 **JSON 对象** | —— | 存在但读不出来 / 坏 JSON / 顶层不是对象 |
| `llm-credentials` | `resolveLlmEnv` 的三键齐 | 缺 | —— |
| `sandbox` | `backend !== 'none'` | `backend === 'none'`（裸跑） | —— |
| `lsp` | 没有可用的语言服务器（可选能力，不 warn）**或** 配了且命令都在 PATH 上 | 配了但有命令不在 PATH 上 | —— |
| `optional-deps` | 清单里的可选依赖**都能 resolve**（或本包没有可选依赖） | 有缺失（`--omit=optional` 装的就是这样）**或**读不到包清单 | —— |

- **`warn` 不影响退出码**：`doctor` 是**报告**不是**门** —— 一台没配凭证 / 没沙箱的机器上 `doctor` 不该红。
- 任一 `fail` ⇒ 退出码 **`EXIT.error`（1）**；否则 **`EXIT.ok`（0）**。
  **不新增码位**：`test/exit-codes.test.ts` 逐值钉着那张表（对外契约），加一位要连带改文档与下游分支。
- **`config-dir` 缺是 `ok`、`sessions-dir` 缺是 `warn`**：前者的缺席是「还没配过任何东西」的
  **普遍初态**（doctor 只读，本来就不会去建它），报 ok；后者的缺席意味着「这个工作区还没有会话」——
  对一个要把「日志在哪」讲清楚的命令，这是**该说出来的信息**。
- `settings` 那条为什么值得单列：`readAuthorizationFile`（`project-paths.ts:74`）已经把「**读不到**」与
  「**没设过**」当成两回事（fail-closed 的关键），但**用户没有任何入口知道自己的设置文件坏了** ⇒
  `daluo config` 会静默按缺省走。`doctor` 是那个出口。

### 决策 3：「日志落点」= 真源与状态文件；**列路径 + 是否已存在**

五条：`sessionsDirOf(cwd)` / `projectMemoryFile(cwd)` / `globalMemoryFile(dir)` /
`globalWorkspaceRegistryFile(dir)` / `globalSettingsFile(dir)`。

**★ 覆盖守卫**（`test/doctor.test.ts`）：这个清单必须覆盖 `JSONL_LOGS`
（`session/storage/log-io.ts:181`；`spec/jsonl-io-discipline.md` 登记的**每一种真相日志**：
`session` / `memory` / `workspace`）—— 新增一种真相日志而 `doctor` 漏列 ⇒ 判据红。
**「有哪些真相日志」只有一个来源（那张注册表），本清单只是它「在哪」的投影。**
（守卫**双向**：落点里的每个 kind 也必须是注册表认得的 kind，或状态文件 `settings`。）

### 决策 4：**`doctor` 不得有副作用**（本片核心纪律）

实测：`daluoDirOf:22` / `projectMemoryFile:46` / `globalMemoryFile:51` /
`globalWorkspaceRegistryFile:119` / `globalSettingsFile:132` / `sessionIndexFileOf:34` /
`toolResultsDirOf:142` —— **都会 `mkdirSync`**。若 `doctor` 直接调它们，有两个后果：

1. 一条**检查**命令会因为「看一眼」在用户仓里建出 `.daluo/`、在用户配置根建出目录；
2. **存在性判定自我实现** —— `existsSync` 在 `mkdir` 之后**恒真**，落点永远报「存在」，
   `sessions-dir` 检查也永远报 `ok`：**「缺失」这个状态永远报不出来**，命令的基本用途就没了。

⇒ 给这些 getter 加**只读档**：末位可选参 `opts?: { create?: boolean }`，**缺省 `true` = 现状逐字不变**
（既有调用方一行不改）；`doctor` 一律传 `{ create: false }`。**沿用 `shadowGitDirOf`/`worktreesDirOf`
的既有取舍**（注释在 `:153`/`:163`），不新立规矩。`sessionsDirOf` 本身不 mkdir（天然只读），无需参数。

顺带一处**对齐**：`globalMemoryFile()` 补 `dir: string = userConfigDir()` 入参 ——
它与 `globalWorkspaceRegistryFile(dir)` / `globalSettingsFile(dir)` 是同一族，另两个早就吃 `dir`
（理由见它们各自的注释：**用户级状态一个入口，测试要能整套换根**）。少了这个参数，
`doctor` 的测试就只能改 `process.env`，与「测试必须落在临时目录内、绝不写用户真实配置」的纪律冲突。

### 决策 5：`internal.ts` 追加两个导出（`log-io.ts` + `sandbox.ts`）

`doctor` 与它的判据要用两张**真源表**，两者此前都**不在内部面**可达：
① `JSONL_LOGS`（`session/storage/log-io.ts`）—— `./session/storage/jsonl.ts` 在 `internal.ts:17`，
`log-io.ts` **不在**；② `sandboxAvailability`（`agent/tools/sandbox.ts`）—— 该文件**连一处 re-export 都没有**。

⇒ 在 `internal.ts` **末尾追加两行** `export * from './session/storage/log-io.ts'` 与
`export * from './agent/tools/sandbox.ts'`（**零位移**：既有 144 行一字不动；
`docs/index.html:478` 按行号引的是 `internal.ts:14`）。
只动 `internal`（超集）⇒ **策展面不变**（`test/api-surface.test.ts` 的快照不动；
`sdk-surface` 那道「策展面 ⊆ 内部面」的闸只会更宽）。

## 边界（**有意不做**，与「做对了」同等重要）

- **不做 `--fix` / 自动修复 / 交互式向导**：`doctor` 只**报告**。修复各有入口
  （`daluo config` 配凭证 / `daluo session` / `daluo workspace` / 直接删坏设置文件）。
  ⇒ 未知选项也**不静默忽略**（`daluo doctor --fix` 必须报 42，否则用户以为它修了）。
- **不做网络探测、不碰 LLM**：`doctor` **离线、确定性**。不去探 provider —— 那是
  `G7-10` 的 `spec/provider-probe.md`（**接入前**探测「这把 key 能不能出话」），语义不同，别混。
- **不加 HTTP 端点、不加事件类型、不改公开面**：`doctor` 是纯 CLI 面（`server` 侧要不要一个只读状态端点
  属 UI 批次）。
- **修复账本（`<sessionFile>.repairs`）不进落点清单**：它是**每会话**派生的（`spec/repair-observability.md`），
  `daluo log --repairs` 已经有出口；列在这里只会误导（它不是"一个文件"）。
- **★ `run.ts` 走零位移编辑**（skill §3.7，优先于 §3.8 的位移校正）：`doctor` 的分发**并进** `log` 的
  `if`（`command === 'log' || command === 'doctor'`，`run.ts:53-62`），usage 里 `daluo doctor` 那一行
  并进 `log` 的字符串字面量 —— 该文件**行数不变**（369 行、`git diff --stat` = N/N 等量替换）⇒
  `log` 分支之后的既有 `file:line` 引用（`:64-72` / `:119-140` / `:216-230` / `:284` / `:305` 等）
  **一个都不动**。**`docs/` 站 HTML 里的行号一个字都别改**（版本绑定，闸对着页面自己声明的基准 commit 校验）。
- **`project-paths.ts` 行内改、行数中性**：它被 `docs/` 站按行号引用（`01-event-log-fold.html:829`→`:83`；
  `04-governance.html:820`→`:55-60`、`:825`→`:42-49`、`:1100`→`:83-88`）⇒ 只改内容，不动行数
  （实测：184 → 196 行 = 16 处行内等量替换（`28/16`）+ **末尾追加** 12 行 `PathOpts` 块）。

## Testing Decisions（⇒ `packages/cli/test/doctor.test.ts`，14 条）

真跑载体：**真命令 `runDoctorCommand(argv, io)` + 假 `io` + 临时目录**（同 `log.test.ts` 范式），
路径一律落在临时根内（`cwd` 与 `configHome` 都由测试给），`processEnv` 缺省给**空环境**（不继承宿主
`process.env`，否则本机凭证会让判据飘）；沙箱与版本串可注入（真探针随平台/宿主变，判据不能靠它）。

1. ★ **只读**：在**空临时目录**跑一遍，`cwd` 与配置根下**一个新条目都没被建出来** —— 尤其
   `.daluo/` 与配置根**都不存在**（对比跑前/跑后的目录快照）。
2. ★ **存在性如实**：`.daluo/sessions` 不存在 ⇒ 落点报「缺失」、`sessions-dir` 检查**不是 `ok`**
   （正是决策 4 要防的「自我实现」）。
3. ★ **退出码**：全 `ok`/`warn` ⇒ `0`；造一个 `fail`（`configHome` 路径先放一个**同名文件**顶掉目录）
   ⇒ `1`，且输出点名 `config-dir`。
4. **`node` 检查**：真版本 ⇒ `ok`；注入低版本串 ⇒ `fail` + 退出码 1。**另有一条防漂移判据**：
   `MIN_NODE_VERSION` 必须等于仓根 `package.json` 的 `engines.node` 下限（不写死 `22`）。
5. **`settings` 检查**：文件不存在 ⇒ `ok`（明细写明「用缺省」）；写入坏 JSON ⇒ `fail`。
6. ★ **`JSONL_LOGS` 覆盖守卫**：`doctor` 的落点清单覆盖注册表里 `JSONL_LOGS` 的**每一种** kind
   （`session`/`memory`/`workspace` 都在清单里；漏一种就红），且反向也穷尽。
7. **`sandbox` / `llm-credentials` 是 `warn` 而非 `fail`**：注入「无凭证 + 无沙箱后端」的假环境 ⇒
   退出码仍 `0`（doctor 不该因为环境"没配全"而红）。
8. **无参数 / 多余参数**：给位置参数或未知选项 ⇒ 退出码 `EXIT.input`（42）+ usage（同 `log` 的纪律：
   不许静默忽略）。
9. 会话目录存在时明细带**会话数**（只数 `.jsonl`，别的文件不算）。

## Out of Scope

- `--json` / `--output-format` 结构化档（`G9-02` 的 `--output-format` 只管 `run`；`doctor` 要不要另立属 ⑦ 面）。
- 自动修复、交互式向导、上报（telemetry）。
- 云端 / 容器 / 远端环境诊断（`topics/ui-dsh-cloud.md` 的范围）。

## 演进

- 加**新检查项**：往 `collectChecks` 里加一行、并在本文件决策 2 表里表态；`fail` 语义要能被
  「违规样本 ⇒ 变红」证明（同片 kill matrix 的 M5/M6/M10/M12 是范例）。
- **2026-10-23 第 ⑧ 项 `optional-deps`（GitHub issue #10 第一步）**：`node-pty` /
  `@trycua/cua-driver` 改成 `optionalDependencies` 之后，「它们不在」成了**正常形态而不是故障**，
  于是 `doctor` 必须能把它说出来（否则用户只知道 PTY 面板变丑了，不知道是自己瘦安装的结果）。
  三条口径：
  ①**名字从 manifest 的 `optionalDependencies` 读**，不另立清单——判据要证明的正是「清单来源接对了」
  （`检查可选依赖({ 探: () => true })` 这一条真读清单、只假探测）；与
  `scripts/check-module-hygiene.ts` 的 P5 同源（那边管「必须在 optional」，这边问「这台机器在不在」）。
  ②**探测两条通道**：`require.resolve` + `import.meta.resolve`——`@trycua/cua-driver` 的 `exports`
  没有 `require` 条件，只走第一条会**假红**（第一次跑就是这么报错的）。
  ③**不许假绿**：读不到包清单（`名: null`）时说「无从判断」而不是「都在」；空清单时如实说
  「没有可选依赖」。判据三条各自变异验过（抹掉任一分支 ⇒ 对应用例红）。
- 加**新真相日志**：`JSONL_LOGS` 注册表加条目 ⇒ 决策 3 的覆盖守卫会**当场要求** `doctor` 补落点行。
- 若将来 `server` 要一个只读状态端点：把 `collectChecks` / `collectLogLocations` 的**数据层**抠成纯函数复用，
  **别再写第二份检查逻辑**（本仓「同一语义只有一张表」）。
