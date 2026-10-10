# 进程内状态逐条声明豁免 In-Process State — 模块级可变绑定的机械守卫

> 状态：**accepted（本片落地 `CLAUDE.md` 原则 1 豁免条款的首个机械守卫）**。
> `CLAUDE.md:34` 要求进程内运行态「**必须声明**『非会话真相，进程内可丢弃』」。本文把这个「必须声明」
> 从**散文自觉**变成**可枚举的注册表 + 每次 `npm test` 都跑的守卫**：
> 实现落 `packages/core/src/session/in-process-state.ts`（注册表）+
> `packages/core/test/session/in-process-state.test.ts`（守卫）。

## Problem Statement

三原则①「**会话真相 = 事件日志**」（`CLAUDE.md:22`）。例外条款写在 `CLAUDE.md:28-34`：

> 原则 1 约束「会话领域态」（需崩溃恢复、跨进程续跑的一等公民）。进程内运行态（后台任务 registry、
> 传输会话、进程内缓存）**进程死即灭、不需冷恢复**，天然不该进日志。
> 区分标准：**能不能从日志重放重建**。… 不能 → 进程内运行态，豁免进日志，但
> **必须声明**「非会话真相，进程内可丢弃」，不得被当作真相读写、不得参与 `fold`/`snapshot`/`compaction`。

**「必须声明」目前靠人自觉**：声明是散落在源码里的**散文注释**，措辞不一（「进程内运行态」/「可丢弃」/
「原则①豁免」/「不落事件日志」…），**没有一处能枚举全仓到底有哪些进程内状态、各自为什么可以豁免**。
上游审计（`D§19`）把这记为「**进程内状态逐条声明豁免（约 20 处）**」，并点名 8 个文件——它夸的正是
「都声明了」，但也暴露了缺口：**声明只能靠读遍源码找**。

⇒ 后果：谁给某个模块加一句 `let cache: Map<...> | undefined`，今天**不会有任何东西拦下来**，
也不会有人问「它进日志了吗、为什么可以不进」。等哪天有人把它当作跨 run 的真相来读，才发现
「日志全量重放即真相」已经不成立——那正是 `CLAUDE.md:34` 要防的事。

**实测现状（2026-10-10，本片勘察，探针见 `.scratch/g3-36-2026-10-10/probe-inproc.mjs`）**：
第一方包（`core`/`server`/`cli`/`protocol`）共有 **19 处模块级可变绑定**，分布在 **9 个文件**里；
其中 **3 个文件（`agent/tools/grep-glob.ts`、`terminal/pty.ts`、`terminal/screen.ts`，共 4 处）连一句
就地声明都没有**。**缺的不是性质（状态本就该豁免），是「谁来保证每一条都被声明过」。**

反面证据同批实测（证明这道守卫有活干）：朴素扫描「见到容器就报」会报出 **27 个模块级容器**，
其中 **23 个是不可变常量查表**（`RETRYABLE_STATUS` / `BLOCKED_HOSTS` / `SKIP_DIRS` …，从无改写）
⇒ 强行全报会把守卫淹成噪声。**本片口径必须能把「可变状态」与「不可变常量」分开**（见决策 3）。

## 参考语义

逐条带出处：

- **三原则①**「会话真相 = 事件日志」—— `CLAUDE.md:22`。
- **豁免条款与区分标准** —— `CLAUDE.md:28-34`（见上引）：判据 = 「**能不能从日志重放重建**」；
  不能重建 ⇒ 进程内运行态 ⇒ 「必须声明」+ 不得被当作真相读写 + 不得参与 `fold`/`snapshot`/`compaction`。
- **同一条豁免的既有落地** —— `spec/event-log.md:74,77-81`：`EventLog.current` 是「进程内运行态，
  可丢弃」，豁免成立条件是 `current === foldSession(events)`（用测试证明）。
- **「派生」的判别标准** —— `spec/derived-index.md:41`：「**删掉它，会不会丢信息？**」
  丢 ⇒ 真相（红线）；能全量重建 ⇒ 派生（`G3-35` 已给「不被真相路径读取」的守卫）。
- **逐条声明的既有先例（散文形态）** —— `spec/agent-team.md:193,210,254,316,349`：`TeamService`
  的 `running` Set / `backgroundResults` Map / `backgroundRuns` Map / `AbortController` 各有一条
  「进程内运行态——原则①豁免，进程死即灭」的就地说明。
- **上游审计的结论** —— `.scratch/agent-gap-research/D-daluo-audit.md:401-412`（`D§19`）：
  「**事件溯源这条核心原则真落地** …… 进程内状态逐条声明豁免（约 20 处）」，点名
  `async-agent.ts:3`、`background.ts:3`、`agent/tool-registry.ts:2`、`lsp/manager.ts:6`、
  `agent/run-registry.ts:1-12`、`team/service.ts:383-398`、`agent/file-gate.ts:3`、`workflow/orchestrator.ts:4`。

## Solution

### 决策 1：守卫形态 = 注册表（源码）+ 测试；不是 `check:*` 脚本

- **注册表** `packages/core/src/session/in-process-state.ts`：`IN_PROCESS_STATE: readonly InProcessStateEntry[]`
  —— 逐条给出 `{ file, symbol, kind, why }`。它是**唯一声明处**，可被工具/人直接读取。
- **守卫** `packages/core/test/session/in-process-state.test.ts`：每次 `npm test` 都跑。

理由：本仓既有的**结构约束**守卫全在测试层（`server/test/routes.test.ts` 的端点计数闸、
`server/test/theme-tokens.test.ts` 的整圆配对闸）；`scripts/check-*.ts` 那条链管「源码形态 / 文档站 /
模板 / 源码预算」。这是前者。（`G10-05` 的「账本 + 闸」形状与此同源，只是它的闸在 `scripts/`。）

### 决策 2：范围 = **模块级可变绑定**（机械可枚举的那一类）

`CLAUDE.md:34` 说的「进程内运行态」涵盖两类载体：

| 载体 | 例 | 本片是否覆盖 |
|---|---|---|
| **模块级可变绑定** | `let singleton`、`const shapeCache = new Map()` | ✅ **覆盖（机械穷尽）** |
| **类 / 实例字段** | `TeamService.running`、`EventLog.current` | ❌ 不覆盖（见「边界」） |

**为什么只做模块级**：它是**最容易被静默新增**的一类——加一个 `let` 或一个缓存 Map 不触发任何既有闸，
也没有构造点提醒你「这里多了一份进程内状态」。类实例字段随 `new` 显式存在、天然可发现，且其豁免理由
已就地写在各自 spec（见参考语义）。

### 决策 3：检测器口径 —— 区分「可变状态」与「不可变常量」

扫第一方包 `packages/{core,server,cli,protocol}/src/**/*.ts`，逐文件找**模块级**（行首零缩进）绑定：

- **R1**：`let NAME`（可变绑定本身即进程内状态）。
- **R2**：`const NAME = new Map|Set|WeakMap|WeakSet(...)`，且**同文件内被改写**
  （`NAME.add|delete|set|clear(` 或 `NAME[`）。
- **R3**：`const NAME = []` / `= {}`（整行就这些），且**同文件内被改写**
  （`NAME.push|pop|shift|unshift|splice|sort|reverse|fill|set(` 或 `NAME[`）。

**豁免**：不可变常量（`const X = new Set([...])` 从不再改写）**不是状态**，不报。
这是本守卫与「见到容器就报」的朴素扫描的**关键区别**（实测 27 个容器里 23 个是不可变查表）。
`R2`/`R3` 的「同文件内被改写」按**绑定名**匹配，是一条**具名启发式**：若同名局部变量被改写会误命中，
代价是把一个常量错报成状态（**偏保守，只多报不少报**），由注册表逐条人工裁定。

**范围为什么是这四个包**：`cordis` / `cosmokit` 是内联上游（文件头 `// @ts-nocheck // vendor: …`），
不是本仓编写的第一方代码；`protocol` 是第一方，入面。

### 决策 4：**双向穷尽**（检测器 ⇄ 注册表）

- **正向**：检测器实测的每个模块级可变状态，都能在注册表里按 `{ file, symbol }` 找到。
- **反向**：注册表里每条都能被检测器实测到（防**幽灵条目**——注册表写了、代码里却已删）。

两条缺一不可：只有正向 ⇒ 注册表可以塞无关条目充数；只有反向 ⇒ 漏报不被发现。

### 决策 5：三条**防塌陷**自证 + 检测器自证

对齐 `spec/no-second-truth.md` 决策 5/6 与 `check-source-budget.ts` 的「**扫描面塌陷当闸门失效**」：

1. **扫描面下限**：实测命中数必须 **≥ 18**（本片基线 **19**）。低于它 ⇒ 判「守卫自身失效」而不是通过。
2. **清单自证**：注册表里每个 `file` 都要 `existsSync`。错别字会让守卫永远返空。
3. **声明成文**：每个 `why` 非空。`CLAUDE.md:34` 要的是**声明**，空理由是没声明。

检测器写成**可注入**的纯函数（`检测(读源码, 文件表)`）：真判据用真源码目录跑；另有三条用**内存假源码**
跑，分别塞「模块级 `let`」「被改写的 `Map`」「**不可变常量 `Set`（负例：必须不报）**」。

## 边界（如实记：本片**不做**的部分）

- **不含类 / 实例字段**（`TeamService.running`、`EventLog.current`、各 Registry 的内部 Map）：机械枚举
  它们需要类型/AST 分析，收益与复杂度不成比例；它们的豁免理由已就地写在各自 spec（`spec/agent-team.md`
  等）。本 spec 的「演进」节登记为候选后续。
- **不含派生缓存**（`code-graph` 索引、工具结果溢出文件）：那类是**派生态**（`spec/derived-index.md:41`
  的「删掉会不会丢信息」判的是**能重建**），归 `G3-35` 与 `spec/derived-index.md`。
- **不做运行时检查**（「跑起来时确认某状态没进日志」）：本守卫是**静态**性质（源码文本级）。
  运行时不变量归 `TODO.md` 的 `G8-11`。
- **不覆盖内联上游**（`packages/cordis`、`packages/cosmokit`）：非本仓编写。

## Testing Decisions

`packages/core/test/session/in-process-state.test.ts`，8 条（全部 ★）：

1. **正向穷尽**：检测器用真源码跑出的每个命中，都能在注册表里按 `{ file, symbol }` 找到；
   失败时直接打印**未登记**的 `file:symbol`（不用自己反查是哪一条漏了）。
2. **反向穷尽（无幽灵）**：注册表里每条都能被真源码检测器实测到；否则打印**幽灵条目**。
3. **扫描面下限**：实测命中数 **≥ 18** —— 防「解析器塌陷 ⇒ 空集上真命题」。
4. **清单自证**：注册表里每个 `file` `existsSync`。
5. **声明成文**：每个条目 `why` 非空且长度 ≥ 12（`CLAUDE.md:34` 的「必须声明」）。
6. **检测器自证 —— 模块级 `let`**：内存假源码含 `let x: T | undefined`（零缩进）⇒ 必须报出。
7. **检测器自证 —— 被改写的 `Map`**：内存假源码含 `const m = new Map()` + `m.set(…)` ⇒ 必须报出。
8. **检测器自证 —— 负例（不可变常量不报）**：内存假源码含 `const KS = new Set([…])` 且**从无改写**
   ⇒ **必须不报**（决策 3 的判据：把不可变常量从状态里分出去）。

范式参照：`packages/core/test/no-second-truth.test.ts`（读源码文本 + 可注入检测器 + 检测器自证）。

> 第 6–8 条把「**检测器自己会不会坏**」做成了判据（本仓 `G10-13`「规则必红过」的常规化）：
> 每次 `npm test` 都在重验检测器既抓得住状态、又不误报常量。

## Out of Scope

- 类 / 实例字段的机械守卫（见「边界」第一条）。
- 派生缓存的守卫（归 `G3-35`）。
- 运行时不变量检查（归 `G8-11`）。
- 内联上游包（`cordis` / `cosmokit`）。

## 演进

- **2026-10-10（本片）**：`CLAUDE.md:34` 的「必须声明」从**散文自觉**变成「**可枚举的注册表 + 每次
  `npm test` 都会跑的守卫**」。基线 **19 条**模块级可变绑定（与 `D§19` 的「约 20 处」同量级）。
  实现与判据同 commit；`TODO.md` 的 `G3-36` 勾选，来源记为 `D§19`。
