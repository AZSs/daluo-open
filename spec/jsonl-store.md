# JSONL 事件日志存储层（v1）

> 状态：**accepted（已实现，typecheck 0 错 + 存储层单测 9 用例全绿）**。三原则①「会话真相 = 事件日志」的**落盘侧**：append-only JSONL 是唯一事件日志，事件先追加、投影后推导（禁 result-sourced）。
> 契约 `spec/session-event.md`；重放 `spec/fold.md`。本 spec 与实现同 commit 同步；实现落 `packages/core/src/session/storage/jsonl.ts`。

## Problem Statement

fold 只投影"内存里传入的事件数组"。事件从哪来？必须落盘：内核每次 append 一个新事件，崩溃后能读回全部事件再 fold。JSONL 是契约选定的唯一事件日志格式（tech-stack.md）——一行一个事件，append-only。缺一层：事件 ↔ JSONL 文件的纯读写。

## Solution

纯文件读写层，`(filePath, event)` 粒度的 append / load，不涉 session 目录管理（那是拼接层/后续模块）。文件首行 = 格式版本头（为 schema 演进/compaction 预留通道），其后每行一个 SessionEvent 本体。

### 领域语言（续）

**JSONL 事件日志**：每个事件一行、append-only 的文件。首行格式版本头，其余行是 SessionEvent 本体（非 envelope）。
_Avoid_: 事件外另存 seq/time 信封（daluo seq/ts 已在事件内）。

**torn tail**：崩溃写一半的残行。load 遇之 **fail loud**（真相不可静默损坏）。

## User Stories

1. 作为内核，我想把事件 append 到一个 JSONL 文件（不存在则建并写版本头），以便事件即持久。
2. 作为内核，我想从 JSONL 文件读回全部事件并逐行 zod 校验，以便 fold 重放有合法输入。
3. 作为内核，我想读不存在的文件得到空数组（视为新会话），以便首个 append 前 load 是合法操作。
4. 作为内核，我想文件尾是 torn tail（写一半）时读抛错，以便不静默丢真相。
5. 作为内核，我想文件格式版本高于当前时读抛错「需升级」，以便破坏性迁移不被静默忽略。

## Implementation Decisions

### 1. 文件格式

```
第 1 行：  {"$daluoFormat": 1}
第 2..N 行：每个 SessionEvent 本体（JSON.stringify(event)，末尾 \n）
```

- 版本头不是事件（无 sessionId/seq），load 时跳过；仅作为格式版本声明。
- 版本常量：`DALUO_FORMAT_VERSION = 1`（当前）。
- 行分类：首行 `parseVersionHeader`（试 parse `{"$daluoFormat": number}`）→ 命中则记版本、从第 2 行起当事件；未命中（老文件/无头）→ 从第 1 行起当事件，版本视为 1（宽容回退，配合迁移）。

### 2. API（纯文件读写，无目录状态）

```ts
serializeEvent(event: SessionEvent): string          // JSON.stringify + "\n"
appendEvent(file: string, event: SessionEvent): Promise<void>
loadEvents(file: string): Promise<SessionEvent[]>     // ENOENT → []
```

- append：`fs.open(file, 'a')`；以 **open 后 `size === 0`** 判「首次写入」先写版本头（非预 stat——即使上次回滚 truncate 留了 0 字节空文件，本次 append 也补写版本头，避免空文件永久无头）；写事件行后 `handle.sync()`（fsync 保证持久）；写失败回滚 truncate 到写前大小。
- load：`fs.readFile`；按行 parse——空行跳过；每事件行 `SessionEvent.parse`（zod），**任何一行 parse 失败 → throw**（含 torn tail：JSON 残行 fail loud，无 repairTornTail 选项，v1 不吞损坏）。
- 版本头 > `DALUO_FORMAT_VERSION` → throw「需升级」。
- seq 单调性/缺口**不校验**——append 层保证顺序，fold 不查 seq，存储层也不重复（与 fold spec 一致；缺口容忍属 compaction/恢复模块）。

### 3. 目录与命名

- 本层**不管理** session 目录/文件名——调用方传绝对 `file` 路径。session 命名/列表/删除属拼接层或后续模块。
- 本层对不存在的父目录**不主动 mkdir**（纯读写，目录责任在调用方）。但 append 新文件需能打开——若父目录不存在由调用方保证，否则 fs 抛 ENOENT 上抛。

### 4. 模块化节奏（用户原则）

本模块只做「事件 ↔ JSONL 文件」。torn tail 物理截断修复、schema 版本迁移、compaction、session 目录管理、write-behind 批写**一律后续模块**，v1 不铺。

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
