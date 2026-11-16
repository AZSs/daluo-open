# JSONL 事件日志存储层（v1）

> 状态：**accepted（已实现，typecheck 0 错 + 存储层单测 9 用例全绿）**。三原则①「会话真相 = 事件日志」的**落盘侧**：append-only JSONL 是唯一事件日志，事件先追加、投影后推导（禁 result-sourced）。
> 契约 `spec/session-event.md`；重放 `spec/fold.md`。本 spec 与实现同 commit 同步；实现落 `packages/core/src/session/storage/jsonl.ts`。
> **格式稳定性 / 对外定位**：见 `spec/session-event.md` 头部那段——本格式是**内部真相格式**（对内向前兼容、
> 破坏性变更只走 compaction + 版本头 bump），**不承诺第三方直接消费**；对外契约走 SDK / CLI 结构化输出 / HTTP API。

## Problem Statement

fold 只投影"内存里传入的事件数组"。事件从哪来？必须落盘：核心每次 append 一个新事件，崩溃后能读回全部事件再 fold。JSONL 是契约选定的唯一事件日志格式（tech-stack.md）——一行一个事件，append-only。缺一层：事件 ↔ JSONL 文件的纯读写。

## Solution

纯文件读写层，`(filePath, event)` 粒度的 append / load，不涉 session 目录管理（那是拼接层/后续模块）。文件首行 = 格式版本头（为 schema 演进/compaction 预留通道），其后每行一个 SessionEvent 本体。

### 领域语言（续）

**JSONL 事件日志**：每个事件一行、append-only 的文件。首行格式版本头，其余行是 SessionEvent 本体（非 envelope）。
_Avoid_: 事件外另存 seq/time 信封（daluo seq/ts 已在事件内）。

**torn tail**：崩溃写一半的残行。load 遇之**容忍截断**（保留其前已落盘事件）+ `onTruncated` 信号（演进，见下）。

> **演进（2026-09-11，spec/agent-complete.md G3）**：原 v1 声明「torn tail 一律 fail loud」。实践中这会让**整个会话弃档**——`--resume` 直接失败，用户只能删日志丢历史。决策改为容忍，但边界严格：
> - 仅**末行**且 **JSON 解析失败**（=物理写一半）**且前面已有成功解析的事件**（作崩溃锚点）才容忍；
> - 中间行损坏、末行 JSON 合法但 schema 非法（=逻辑脏数据）、整体非 JSON（如 `not-json`）→ **仍 fail loud**（不把真损坏误判为崩溃残行而静默吞）；
> - `EventLog.restore` 容忍后**物理截掉残行**（`repairTornTail`）——否则残行会在下次 append 时变成「中间损坏行」使会话下次启动彻底不可读（本次容忍反成陷阱）；
> - `loadEvents` 提供 `tolerateTornTail: false` 回到严格模式（显式可选）。

## User Stories

1. 作为核心，我想把事件 append 到一个 JSONL 文件（不存在则建并写版本头），以便事件即持久。
2. 作为核心，我想从 JSONL 文件读回全部事件并逐行 zod 校验，以便 fold 重放有合法输入。
3. 作为核心，我想读不存在的文件得到空数组（视为新会话），以便首个 append 前 load 是合法操作。
4. 作为核心，我想文件尾是 torn tail（写一半）时**容忍截断并告知**，以便崩溃后会话仍可续跑而非整个弃档。
   - ~~原 v1：读抛错，不静默丢真相~~ → 演进理由见上（弃档代价高于截断代价；且截断经 `onTruncated` 明确告知，非静默）。
5. 作为核心，我想文件格式版本高于当前时读抛错「需升级」，以便破坏性迁移不被静默忽略。

## Implementation Decisions

### 1. 文件格式

```
第 1 行：  {"$daluoFormat": 1}
第 2..N 行：每个 SessionEvent 本体 + 可选存储字段 `$sha256`（见「演进：行级校验和」；末尾 \n）
```

- 版本头不是事件（无 sessionId/seq），load 时跳过；仅作为格式版本声明。
- 版本常量：`DALUO_FORMAT_VERSION = 1`（当前）。
- 行分类：首行 `parseVersionHeader`（整数 `$daluoFormat` ≥ 1 **且没有 `type` 键** → 是版本头；`type` 是事件的必有标记，两个判据不重叠，见演进节）→ 命中则记版本、从第 2 行起当事件；未命中（老文件/无头）→ 从第 1 行起当事件，版本视为 1（宽容回退，配合迁移）。

### 2. API（纯文件读写，无目录状态）

```ts
serializeEvent(event: SessionEvent): string          // JSON.stringify({...event, $sha256}) + "\n"
appendEvent(file: string, event: SessionEvent): Promise<void>
loadEvents(file: string): Promise<SessionEvent[]>     // ENOENT → []
```

- append：`fs.open(file, 'a')`；以 **open 后 `size === 0`** 判「首次写入」先写版本头（非预 stat——即使上次回滚 truncate 留了 0 字节空文件，本次 append 也补写版本头，避免空文件永久无头）；写事件行后 `handle.sync()`（fsync 保证持久）；写失败回滚 truncate 到写前大小。
- load：`fs.readFile`；按行 parse——空行跳过；每事件行 `SessionEvent.parse`（zod）。**中间行**任何失败 → throw；**末行**物理写一半且前面有完整事件 → 容忍截断（`tolerateTornTail`，缺省开；见演进节）。`repairTornTail` 物理截掉残行（由 `EventLog.restore` 调用）。
- 版本头 > `DALUO_FORMAT_VERSION` → throw「需升级」。
- 每条事件行写入时附带 `$sha256`（sha256 前 16 位十六进制）；load 遇到该字段就校验，不匹配 → **fail loud**（见演进节）。
- seq **读侧校验**（见演进节「读侧四种塌陷」）：**首条必须是 1**，其后每条必须 === 前一条 + 1；跳过 `ignorable` 事件时按「见到过的最大 seq」比（它占着 seq，跳过之后仍有空档）。违反 → throw `corrupt session log … 首条事件 seq 必须是 1 / seq 非单调`。**「缺口」本身不另判**（`ignorable` 事件天然留空档，缺口容忍属 compaction/恢复模块）；fold 侧仍不查 seq（`spec/fold.md` 口径不变）。
- **写侧两条落盘前纪律**（2026-11-14，issue #23 / #24，见同名演进节）：①`appendEvents` 这一批在**写任何字节之前**整批校验——逐条 `SessionEvent.safeParse`、批内 seq 逐条 +1、首条 === 文件已有的 `lastSeenSeq + 1`（空/不存在 ⇒ 1）；任一条不合 ⇒ **整批拒收**（不是写一半再炸，也不是等到下次 `restore` 才炸）。②`appendEvent` / `appendLines` 的 `{ 新建: true }`（`EventLog.create` 的首笔）走 `wx+`（O_CREAT|O_EXCL）独占建，**路径上已有任何东西就拒**：非空 = 已有日志；0 字节 = 分不清「上次写失败留下的空壳」还是「另一个 create 刚建出来还没落版本头」，一律拒（0 字节的并发窗口实测能写出两个版本头）。

### 3. 目录与命名

- 本层**不管理** session 目录/文件名——调用方传绝对 `file` 路径。session 命名/列表/删除属拼接层或后续模块。
- 本层对不存在的父目录**不主动 mkdir**（纯读写，目录责任在调用方）。但 append 新文件需能打开——若父目录不存在由调用方保证，否则 fs 抛 ENOENT 上抛。

### 4. 模块化节奏（用户原则）

本模块只做「事件 ↔ JSONL 文件」。torn tail **物理截断修复已实现**（`repairTornTail`，G3 演进）；schema 版本迁移、compaction、session 目录管理、write-behind 批写**一律后续模块**，v1 不铺。

## Testing Decisions

- **测什么**：文件读写的落盘行为（append 后 load 回原事件、版本头、fail loud），用临时目录真实 fs（`fs.mkdtemp`），不 mock fs。
- **好测试的样子**：①append 到新文件 → load 得到该事件；②连续 append 多条 → load 有序全回；③文件不存在 → load 空数组；④load 的文件首行有版本头；⑤文件尾是损坏行（写一半 JSON）→ load throw；⑥文件中间损坏行 → throw；⑦版本头 > 1 → throw「需升级」；⑧round-trip：append 事件 → load → fold 结果与内存 fold 一致（契约单测 + 存储层的拼接验证）。
- **在哪测**：`packages/core/test/session/storage/jsonl.test.ts`。
- **seam 确认**：只测 `appendEvent` / `loadEvents` 公共接口；真实临时文件（mkdtemp + 清理），不 mock。

## Out of Scope

- session 目录管理/命名/列表/删除。
- torn tail 物理截断修复、schema 版本迁移、compaction、write-behind 批写。
- seq 缺口容忍/校验。
- fold 与存储的拼接层（service/EventLog 组装）。

## Further Notes

- 实现可用 `node:fs/promises`。测试用 `fs.mkdtemp(os.tmpdir())` + `afterEach` 清理，保证不污染仓。
- 存储行 = 事件本体（决策 Q4），与 sirius 的 envelope 分离设计不同——daluo seq/ts 已在契约内。
- fail loud 哲学与 fold/schema 一致：损坏真相让使用者知道，不静默吞。

## 演进：文件身份校验（2026-09-11）

> 这一节已迁出（2026-11）：正文见 `jsonl-store-history.md`（同名小节）。

## 演进：IO 纪律收口到 log-io.ts（2026-09-15）

> 这一节已迁出（2026-11）：正文见 `jsonl-store-history.md`（同名小节）。

## 演进：行级校验和（2026-09-21，G3-07）

> 这一节已迁出（2026-11）：正文见 `jsonl-store-history.md`（同名小节）。

## 演进：读侧四种塌陷 + 按预算棘轮拆两个模块（2026-11-13）

> 这一节已迁出（2026-11）：正文见 `jsonl-store-history.md`（同名小节）。

## 演进：写侧两处缺口——`create` 撞已有日志 / 批量入口不校验（2026-11-14，issue #23 / #24）

> 这一节已迁出（2026-11）：正文见 `jsonl-store-history.md`（同名小节）。
