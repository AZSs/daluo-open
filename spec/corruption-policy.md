# 损坏行 fail loud Corrupt-Truth Loud — 读真相的路径 × 损坏策略的机械穷尽

> 状态：**accepted（本片落地 `G3-38`）**。`G3-38` 的原述是「**损坏行 fail loud（「一条损坏的真相必须让使用者知道」）**」，
> 记账「现状：有（深）」（`D§19`）。本片把它从**逐点自觉**变成「**可枚举的注册表 + 每次 `npm test` 都跑的守卫**」，
> 并修掉勘察实测到的**一处真静默洞**：两个只读消费方（`daluo ls` / `daluo usage`）丢弃 `replayFile` 的
> `truncated` 信号 ⇒ 末行残行对使用者**不可见**，而 `daluo log` 会提示。实现落
> `packages/core/src/session/corruption-policy.ts`（注册表）+ `packages/core/test/session/corruption-policy.test.ts`（守卫）。

## Problem Statement

三原则①「**会话真相 = 事件日志**」（`CLAUDE.md:22`）。既然日志是**唯一真相**，那么「**一条损坏的真相必须让使用者
知道**」就是它的对偶义务 —— 真相可以损坏，但**不许静默降级**。否则「我读到的就是全部」这个前提是假的。

**性质本身基本成立**（这正是「现状：有（深）」的含义）：原语层 `loadEventsDetailed` 对三类损坏一律 fail loud
（`storage/jsonl.ts:280-287`）——中间行损坏 / 末行 JSON 合法但 schema 非法 / 超版本头，三者都 `throw`；
只有「末行物理写一半」才容忍，且**必须经 `onTruncated` 报告**。

**但「谁来保证每条路径都这样说」没有答案。** 损坏策略**散在 17 个文件、37 处读点**里，逐点各写各的
（实测见下）。后果有两层：

1. **今天已经有一处静默洞**：`replayFile` 把「末行残行」经返回值 `truncated` 报告（`session/replay.ts:21-22`），
   但两个**只读消费方都丢弃它** —— `daluo ls`（`cli/src/ls.ts:69`，只解构 `{ events, state }`）与
   `daluo usage`（`cli/src/usage.ts:39`，同样只解构 `{ events, state }`）。于是**同一份真相**：
   `daluo log` 会 stderr 提示「⚠ 日志末行损坏」（`cli/src/log.ts:182`）、`daluo ls` 对 `throw` 会标
   `[corrupt]`（`cli/src/ls.ts:82,109`），**而末行残行两个命令都一声不吭** —— 用量表把残行的 token 静默算漏。
2. **明天不会有东西拦下新的静默路径**：给某个新命令加一句 `const { events } = await replayFile(f)`，
   今天不会有任何东西问「这条路径遇到损坏，使用者怎么知道」。

**实测现状（2026-10-10，本片勘察，探针见 `.scratch/g3-38-2026-10-10/probe-truth-readers.mjs`）**：
第一方包（`core`/`server`/`cli`/`protocol`）**扫描面 242 个 `.ts`**，其中 **17 个文件 / 37 处**读真相调用点 ——
`EventLog.restore` **29** / `loadEventsDetailed` **3** / `loadEvents` **2** / `replayFile` **2** / `readTailEvents` **1**
（口径 = 守卫的检测器：去注释行 + 排除 `function 入口名` 的定义处 —— 照全量文本数会多算注释里的名字）。
旁路账本 `readRepairs` 另计 **2** 处调用点（`cli/src/log.ts:164`、`server/src/server.ts:652`），**不入面**。
其中 `packages/server/src/server.ts` 一个文件占 **17** 处，**全部**写成
`EventLog.restore(file, { onTruncated: () => undefined })`（同一个「不回告调用方」的形状）。

反面证据同批实测（证明这道守卫有活干）：**同一处损坏，7 种不同的告知方式**并存 ——
原语 `throw` / 接缝 `onTruncated` / 结果字段 `corrupt` / 列表 `skipped` / 旁路账本 `.repairs` /
只读返回值 `truncated` / 窗口式**有意看不到**。**缺的不是性质，是「谁能枚举全仓有哪些读真相的路径、各自怎么办」。**

## 参考语义

逐条带出处：

- **三原则①「会话真相 = 事件日志」** —— `CLAUDE.md:22`。
- **原语层的损坏三态 + 末行容忍口径** —— `packages/core/src/session/storage/jsonl.ts:280-287`（doc 注释）
  与实现 `:295`（`loadEventsDetailed`）、`:416`（`loadEvents`，薄包装、同口径）、`:558`（`readTailEvents`）。
- **可变入口：容忍末行 + 物理截断 + 落账** —— `packages/core/src/session/event-log.ts:79-105`
  （`EventLog.restore`：`repairTornTailRecorded` 截残行 + 写修复账，**不静默**；`onTruncated` 可选）。
- **只读入口：容忍末行 + 只报不修** —— `packages/core/src/session/replay.ts:36-52`
  （`replayFile` 把信号放进返回值 `truncated`，不截断、不落盘）。
- **行级校验和 fail loud 的既有先例** —— `spec/jsonl-store.md`（`G3-07`，「JSON 合法但内容被改 ⇒ fail loud」）。
- **窗口式的「有意看不到」** —— `spec/session-log-inspect.md`（`G3-10`）：`readTailEvents` 只承诺窗口内
  seq 严格递增，**不承诺整文件无损坏**（这正是省下开销的来源）。
- **修复账的读侧出口** —— `spec/repair-observability.md`（`G8-25`）：`daluo log --repairs` + server 列表 `repaired: true`。
- **只读命令的运行时含义** —— `spec/session-replay.md`（`G3-39`）决策 3。
- **既有的三种「让使用者知道」出口** —— `cli/src/log.ts:180-186`（stderr ⚠）、`cli/src/ls.ts:81-83,109`
  （`corrupt: true` + 打印 `[corrupt]`）、`core/src/agent/tools/session-search.ts:48`
  （「（跳过 N 个损坏会话：…）」）。
- **同族的「注册表 + 双向穷尽」先例** —— `spec/in-process-state.md`（`G3-36`）、`spec/no-second-truth.md`（`G3-35`）。
- **来源** —— `TODO.md` 的 `G3-38`（原述「有（深）`D§19`」；来源 `F§3#20`）。

## Solution

### 决策 1：守卫形态 = 注册表（源码）+ 测试；不是 `check:*` 脚本

- **注册表** `packages/core/src/session/corruption-policy.ts`：`TRUTH_READ_PATHS: readonly TruthReadPath[]`
  —— 逐条给出 `{ file, entry, policy, notice, why }`。它是**唯一声明处**。
- **守卫** `packages/core/test/session/corruption-policy.test.ts`：每次 `npm test` 都跑。

理由同 `G3-36` 决策 1：本仓的**结构约束**守卫全在测试层；`scripts/check-*.ts` 那条链管「源码形态 / 文档站 /
模板 / 源码预算」。这是前者。

### 决策 2：范围 = **「读会话真相（事件日志 JSONL）」的第一方调用点**

`entries` 是这条路径用到的读入口，取值闭集：

| `entry` | 含义 |
|---|---|
| `loadEventsDetailed` | 原语（给「见到过的最大 seq」的全信息版） |
| `loadEvents` | 原语（只要事件数组的薄包装） |
| `readTailEvents` | 原语（反向块读窗口） |
| `EventLog.restore` | 组合入口（**可变**：容忍末行 + 物理截断 + 落账） |
| `replayFile` | 组合入口（**只读**：容忍末行 + 只报不修） |

**旁路账本 `readRepairs` 不入面**（它读的是 `<sessionFile>.repairs`，不是真相本体），单独在「边界」登记。

**范围为什么是这四个包**：`cordis` / `cosmokit` 是内联上游（文件头 `// @ts-nocheck // vendor: …`），非本仓编写。

### 决策 3：**修掉实测到的静默洞** —— `replayFile.truncated` 必须让只读消费方说出来

`replayFile` 的 `truncated` 是**只读侧的损坏信号**（`session/replay.ts:21-22,50`）。两个只读消费方必须把它
变成**可见**，与 `daluo log` 的 ⚠ 提示同口径：

- `daluo ls`：`SessionMeta` 增 `truncated?: boolean`；`printSessions` 打印 `[torn-tail]`（与既有 `[corrupt]` 并列）。
- `daluo usage`：`UsageReport` 增 `truncated?: boolean`；`renderUsage` 打印 `[torn-tail]`。
- **零位移**：`ls.ts` / `usage.ts` 都被多处按 `file:line` 引用（`ls.ts:12-33/49/51/55/69/78/109`、
  `usage.ts:1/37/39/61`）⇒ 新字段用 **TS 接口声明合并**（`export interface SessionMeta { truncated?: boolean }`）
  **追加在文件末尾**、解构与打印改在**原行内**（行数中性）—— 引用行号**一字不动**（两文件各只在尾部增长）。
- 理由：`corrupt` 只在 **`throw`** 时置位，而末行残行**不 throw**（`replayFile` 容忍它）⇒ 今天残行**没有任何出口**。
  这不是「加个字段」，是把「只读侧的损坏必须说出来」这条性质补上（**修前必红**，见 Testing Decisions 1–2）。

### 决策 4：**策略必须逐条声明**（`policy` × `notice`）

每条路径声明两件事 —— **遇到损坏怎么办**（`policy`）与**使用者怎么知道**（`notice`）：

| `policy` | 含义 |
|---|---|
| `fail-loud` | 损坏直接抛（`throw`），由调用方/使用者接住 |
| `tolerate-last-line` | 只容忍末行物理残行；中间行 / schema / 超版本仍抛 |
| `windowed` | **有意看不到**窗口外的损坏（省下全量扫描的开销） |
| `skip-and-say` | 单个会话损坏不炸整表，但**收进列表供上层说出来** |

| `notice` | 使用者从哪知道 |
|---|---|
| `throw` | 异常本身 |
| `onTruncated` | 回调 / 接缝（runner 的 `RunInput.onTruncated` → `EventLog.restore` 的 `onTruncated`） |
| `corrupt-flag` | 结果对象的 `corrupt` 字段（+ 打印标记） |
| `skipped-list` | 结果里的 `skipped[]`（调用方负责说出） |
| `repairs-ledger` | 旁路账本 `.repairs`（`daluo log --repairs` / server `repaired: true` 可查） |
| `window` | 窗口式的「有意看不到」——如实声明，不假装 |

**`notice` 不许为空**：允许某一面**不问告调用方**（如 server 的 17 处 `onTruncated: () => undefined`），
但它在注册表里的 `notice` 必须是 `repairs-ledger`（账**确实**写了）而不是「无」——**静默必须是有据的**。

### 决策 5：**双向穷尽** + **声明成文** + 三条防塌陷自证 + 检测器自证

- **正向**：检测器实测的每个读真相文件，都能在注册表里按 `file` 找到。
- **反向**：注册表里每个 `file` 都能被检测器实测到（防**幽灵条目**）。
- **条目保真**：注册表声明的 `entry` 必须**等于**检测器在该文件实测到的入口
  （⇒ 给一个已登记文件**加一种新入口**也必红，不只是「新文件」）。
- **声明成文**：每条 `why` 非空且够长（「必须让使用者知道」要的是**声明**）。
- **防塌陷自证**（对齐 `spec/no-second-truth.md` 决策 5/6 与 `check-source-budget.ts` 的「扫描面塌陷当闸门失效」）：
  扫描面下限（第一方 `.ts` ≥ 50 个、实测文件数 ≥ 15、注册表条数 ≥ 15；且 **5 个读入口在扫描面上全部出现过**
  —— 少一个就说明检测器的正则坏了）/ 注册表每个 `file` `existsSync`。
- **检测器自证**：内存假源码塞一条 `await replayFile(f)` ⇒ 必须报出；塞一段无读点的源码 ⇒ 必须不报（负例）。

检测器写成**可注入**的纯函数（`检测读真相(文件表, 读源码)`），真判据用真源码跑、自证用内存假源码跑
（免得为自证去改真源码）。

## 边界（如实记：本片**不做**的部分）

- **旁路账本 `readRepairs` 不入面**（**2** 处调用点：`cli/src/log.ts:164`、`server/src/server.ts:652`；
  `storage/jsonl.ts:725` 是它的**定义处**，不是调用点）：它读的不是真相本体。其坏行口径已有既有判据（`G8-25`）。
- **不改 `server.ts` 的 17 处 `onTruncated: () => undefined`**：它们的 `notice` 由**旁路账本**兜
  （`G8-25` 已让修复动作落账 + 列表 `repaired: true`）。**逐条改成回调会改动 17 处读点、收益与风险不成比例**；
  本片只把它**如实登记**（`notice: 'repairs-ledger'`）。**已知未治**：`GET /sessions/:id/messages` 这类
  **单响应**里不带「本次读了残行」的标记（只在整个会话列表那一个面上有 `repaired`）。登记为候选后续。
- **不做运行时检查**：本守卫是**静态**性质（源码文本级），不跑起来验证。运行时不变量归 `TODO.md` 的 `G8-11`。
- **不覆盖内联上游**（`packages/cordis`、`packages/cosmokit`）。
- **不改原语的三态口径**：`loadEventsDetailed` 已经是 fail loud，本片不动它（只把它登记进注册表）。

## Testing Decisions

`packages/core/test/session/corruption-policy.test.ts`（守卫，**9 条**）+ `packages/cli/test/{ls,usage}.test.ts`（行为，**ls 3 + usage 4 = 7 条**）⇒ **判据 16 条**。

**行为面（先红 —— 修前必红）**：

1. ★ **`daluo ls` 报出末行残行**（3 条）：真造一份「末行物理写一半」的会话日志 ⇒ `listSessions()` 那条
   `truncated === true` 且 `corrupt` 仍缺省；`printSessions` 的输出含 `[torn-tail]`；**干净会话不误报**。
2. ★ **`daluo usage` 报出末行残行**（3 条）：同上日志 ⇒ `usageForLog()` 的 `truncated === true`、
   `renderUsage` 含 `[torn-tail]`；**干净会话不误报**（修前：无此字段 ⇒ 实测 4 条红，`AssertionError`）。
3. **既有语义不回退**（**1 条**，本片新增）：`throw` 类损坏仍印 `[corrupt]`（对 `renderUsage` **输出**断言）+ `truncated`
   必须缺省（两条出口**互斥**）；末行残行**不算** `corrupt`（用量照算）。—— `daluo ls` 那一侧由**既有**用例兜
   （`ls.test.ts` 的 `toContain('[corrupt]')`），本片只补 `usage` 那一侧（**这是变异逼出来的**：M6 首版存活
   ⇒ 补这条判据，不是改判据去迁就）。

**注册表面（收口守卫）**：

4. ★ **正向穷尽**：检测器实测的每个文件都已在注册表里（失败时打印**未登记**的 `file`）。
5. ★ **反向穷尽（无幽灵）**：注册表里每个 `file` 都能被真源码检测器实测到。
6. ★ **条目保真**：每条声明的 `entry` = 检测器在该文件实测到的入口（该文件恰好一种）。
7. ★ **防塌陷**：扫描面 ≥ 50 文件、实测文件数 ≥ 15、注册表条数 ≥ 15，且 5 个读入口**全部**命中过
   （少一个就说明检测器的正则坏了）。
8. ★ **清单 + 成文**：每个 `file` `existsSync`；每个 `why` 长度 ≥ 12；`policy` / `notice` 取值合法
   （静默必须是有据的）。
9. ★ **检测器自证（正 + 两个负例）**：内存假源码含 `await replayFile(f)` ⇒ 报出；
   **注释里的**入口名 ⇒ 不报（去注释那条启发式的判据）；无读点 ⇒ 不报。

范式参照：`packages/core/test/session/in-process-state.test.ts`（`G3-36`：读源码文本 + 可注入检测器 + 检测器自证）。

> 第 4–8 条把「**守卫自己会不会坏**」做成了判据（本仓 `G10-13`「规则必红过」的常规化）：
> 每次 `npm test` 都在重验检测器既抓得住读点、又不误报。

## Out of Scope

- 类 / 实例字段形态的读点（本片按**调用点**枚举，不做类型分析）。
- 旁路账本 `readRepairs`（见「边界」第一条）。
- `server.ts` 17 处逐条改成回调（见「边界」第二条）。
- 运行时不变量检查（归 `G8-11`）。
- 内联上游包（`cordis` / `cosmokit`）。

## 演进

- **2026-11-05（eval harness 搬家，摘一条）**：eval harness 从 `packages/core/src/eval/` 搬到 `scripts/eval/`
  （内核边界收敛：它是仓级工具，唯一消费者 `scripts/run-evals.ts`）⇒ 注册表 **19 → 18 文件**。
  摘除依据：扫描面 = 第一方包 src（本片 Problem Statement 的口径），搬进 scripts/ 后与其它仓级脚本
  同分类；「末行残行 ⇒ 用例失败」的行为由 harness 判据自己钉（`spec/eval-harness.md` 决策 1）。

- **2026-10-13（`G3-06` 连带登记）**：外部会话导入新增一处读真相的路径（`session/external-import.ts` 读**目标**会话做
  resync；源是外部格式，不走本仓读入口）⇒ 注册表 **18 → 19 文件**（守卫的双向穷尽当场抓到，正路登记）。

- **2026-10-13（`G3-14` 连带登记）**：消息级回退新增一处读真相的路径（`session/revert.ts` 读**源会话**——
  源在回退里是只读的，回退只 fork 前缀）⇒ 注册表 **17 → 18 文件**（守卫的双向穷尽当场抓到，正路登记）。

- **2026-10-10（本片）**：`G3-38`「一条损坏的真相必须让使用者知道」从**逐点自觉**变成「**可枚举的注册表 +
  每次 `npm test` 都会跑的守卫**」。基线 **17 文件 / 37 调用点 / 扫描面 242 文件**（与探针一致）；**修掉一处真静默洞** ——
  `replayFile.truncated` 在 `daluo ls` / `daluo usage` 被丢弃。**判据 16 条**（守卫 9 + CLI 7）、
  **变异 17/17 真红**（0 号基线自检先绿；覆盖 = 行为面 6 + 守卫检测器 4 + 注册表 7；另有 1 条补洞 —— M6 首版存活
  ⇒ 补「`throw` 类损坏仍印 `[corrupt]`」）。**零位移**：`ls.ts` / `usage.ts` 的 `file:line` 引用行号**一字未动**
  （新字段走 **TS 接口声明合并**追加在文件末尾），`internal.ts` **文末追加 1 行**（`1 insertion(+), 0 deletions(-)`）。
  实现与判据同 commit；`TODO.md` 的 `G3-38` 勾选，来源记为 `F§3#20`、`D§19`。
