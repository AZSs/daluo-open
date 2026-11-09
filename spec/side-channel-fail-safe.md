# 旁路记录绝不抛（降级 + 出声）

> 状态：**proposed（2026-10-10）**。`TODO.md` 的 `G3-32`（`TODO.md:1431`）与 `G8-24`（`TODO.md:1700`），
> 两条**同源**（同一来源 `I#30`）；`P0-27`（`TODO.md:1093`）是**合集**里的同一条（四条之③），
> 按 P0 族惯例**不勾选**、只加注记。
> 上游来源 `spec/agent-parity.md:666-677`（「JSONL 崩溃安全的四个细节（旁路日志不能反过来害主流程）」）
> 第 ③ 条：「**记录器绝不抛**（所有记录方法包 `safe()`，失败降级为 warn）」；
> 同处判据：「注入一个会抛的日志后端 ⇒ agent run **仍然成功**（记录器不抛）」。
> 前序已落同族：`G3-34`（四细节之④，`spec/event-size-limit.md`）、`G3-30` 第三条（`spec/repair-observability.md`）；
> 本片是被 `spec/event-size-limit.md:45,156` 明确 defer 的那一条。
> 实现落 `packages/core/src/session/storage/side-channel.ts`（新）+ `jsonl.ts`（`recordRepair`）
> + `agent/tool-result-budget.ts`（两处落盘 + 一处 mkdir）。
> 契约底座：`spec/jsonl-store.md`（IO 纪律）、`spec/repair-observability.md`（修复账本）。

## Problem Statement

「旁路」在本仓有明确所指：**不参与 fold、不是会话真相**的那些写入 —— 修复账本（`<file>.repairs`）、
工具结果的溢出产物（`.txt`）。它们的失败语义**今天三种写法并存，且两种是错的**：

1. **会打崩主流程**（真 bug）。`recordRepair`（`jsonl.ts:708-720`）在 IO 失败时 **`throw`**
   （`jsonl.ts:715`：非 `ENOENT` 一律抛）。它被 `repairTornTailRecorded`（`jsonl.ts:750-768`）
   逐层 `await`，而后者在 `EventLog.restore` 的截断分支被调（`event-log.ts:100-103`）
   ⇒ **一份旁路账本写不进去，会让整次「会话续跑」失败** —— 明明会话日志本身完好无损。
   这正是上游那句标题要防的：**旁路日志不能反过来害主流程**。
2. **静默吞**。`tool-result-budget.ts` 的两处落盘失败各有兜底（`:208` 退内联、`:244` 内联省略），
   行为对，但**一声不响**：磁盘满了 / 目录不可写，使用者永远不知道有一部分上下文被换成了有界省略。
   `budgetTurn` 的产物根 `mkdir` 失败（`:268`）同样静默退化成 A-only。
3. **确需 fail loud**（对的那一种）。`atomicWriteFile`（`atomic-file.ts:68-90`）写的是**配置 / 设置的真源**，
   失败必须抛（静默保存失败比崩更糟）。

⇒ 缺的不是「每种情况各写各的对错」，而是**一条能回答「这处写盘失败该怎样」的机械口径**：
处所分类成文、`side-channel` 类**必须**经同一道 seam、**不许静默**、真相写**不许**被它吞。

## 参考语义

逐条带出处；**本仓既有纪律一律继承**，不发明第二套：

- **旁路的定义（本仓原话）**：修复账本「**旁路元数据**，不是会话真相」（`jsonl.ts:682`）、
  「**旁路审计材料**，不是『事件即真相』那条路」（`jsonl.ts:706`）；`spec/repair-observability.md:50`
  决策 1；`spec/corruption-policy.md` 把它的 `notice` 记为 `repairs-ledger`。
- **真相写的反面教材（正解）**：`atomicWriteFile`（`atomic-file.ts:68-90`）—— 失败即抛，
  且「清理失败不吞原始 rename 错误」（`:84-86`）。这是「**有意的** fail loud」。
- **旁路写**：`recordRepair`（`jsonl.ts:708`）、`tool-result-budget.ts:204` / `:240`（溢出产物）。
- **调用链（本片要断的那条）**：`event-log.ts:100-103`
  → `repairTornTailRecorded`（`jsonl.ts:754`）→ `recordRepair`（`jsonl.ts:708`）。
- **`G3-36` 的注册表口径**（`spec/in-process-state.md`）：**双向穷尽**（检测器实测 ⇄ 注册表）+
  三条防塌陷自证 + 检测器自证。本片沿用同一套形状，只是被登记者从「可变绑定」换成「写盘调用点」。
- **既定 warn 先例**：`skill/registry.ts:34` 的 `this.warn = opts.warn ?? ((m) => console.warn(m))`
  —— **可注入、缺省 `console.warn`**。本片沿用（不新造模块级可变量 ⇒ 不触 `G3-36` 射程）。

## Solution

### 决策 1｜唯一组合点 `safeSideChannel(what, fn, warn?)`

新模块 `packages/core/src/session/storage/side-channel.ts`：

```ts
export type WarnSink = (message: string) => void
export const SIDE_CHANNEL_WARN_MARK = '[side-channel]'
export function sideChannelWarn(what: string, error: unknown, warn: WarnSink = console.warn): void
export async function safeSideChannel(what: string, fn: () => Promise<unknown>, warn?: WarnSink): Promise<boolean>
```

- `safeSideChannel`：`await fn()` 成功 ⇒ `true`；抛 ⇒ **捕获**、经 `sideChannelWarn` 出声、返回 `false`。
  **绝不把异常抛给主流程**（这是决策 2 的全部依据）。
- `sideChannelWarn` 是**唯一的 warn 出口**（`safeSideChannel` 也走它）⇒ 同一件事只有一种喊法。
- `warn` 是**参数**（缺省 `console.warn`），**不是模块级可变量** ⇒ 不进 `G3-36` 的注册表射程。

### 决策 2｜旁路写必须经 seam；真相写不许经 seam

- `recordRepair`（`jsonl.ts:708`）：把「写 + ENOENT 自愈重试」整体交给 `safeSideChannel('repair-ledger', …)`。
  **签名与返回类型不变**（仍是 `Promise<void>`，仍只被 `repairTornTailRecorded` 调）。
  ⇒ 修掉 Problem ①：账本写不进去时，`EventLog.restore` **照常返回**，只多一条 warn。
- `tool-result-budget.ts`：两处落盘（`:201-210`、`:236-248`）与产物根 `mkdir`（`:266-270`）
  改经 seam ⇒ 兜底语义**逐字不变**（仍然退内联 / A-only），但**多一条 warn**。修掉 Problem ②。
- `atomicWriteFile` **不动**：它是真相写，必须 fail loud。这条由反向判据钉住（见 Testing 10）。

### 决策 3｜写盘调用点收成可枚举注册表 `WRITE_SITES`

`side-channel.ts` 内导出 `WRITE_SITES: readonly WriteSite[]`，逐条
`{ file, role, sites, why }`：

| `role` | 含义 | 失败语义 |
|---|---|---|
| `truth` | 真相 / 原子替换（配置真源） | **必须抛**（fail loud），不许被 seam 包 |
| `side-channel` | 旁路记录（账本 / 溢出产物） | **必须经 seam**，降级 + warn，绝不抛 |
| `tool-artifact` | 工具产物（沙箱 profile 等内部件） | 失败是工具结果的一部分，由 dispatch 表达 |
| `user-file` | 用户文件 / shell rc / 上传落盘 | 失败由调用方（工具 / HTTP）表达 |

当前实测 **11 处调用点 / 9 个文件**（口径 = 检测器，见决策 4）。

### 决策 4｜双向穷尽 + 保真 + 三条防塌陷 + 检测器自证（守卫）

守卫测试 `packages/core/test/session/storage/side-channel.test.ts`（**不是** `check:*` 脚本 ——
本仓结构约束守卫一律在测试层，同 `G3-35`/`G3-36`/`G3-38`）：

- **检测器**：扫第一方包（`core`/`server`/`cli`/`protocol` 的 `src`）全部 `.ts`，
  去注释行后数 `writeFile(` / `appendFile(` / `createWriteStream(` 的**文件**与**调用点数**。
- **双向穷尽**：检测器实测的文件集合 ⇄ `WRITE_SITES` 的 `file` 集合，两向相等；`sites` 计数逐个相等。
- **`role` 保真**：
  - `side-channel` 的文件**必须**出现 `safeSideChannel(`（源码级）；
  - 其余三类的文件**不许**出现 `safeSideChannel(`（源码级：真相 / 产物不许被吞）。
- **防塌陷自证**：扫描面 `.ts` ≥ 50、写盘文件 ≥ 8、写盘调用点 ≥ 10、四种 `role` 都出现过。
- **检测器自证**：内存假源码（真写盘点 + 注释里的 `writeFile(` + 非调用的字符串）⇒ 只报真的。
- **声明成文**：每条 `why` ≥ 12 字；`role` ∈ 闭集；`file` `existsSync`。

## 边界（本片不做）

- **不覆盖 `open()` + `handle.write` 形态的写**：真相同步写走的是句柄（`log-io.ts:39/43/45`、
  `atomic-file.ts:75`），不在 `writeFile`/`appendFile`/`createWriteStream` 面内 ——
  检测面**如实标小**，其 fail loud 由反向判据（Testing 10）钉住，不假装面能覆盖它。
- **不改 `server.ts` 的 `readRepairs` 消费点**（`:652` 已 `.then(…, () => false)` 降级）；
  **不改 `cli/src/log.ts:174`**（账本损坏 → 退出码 `4` + stderr，**这是有意的 fail loud**，审计材料不许被静默当成「没修过」，见 `spec/repair-observability.md` 决策 4）；行号随 `G8-26`（`daluo log --export`）位移从 `:164` 更正为 `:174`。
- **不动 `runner.ts` 的自动提取旁路**（`:1063` 注释已声明「静默不阻断 run」）：它不写盘，
  且「要不要出声」是另一条性质（该处是有意静默），本片不替它改口径。
- 不做 warn 的去重 / 聚合 / 上报 / 落盘（warn 是当次进程内的即时披露）。
- 不做 `readRepairs` 的重复捕获；不把 seam 铺到读侧。

## Testing Decisions

- **测什么**：① seam 本身（成功不吵、失败降级且出声、**绝不抛**）；② 两个真消费方的**端到端**降级
  （修账写失败 ⇒ `EventLog.restore` 仍成功；工具结果落盘失败 ⇒ 退内联 + warn）；
  ③ **反向边界**（真相写失败仍 fail loud）；④ 注册表守卫（决策 4 那些）。
- **好测试的样子**：用**真实临时文件**（`fs.mkdtemp`），不 mock fs；故障注入用**目录占位**
  （把 `<file>.repairs` 建成**目录** ⇒ `EISDIR`；父路径是文件 ⇒ `ENOTDIR`），不 mock 模块。
  「不抛」类判据写成 `捕获(结果) → expect(结果.错误).toBeUndefined()`，**别用 `expect(...).resolves`**
  （真抛出来是「崩出来的红」，不是 `AssertionError`）。
- **在哪测**（实测 **17 条**）：
  - `packages/core/test/session/storage/side-channel.test.ts` —— 11 条（seam 本体 + 注册表守卫 + 检测器自证）；
  - `packages/core/test/session/storage/side-channel-degrade.test.ts` —— 4 条（修账端到端 + 反向边界）；
  - `packages/core/test/agent/tool-result-offload-degrade.test.ts` —— 2 条（工具结果落盘端到端）。
  既有 `tool-result-budget.test.ts` **不动**；`docs/` 站对 `.ts` 的行号引用是**基准版本绑定**的
  （`check-docs-site.ts` 对着页面声明的 `3efdfa5` 用 `git show` 取原文判，工作树位移不算页面说谎）——
  所以本片只对 `jsonl.ts` 用了**净零位移**：导入区 −1/+1 相抵、`recordRepair` 正文 +2，
  于是只有 `719` 之后的行 +2（`readRepairs` 定义 `723 → 725`，`spec/corruption-policy.md` 那处引用同笔更新）。

- **判据（17 条）**：

  **seam 本体 + 守卫**（`side-channel.test.ts`，11 条）
  1. ★ 成功 ⇒ `true`，且**不**产生任何 warn（噪声防护）。
  2. ★ 失败 ⇒ `false` + 恰一条 warn（含 `[side-channel]` + `what` + 原因），**绝不抛**。
  3. 不注入 sink ⇒ 走缺省 `console.warn`（spy 可观测，同一出口）。
  4. `sideChannelWarn` 与 `safeSideChannel` 用**同一个**前缀。
  5. ★ 前缀是**字面**的 `[side-channel]`（钉字面量，不用导出常量自指 —— 理由见「变异验证」M3）。
  6. ★ **双向穷尽**：检测器实测文件集合 ⇄ `WRITE_SITES` 两向相等，`sites` 逐个相等。
  7. ★ **`role` 保真**：`side-channel` 类**必须**出现 `safeSideChannel(`；其余三类**不许**出现。
  8. ★ **防塌陷自证**：扫描面 `.ts` ≥ 50、写盘文件 ≥ 8、调用点 ≥ 10、四种 `role` 齐。
  9. 条目保真：`why` ≥ 12 字、`role` ∈ 闭集、`file` `existsSync`、`sites` ≥ 1。
  10. ★ 检测器自证（正例）：内存假源码里的真写盘点被数出（含句柄形态）。
  11. 检测器自证（负例）：注释里的 / 不带左括号的字符串**不**算。

  **修账端到端**（`side-channel-degrade.test.ts`，4 条）
  12. ★ **真相写失败仍 fail loud**：`appendEvent` 到目录占位的路径 ⇒ 抛（不许被 seam 吞）。
  13. ★ `recordRepair` 写不进去（账本路径被目录占住 ⇒ `EISDIR`）⇒ **不抛** + 一条 warn（含 `repair-ledger`）。
  14. ★ **修账写失败 ⇒ restore 仍成功**：末行残行 + `<file>.repairs` 是**目录** ⇒
      `EventLog.restore` 返回、`snapshot()` 完整、**残行仍被真截掉**、一条 warn。（修前 `EISDIR` 抛出）
  15. 账本写得进去 ⇒ **不吵**、账本恰一条（降级只在失败时出声）。

  **工具结果端到端**（`tool-result-offload-degrade.test.ts`，2 条）
  16. ★ A 级：产物根是**已有文件** ⇒ 仍退内联（有界、无「Full output saved to」、`rawLen === null`）**且**一条 warn。
  17. ★ 批级：产物根 `mkdir` 失败 ⇒ 整批退化 A-only**且**一条 warn（含 `tool-results-root`）。

  > **先红读数**（`.scratch/g3-32-2026-10-10/red-before.raw.txt`）：`EXIT=1`、`Tests 12 failed | 4 passed (16)`、
  > `AssertionError` ×12。**仍绿的 4 条**＝ 12（反向边界，本来就成立、本片把它**钉住**）、
  > 15（降级只在失败时出声）、10、11（检测器自证是**新写的检测器**在自证自己）——
  > 前两个是**方向正确**，后两个是**检测器自证**，都**不是**被修红的。
  > ⚠️ 该读数取自**判据 5 尚未补入**之时（所以是 16 条）。判据 5 是变异步骤里为打死 M3 才补的
  > ⇒ 它的红**由 M3 实测坐实**（把常量改错 ⇒ 该条以 `AssertionError` 变红，kill matrix 逐条可查）
  > ⇒ **17 条没有一条缺红的实证**（12 条先红 + 1 条变异红 + 那 4 条本来就不该被修红）。

## Out of Scope

- `server.ts` / `cli` 侧新增 warn 出口（它们的降级已各自就位，见「边界」）。
- warn 的格式协商 / 级别（`[side-channel]` 一个前缀到此为止）。
- `open()`+`handle.write` 形态的写盘分类（见「边界」第一条）。
- 上游四细节里仍未做的两条（header 与首事件同次 append / 分片为真相）—— 各自另立片。

## 演进

- **2026-11-05（eval harness 搬家，摘一条）**：eval harness 从 `packages/core/src/eval/` 搬到 `scripts/eval/`
  （内核边界收敛：仓级工具）⇒ WRITE_SITES 摘除其 `user-file` 条目。依据：检测器扫描面 = 第一方包 src
  （决策与本片「扫第一方包全部 .ts」的口径一致），搬进 scripts/ 后与其它仓级脚本（如
  record-session-fixture.ts，从未入面）同分类；其「铺不进文件 ⇒ 用例失败」的 fail-loud 由 harness
  判据自己钉（`spec/eval-harness.md`）。防塌陷下限（写盘文件 ≥ 8、四种 role 都出现）不受影响。

- **2026-10-10（本片）**：首落。「旁路写失败该怎样」从**三种写法并存（且两种是错的）**变成
  「**一条 seam + 一张分类表 + 每次 `npm test` 都跑的守卫**」。
  变异验证 10 条全部真红（`.scratch/g3-32-2026-10-10/mutation-run.txt` + kill matrix）。
  **其中 M3（把 `SIDE_CHANNEL_WARN_MARK` 换成 `'[sidechannel]'`）首版存活** —— 因为 seam 那两条判据
  用**导入的常量**断言，常量一改判据跟着变（**自指**）。按纪律补了**缺的那一格**（判据 5：钉**字面量**），
  重跑即红，**没有改判据去迁就变异**。这条是「把口径写成常量」类判据的通用陷阱。
  修掉两处真问题：
  ① `recordRepair` 的抛会打崩 `EventLog.restore`（旁路害主流程）；② `tool-result-budget` 的
  两处落盘 + 一处 mkdir 降级**静默**（兜底对了，但使用者不知道）。基线 **11 调用点 / 9 文件**。
  同源三条一并收口：`G3-32` + `G8-24` **勾选**（各自 +1 ⇒ 已完成 +2）、`P0-27`（合集第③条）
  **只加注记、不勾选**（口径不变）。判断记录见 `TODO-archive/2026-09.md` 对应节。
