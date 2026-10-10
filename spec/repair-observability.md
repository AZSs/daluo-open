# 崩溃修复的可观测性（修复账本 + 如实披露）

> 状态：**proposed（2026-10-09）**。`TODO.md` 的 `G8-25`（`TODO.md:1701`），**部分**同源 `G3-30`
> （`TODO.md:1429`；它三条里的「恢复时…三种损坏分别处理并记 `notes` + `repaired`」那一条）。
> 上游来源 `I#28` / `I§4#3`（`spec/agent-parity.md:666-677`：崩溃安全四细节之一 ——
> 「恢复时以分片为真相、索引只当缓存，并区分三种损坏，分别处理并记 `notes` + `repaired`」，
> 判据「三种损坏样本各一条用例且**修复动作写进 `notes`（不静默）**」）。
> 实现落 `packages/core/src/session/storage/jsonl.ts`（**追加在文件末尾**，见「零位移」）
> + `packages/cli/src/log.ts` + `packages/server/src/server.ts` 的会话列表。
> 契约底座：`spec/jsonl-store.md`（格式与 IO 纪律）、`spec/session-log-inspect.md`（`daluo log`）。

## Problem Statement

三件事各自都成立，合起来却留了一个洞：

1. **修复是写操作，却无痕。** `EventLog.restore`（`event-log.ts:79`）遇末行 torn tail 会调
   `repairTornTail`（`jsonl.ts:264`）**物理截断**文件 —— 否则残行会在下次 append 时变成「中间损坏行」，
   让会话在下一次启动时彻底不可读。但截断之后**什么都不留**：不落盘、不返回、不进日志。
   事后无法回答「这个会话被修过吗 / 什么时候 / 丢了几个字节」。

2. **披露是瞬时的，且多数路径直接丢。** 修复与跳过只经回调传出（`TornTailInfo` `jsonl.ts:207` /
   `IgnoredEventInfo` `jsonl.ts:233`）。全仓 **43 处** `EventLog.restore` 里有一大批传
   `onTruncated: () => undefined` —— `server.ts` **17 处**（`cli/src/usage.ts:39`、`cli/src/ls.ts:69` 两处已随 `G3-39` 改走只读 `replayFile`，不再进这条路径）；
   `onIgnored` 的生产消费方只有 `cli/src/log.ts:154` 一处。⇒ 走这些路径时，**修复是静默的**。

3. **披露只在当次进程内有意义。** 「刚才 restore 时截过一次」这个事实随进程消失；下次 `daluo ls`
   看到的是一个看起来完好无损的会话 —— 恰恰是最该告诉使用者的事被抹平了。

这正是 `I§4#3` 那条判据要防的：修复动作**必须**写进一份可查的 `notes`，不许静默。

## 参考语义

逐条带出处；**本仓既有纪律一律继承**，不发明第二套：

- **修复本体**：`repairTornTail(file)`（`jsonl.ts:264`）—— 只保留到最后一个 `\n` 为止，纯截断、无返回。
  调用点唯一：`EventLog.restore` 的 `if (truncated)` 分支（`event-log.ts:100-102`）。
- **回调形状**：`TornTailInfo { file, line, reason }`（`jsonl.ts:207`）/ `IgnoredEventInfo { file, line, type, seq? }`
  （`jsonl.ts:233`）—— 已有、**不改**。
- **旁路命名的既成先例**：`writerLockFile(logFile)` = `` `${logFile}.writer` ``（`writer-lock.ts:22`）——
  与会话日志同目录、同前缀、**不落 `.jsonl` 后缀**。修复账本沿用同一形状。
- **会话枚举的既成口径**：6 处按 `endsWith('.jsonl')` 数会话 —— `cli/src/usage.ts:61`、`cli/src/ls.ts:55`、
  `cli/src/log.ts:82`、`core/src/session/search-index.ts:82`、`core/src/session/search.ts:80`、`server/src/server.ts:634`。
  ⇒ 账本命名**不得**以 `.jsonl` 结尾。
- **IO 纪律**：`spec/jsonl-store.md`（版本头 / fsync / 回滚 / 损坏行 fail loud / torn tail 容忍）；
  `spec/session-log-inspect.md` 明确「**读侧修文件是不可接受的副作用**（那是写操作）」。
- **「没有第二真相」**：`G3-35`（派生索引不被真相路径读取）。账本是**旁路元数据**，不参与 fold。

## Solution

### 决策 1｜修复账本是**旁路文件**，不是会话真相

`<sessionFile>.repairs`（`repairLedgerPathOf(file)`）—— append-only JSONL，一行一条 `RepairNote`。

- **命名对齐先例**：形状与 `${logFile}.writer` 完全一致（`writer-lock.ts:22`）。
- **后缀不落 `.jsonl`**：否则上面 6 处枚举会把账本当成会话，`daluo ls` / `daluo usage` 立刻多出一堆假会话。
  `${logFile}.repairs` 不匹配该后缀，**6 处枚举零影响**。
- **不进真相路径**：账本**不被** `loadEvents*` / `fold` / 检索 / 派生索引读取。会话真相仍是那份 `.jsonl`。

### 决策 2｜账只在**真发生物理修复**时写

`repairTornTailRecorded(file, info, at?)`：先取 size → 调 `repairTornTail` → 再取 size。
**两值相等 ⇒ 没有残行可截 ⇒ 不写账**（干净文件零痕迹，与「读侧不写」同精神）。
`repairTornTail` 本体**不动**（仍是纯截断原语，保住它的行号与语义）；记录由 wrapper 承担。

### 决策 3｜`RepairNote` 形状（如实、最小、可扩展）

```ts
interface RepairNote {
  at: string           // ISO 8601 时刻
  kind: 'torn-tail-repaired'
  line: number         // 1-based，含版本头
  droppedBytes: number // 本次截掉的字节数
  reason: string       // 原残行的 JSON 解析失败原因（取自 TornTailInfo.reason）
}
```

`kind` 是**判别式**：将来若有第二种修复动作（如索引重建），加一个变体即可，既有字段不动。

### 决策 4｜读侧原语 `readRepairs(file)`

返回 `RepairNote[]`。ENOENT → `[]`（**没修过就是空账，不是错误**）。
**行损坏 → fail loud**（`corrupt repair ledger at <file>:<line>`）：与主日志同纪律 ——
账本是审计材料，**它的损坏不该被静默当成「没修过」**。

### 决策 5｜消费方：CLI 一个出口 + HTTP 侧一个标志

- `daluo log --repairs`：打印该会话的修复账（空账 → 明说「无修复记录」）；账本损坏 → 退出码 `4`（`EXIT.corrupt`）。
- `server` 会话列表条目：账本非空时带 `repaired: true` —— 与既有 `archived` / `waiting` / `running` / `labels`
  同档的**状态标志**（`server.ts:651-658`）。账本损坏 ⇒ **降级**（不写该字段、列表仍 200）：
  列表是只读汇总，不该被一份审计文件打掉。

### 决策 6｜读侧不得因它变成写侧

账**只由** `repairTornTailRecorded` 写，而它**只在** `EventLog.restore` 的截断分支被调。
纯读路径（`loadEvents` / `daluo log` 默认打印）**不写账** —— 它们连 `repairTornTail` 都不调
（`spec/session-log-inspect.md` 的口径）。**「读侧无写副作用」是一条要保持的性质，不是巧合。**

### 决策 7｜忽略事件不落账（如实记）

「跳过 ignorable 未知事件」发生在**读**里（`loadEventsDetailed` 的行循环内），落账就等于**读侧写盘** ——
与决策 6 冲突。它仍由回调如实披露（`daluo log` 已在打印），本片**不**为了它把读侧变成写侧。

## 边界（本片不做）

- 不做自动重试修复：一次截断就是终态。
- 不做账本轮转 / 清理 / 大小上限：每次**真修复**才写一行；正常使用下它恒为空文件、甚至不存在。
- 不把账本喂给 `fold` / 检索 / 派生索引。
- 不改 `repairTornTail` 本体，不改 `TornTailInfo` / `IgnoredEventInfo` 形状（纯加法）。
- 不做跨机 / 云端修复协调。

## Testing Decisions

- **测什么**：账本的落盘行为（真修复才写、字段如实、append-only、命名安全）与「读侧不写」这条性质；
  以及两个消费方（CLI / HTTP）的如实披露与降级。**真实临时文件**（`fs.mkdtemp`），不 mock fs。
- **好测试的样子**：

  **存储层**（`packages/core/test/session/storage/repair-ledger.test.ts`）
  1. ★ 干净文件零痕迹：`repairTornTailRecorded` 在**无残行**文件上 ⇒ 不建账本。
  2. ★ 真修复 ⇒ 账本恰一条，字段如实（`kind` / `line` / `droppedBytes > 0` / `at` 可解析 / `reason` 非空）。
  3. `readRepairs` round-trip：写两条 ⇒ 读回两条、顺序 = 写入顺序。
  4. 账本不存在 ⇒ `readRepairs` 得 `[]`（不抛）。
  5. ★ 命名安全：临时目录里一个会话 + 一个账本 ⇒ `readdir().filter(endsWith('.jsonl'))` 只数到会话。
  6. ★ 账本行损坏 ⇒ `readRepairs` fail loud（含 `corrupt repair ledger` 与行号）。
  7. `repairTornTail` 本体行为不变：无残行 ⇒ 文件逐字节不变；有残行 ⇒ 截到最后一个 `\n`。

  **集成**（`packages/core/test/session/storage/event-log-repair.test.ts`）
  8. ★ `EventLog.restore` 遇 torn tail：文件被截断 **且** 账本出现一条（「不静默」的运行时证据）。
  9. ★ 纯读不写账：`loadEvents(file)` 读完 torn-tail 文件 ⇒ 文件**未变**、账本**不出现**。
  10. 干净会话 `EventLog.restore` ⇒ 无账本。

  **CLI**（`packages/cli/test/log-repairs.test.ts`）
  11. `daluo log <file> --repairs`：有账 ⇒ 逐条打印；无账 ⇒ 明说「无修复记录」且退出码 0。
  12. `--repairs` 账本损坏 ⇒ 退出码 `4`，错误走 stderr。

  **Server**（`packages/server/test/session-status.test.ts`，并入既有文件）
  13. 会话列表：有账本的会话带 `repaired: true`，无账本的不带；账本损坏 ⇒ 该条**不带** `repaired`、
  **且该行其余状态（标题等）不丢**（降级只丢这一个字段，不是整行回落）、列表仍 200。

- **在哪测**：`packages/core/test/session/storage/`（真实临时目录，`afterEach` 清理）+ `packages/cli/test/`
  （喂 argv + 假 `io`，同 `log.test.ts` 范式）+ `packages/server/test/`。
- **seam 确认**：只测 `repairTornTailRecorded` / `readRepairs` / `repairLedgerPathOf` 与 `EventLog.restore`
  公共面；不测 `repairTornTail` 内部实现。

## Out of Scope

- 账本的 UI 呈现（本片只到 HTTP 字段；`page.js` 是否消费是后续片）。
- 忽略事件落账（决策 7）。
- 修复的自动重试 / 告警 / 上报。
- 记忆日志与工作区日志的修复账：它们的 torn tail 走 `log-io.ts`，本片只做**会话日志**。
- 「三种损坏」里的另两类（seq 非单调 / 首行非 header）：前者**已是 fail loud**（抛出即披露，
  `jsonl.ts:401-405`），后者在本仓**不是损坏类** —— 版本头是**可选**的（老日志无头照读，格式向后兼容），
  故「首行非 header」不成立，如实不做。

## 演进

- **2026-10-09（本片）**：首落。会话日志的修复动作**第一次留下可查的账**。
  `jsonl.ts` 末尾追加 `RepairNote` / `repairLedgerPathOf` / `recordRepair` / `readRepairs` /
  `repairTornTailRecorded`（**零位移**：`event-log.ts` 只做 2 处**1 行换 1 行**——import 行加名 +
  调用点 `repairTornTail(file)` → `repairTornTailRecorded(file, truncated)`；`jsonl.ts:139/:295/:401`、
  `event-log.ts:79/:92/:151/:169/:179/:194` 全部原样）；`event-log.ts` 的修复调用点**唯一**，
  故 43 处 `EventLog.restore`（含 server 17 处 + `cli/src/usage.ts:39` + `cli/src/ls.ts:69`
  那些 `() => undefined`）**一处修、全局有账**。消费方：`daluo log --repairs` + server 会话列表
  `repaired: true`。判据与变异记录见 `TODO-archive/2026-09.md` 的对应节。
- **2026-10-09（本片，账本上调）**：本片给 `server.ts` 加了 3 行（会话列表的 `repaired` 标志）⇒
  `packages/server/src/server.ts` 撞上 `G10-05` 的巨石 ceiling（4121）。**走闸的正路**：
  `scripts/source-budget.json` 里把该 ceiling 显式上调到 **4124**，并留一条 `notes` 条目说明理由
  （不是静默上调 —— P3 判定当场验过：只把 note 的 `to` 写错就会报 `silent-raise` 并退出码 1）。
  **这是本仓第一次执行「棘轮的合法上调」这条路径**，可作为后续同类改动的样例。
