# 会话事件日志 EventLog（v1）— append→load→fold 闭环

> 状态：**accepted（已实现，typecheck 0 错 + EventLog 单测 11 用例全绿）**。把已独立的三块（契约 `session-event.md`、重放 `fold.md`、落盘 `jsonl-store.md`）组装成**单会话事件日志闭环**：append 即落盘、内存态增量 fold、崩溃后 restore 全量重放回到同态。
> 三原则①：会话真相 = 事件日志。本 spec 与实现同 commit 同步；实现落 `packages/core/src/session/event-log.ts`。

## Problem Statement

schema/fold/storage 是三个独立模块：契约定义事件、fold 投影内存数组、storage 读写文件。但没有东西把「append 一个事件 → 落盘 → 当前会话态」串成一个对象。核心需要一个**会话级事件日志**：追加即持久、随时可取当前 fold 态、崩溃后能从磁盘恢复。

## Solution

`EventLog` 类封装单会话文件：内存维护 `events[]` + `current: FoldedSession`，append 时先校验再落盘 + 增量 fold。内存 fold 态是**进程内运行态**（CLAUDE.md 原则①豁免：进程死即灭、不需冷恢复），但必须与全量重放等价——有测试保证。

### 领域语言（续）

**EventLog**：单会话的 append-only 事件日志对象，组装「append→落盘→fold」。
_Avoid_: 数据库表、快照仓库。

**lastSeq**：EventLog 已接受的最后一个 seq（0 = 空会话，未 append）。
_Avoid_: 用 events.length 代替（seq 从 1 起，length 从 0 起，restore 后有 gap 时更不可靠）。

## User Stories

1. 作为核心，我想 `EventLog.create(file)` 得到一个空会话日志，以便从零追加首个事件（通常 session/created，seq 1）。
2. 作为核心，我想 `log.append(event)` 校验 seq 单调（=== lastSeq+1）后落盘并增量 fold，以便当前态始终反映已持久化的事件。
3. 作为核心，我想 `log.state` 返回当前 FoldedSession，以便渲染/决策读当前态不碰磁盘。
4. 作为核心，我想 `log.restore(file)` 读磁盘全量重放回到崩溃前同态，以便续跑。
5. 作为核心，我想 append seq 不单调时 throw，以便调用方构造错 seq 立刻红（不静默覆盖）。
6. 作为核心，我想内存态与全量重放等价有测试保证，以便增量缓存不偏离真相。

## Implementation Decisions

### 1. 构造：create / restore 双入口

```ts
class EventLog {
  readonly file: string
  private constructor(file: string, events: SessionEvent[], current: FoldedSession)

  /** 空会话（events=[], current=emptySession()）；首个 append 须 seq 1。 */
  static async create(file: string): Promise<EventLog>

  /** 从磁盘恢复：loadEvents(file) → fold 全量 → 同态；空文件/不存在 → 空会话。 */
  static async restore(file: string): Promise<EventLog>
}
```

- 构造私有——强制走 create（新会话）或 restore（恢复），两个意图分开（spec Q3）。
- restore 不显式给 sessionId：从事件流自身得到（事件都带 sessionId），空会话则等首个事件定。

### 2. append：调用方传完整事件，EventLog 校验单调（spec Q1）

```ts
async append(event: SessionEvent): Promise<void>
```

校验（任一失败 throw）：
- `event.seq === this.lastSeq + 1`（seq 单调，lastSeq 初 0 → 首个必须 seq 1）。
- 若已有事件（`events[0]` 存在），`event.sessionId === events[0].sessionId`（同会话内一致，防串 session）。

校验（任一失败 throw，**未落盘**）：
- **runtime schema 校验**（首项）：`SessionEvent.safeParse(event)`——脏事件（类型断言绕过编译期、type 不在 union / 字段非法）先被 zod 拒，未落盘（自审补：原仅靠 fold 编译期 never，脏 type 会落盘后 throw 分叉磁盘/内存）。
- `event.seq === this.lastSeq + 1`（seq 单调，lastSeq 初 0 → 首个必须 seq 1）。`lastSeq` 不另存字段，由 `events` 末事件 seq 推导（`events[events.length-1]?.seq ?? 0`），避免双写失同步。
- 若已有事件（`events[0]` 存在），`event.sessionId === events[0].sessionId`（同会话内一致，防串 session）。
- **孤儿 tool/result 前置拒收**：`event.type === 'tool/result'` 时，若 `current.toolCalls.has(event.toolCallId)` 为 false → throw（fold.ts 对找不到对应 tool-call 会 fail loud，这里前移到 append——O(1) 校验，保证 fold 永不拒已落盘事件）。

通过后（此时 fold 必成功）：
1. `await appendEvent(this.file, event)`（落盘，fsync）——**先落盘后投影**（禁 result-sourced）。
2. `this.events.push(event)`。
3. `foldEvent(this.current, event)`（增量 fold）。

### 3. 读当前态 / 全量事件

- `get state(): FoldedSession`——返回 `current`（进程内运行态，可丢弃）。
- `snapshot(): readonly SessionEvent[]`——返回 `events` 只读视图（供等价测试/归档/回放）。

### 4. 进程内运行态豁免（CLAUDE.md 原则①）

`current` 是内存增量 fold 结果，**不是**日志外的真相快照——它可由 `events[]`（= 磁盘日志全量）重放重建。豁免成立条件：`current === foldSession(events)`，用测试证明（见 Testing）。`events[]` 与磁盘文件保持一致（append 先落盘再 push）。

**等价为何恒成立**：append 前置三道校验——runtime schema 校验（脏 type/字段非法先拒）、孤儿 tool/result O(1) 拒收、seq/sessionId 校验——因此**任何成功 append 的事件都是合法且 fold 消费得了的**，`current` 增量态与 `foldSession(events)` 永不分叉。脏 type 与孤儿反例均有测试锁死（拒收后文件/snapshot/state 均不变）。

### 5. 模块化边界

只做单会话闭环。多 session 目录管理、seq 由核心外分配器接管、compaction/截断恢复——后续模块。EventLog 是「append 方已构造好带 seq 事件」的校验 + 组装（Q1：调用方传完整事件）。

## Testing Decisions

- **测什么**：EventLog 的组装行为（校验、落盘、增量态、恢复等价），真实临时文件不 mock fs。
- **好测试的样子**：①create 后 state 是 emptySession、snapshot 空；②append seq 1（session/created）→ state.sessionId 定、落盘文件有版本头+事件；③连续 append 1,2,3 → state 反映全部、snapshot 3 条；④append seq 跳（1→3）throw、重复 seq throw、seq 0 throw；⑤不同 sessionId 事件 append 到同 log throw；⑥restore(file) 从已 append 的文件回到同 state（与内存态 toEqual）；⑦restore 空/不存在文件 → 空会话；⑧**等价测试**：append 一串后 `log.state` 与 `foldSession(log.snapshot())` 深比较相等（进程内态 === 全量重放）；⑨**孤儿 tool/result 拒收**：append 无前置 tool-call 的 tool/result → throw，且文件/snapshot/state 均不变（等价不分叉的锁死反例）。
- **在哪测**：`packages/core/test/session/event-log.test.ts`。
- **seam 确认**：只测 EventLog 公共接口（create/append/state/snapshot/restore），不测内部字段。

## Out of Scope

- 多 session 目录管理/命名/列表/删除。
- seq 分配器（本层调用方传 seq，EventLog 只校验单调）。
- compaction、torn tail 截断修复、write-behind 批写。
- fold 与 storage 之上的服务层（session service/生命周期钩子）。

## Further Notes

- append 严格「先落盘后投影」——事件先追加、投影后推导（三原则，禁 result-sourced）。
- 进程内 `current` 可丢弃（崩溃即丢，restore 重建），但等价测试保证它与日志全量重放一致。

## 演进：append 观察缝 `onAppend`（2026-09-29，G9-02 / `C-competitors.md:70`、`:952`）

**缺口**：外部（CLI 的结构化输出、SDK、集成方）要**逐条**知道「这次进程往日志里写了什么」。
此前唯一的出口是文件级信号，或者自己轮询 / 解析 JSONL——后者等于把存储格式抄成第二份真相（原则①的反面）。

**做法**：`create(file, opts)` / `restore(file, opts)` 收一个 `onAppend?: (event: SessionEvent) => void`（构造器尾参），
在 `append()` **落盘 + 投影都成之后**调用，**载荷是事件对象**。三条口径：

| 口径 | 理由 |
|---|---|
| 只在**成功落盘**后触发 | 被拒收的脏事件（schema / seq / sessionId / 孤儿 tool-result）若也外发，下游就与日志分叉了 |
| `restore` 的**重放不触发** | 消费者要的是「本次进程**新写入**了什么」；重放是历史，不是本次产生 |
| 触发顺序 = 落盘顺序 | 下游按序拼接即可等价于日志（G9-02 的「流 ≡ 日志」正建在这条上） |

**为什么挂在 `append()` 上**：它是**唯一落盘咽喉**——scheduler step、compaction、inbox、lifecycle 的直写全都过这里，
没有第二条写日志的路能绕开它。挂在别处就会漏。

**有意不做**：①不做异步 / 可等待的钩子（返回 `void`，不进 append 的 await 链）——让观察者拖慢写入，
等于把「日志是真相」换成「观察者是真相」；②不做 remove / once 之类的事件发射器语义，只要一个缝。

**与 Out of Scope 的关系（如实记）**：§5 的「fold 与 storage 之上的服务层（session service / 生命周期钩子）」**仍然不做**——
`onAppend` 不是那一层：它**不加层**（就是 EventLog 自己的一个字段）、**不带生命周期语义**（不分会话起止、不做拦截或改写），
只是「这条事件已落盘」的通知。

**判据**：`packages/core/test/session/event-log.test.ts` 新增 4 条——★逐条触发且 `seq` 顺序一致 /
★`restore` 重放不触发、且 restore 之后的新 append 仍触发 / ★被拒收的那条（跳号 seq）不触发 / 不给 `onAppend` 时照旧（阴性对照）。

**变异（退出码 1）**：**M9** 把 `onAppend` 挪到**校验之前**外发 ⇒ 真红（被拒收的事件也进流）。
