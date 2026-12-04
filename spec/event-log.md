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
- `event.seq === this.lastSeq + 1`（seq 单调，lastSeq 初 0 → 首个必须 seq 1）。`lastSeq` 是**实例字段**（由恢复时的 `lastSeenSeq` 初始化、每次 append 后推进），**不能**按 `events` 末事件或长度推——被跳过的 `ignorable` 事件**占着 seq**（它在盘上，只是本版本不认），按长度推会造出重复 seq。
- 若已有事件（`events[0]` 存在），`event.sessionId === events[0].sessionId`（同会话内一致，防串 session）。
- **tool/result 的配对前置拒收**：`event.type === 'tool/result'` 时，`current.toolCalls.get(toolCallId)` 取不到 ⇒ throw「孤儿 result」（fold.ts 对找不到对应 tool-call 会 fail loud，这里前移到 append——O(1) 校验，保证 fold 永不拒已落盘事件）；取到但**已有 `output`** ⇒ throw（2026-11-14，issue #18：同一次调用只能有一条结果，报错里带上已有结果的 seq；覆盖不是本仓的语义，见 `session-event-history.md` 的同日演进节）。
- **整体串行**（2026-11-14，issue #14）：上面每一步（含中间的 `await`）都排在本日志的**写入队**里跑，「读 `lastSeq` → 校验 → 落盘 → 推进」对同一份日志是原子的。同 seq 的并发 append 只能**一成一败**（后者抛「seq 不单调」）；不同 seq 的两条按提交顺序依次落盘。`nextSeq()` 是**同步快照**、等不了锁：并发取号仍会拿到同一个号，但撞号不再静默写进日志（细节与边界见 `event-log-history.md` 的同日演进节）。
  - 这条**不能**靠磁盘身份校验兜：`FileIdentity` 防的是**外部**改动（别的写者、删除、替换、截断），对同实例自己的续写恒等（并发时两边都在写入前 stat；串行时 `expected` 已被上一条更新）。没有写入队时，文件会话并发同 seq 会把日志写成 `restore` 拒读的 `seq 非单调`（2026-11-14 实测，见 history 的三形状表）。
  - **闸按「规范化文件路径」分键，不按实例**（2026-11-14，issue #27）：文件会话取 `resolve(file)`（`./a.jsonl` 与 `/abs/a.jsonl` 是同一把闸），内存会话按标签原样。于是 `create` 出来的实例与另一份 `restore` 出来的实例指着**同一份文件**时共用一把闸——每个请求各 `restore` 一份实例的服务端形态因此也串行。
  - **串行 ≠ 重新取号**：闸只保证不并发，实例的 `lastSeq` 仍是它自己那份快照。跨实例写同一个 seq 时，后者被**磁盘身份校验**拒（fail loud，不写坏日志）。要「读状态 → 算事件 → append」整段原子，用 `withLogLock(file, work)`（`@daluo/core` 导出）：在闸内重新 `restore` 再写——服务端的 `withSessionLog`（`packages/server/src/session-log.ts`）就是这个形状。
  - **可重入**：闸内再调 `append`（同一个 key）就地执行，不会自己等自己（`AsyncLocalStorage` 记「当前异步上下文已持有哪些 key」）。没有这一步，把 `append` 包进 `withLogLock` 的端点会**永久挂住**而不是报错。
  - **边界（如实记）**：键只做 `resolve`，**不解析符号链接**（append 路径上不引入同步 fs 调用）——不同拼写指向同一实体时退化成两把闸，后果是磁盘身份校验 fail loud，不会静默写坏。跨进程并发不在射程（写者锁 + 身份校验）。

通过后（此时 fold 必成功）：
1. `await appendEvent(this.file, event)`（落盘，fsync）——**先落盘后投影**（禁 result-sourced）。
2. `this.events.push(event)`。
3. `foldEvent(this.current, event)`（增量 fold）。

### 3. 读当前态 / 全量事件

- `get state(): FoldedSession`——返回 `current`（进程内运行态，可丢弃）。
- `snapshot(): readonly SessionEvent[]`——返回 `events` 只读视图（供等价测试/归档/回放）。

### 4. 进程内运行态豁免（CLAUDE.md 原则①）

`current` 是内存增量 fold 结果，**不是**日志外的真相快照——它可由 `events[]`（= 磁盘日志全量）重放重建。豁免成立条件：`current === foldSession(events)`，用测试证明（见 Testing）。`events[]` 与磁盘文件保持一致（append 先落盘再 push）。

**等价为何恒成立**：append 前置三道校验——runtime schema 校验（脏 type/字段非法先拒；含 tool-call 的配对身份：非空 id/name + 同消息唯一）、tool/result 的状态拒收（孤儿 / 已有结果）、seq/sessionId 校验——因此**任何成功 append 的事件都是合法且 fold 消费得了的**，`current` 增量态与 `foldSession(events)` 永不分叉。脏 type、孤儿、重复结果三类反例均有测试锁死（拒收后文件/snapshot/state 均不变）。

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

> 这一节已迁出（2026-11）：正文见 `event-log-history.md`（同名小节）。

## 演进：写入口的串行化与「同 seq 只能成一个」（2026-11-14，GitHub issue #14）

> 契约文本见上面 §2 的「整体串行」一条；问题复现的**真实成因**、`createInMemory` 的标签守卫、
> 5 条判据与 3 个变异见 `event-log-history.md`（同名小节）。

## 演进：写入门按文件路径分键 + 服务端读改写原子化（2026-11-14，GitHub issue #27）

> 契约文本见上面 §2 的「闸按规范化文件路径分键」「串行 ≠ 重新取号」「可重入」三条；
> #14 按实例分键的裁定**已被本条取代**，成因、实测形状、判据与 4 个变异见
> `event-log-history.md`（同名小节）。

## 演进：`restore` 进写闸 + 锁内取身份（2026-12-04，外部审计 `session-truth.md` 第 2、3 条）

`append` 走按路径分键的写闸，`restore` 的「读事件 → 截残行 → 取身份」却在闸外：并发写者刚 `fsync`
的事件可能被截断按旧行号切掉（静默丢事件）；读事件与取身份之间的写入还让新实例拿着旧身份接手新内容。

**决定**：磁盘段整段进 `byKey(队列键(file))`（与 `append` 同闸同键），身份在**截断之后**取；
`byKey` 可重入，服务端「闸内 `restore`」的形状不变。判据：`event-log.test.ts` 两条（持闸期间排队、
残行修复后仍可续写），撤回源码 ⇒ `1 failed | 40 passed`。

**残余**：写者若在残行修复之前 `append` 成功，修复仍会连它一起截——要首尾指纹比对才堵住，见 `U-39`。

## 演进：`tool/intent` 与 `tool/result` 的配对校验对齐（issue #67，2026-11-19）

**问题**：`append` 对 `tool/result` 有「找不到对应 tool-call 就拒收」的前置校验，对 `tool/intent` 没有；
而 `fold` 遇孤儿 `tool/intent` **直接 throw**。由于 append 是「先落盘、后投影」，一次孤儿 intent 的后果是
事件已写进 JSONL、内存 fold 抛错、下一次 `restore` 重放到同一处再抛 ⇒ **整份会话日志永久打不开**。
这与本文「fold 永不拒已落盘事件（`current === foldSession(events)` 恒成立）」自述直接矛盾。

**做法**：
- 写侧：`append` 在**落盘前**校验 `tool/intent` 的 `toolCallId` 能在已投影的 tool-call 里找到（与
  `tool/result` 同一条配对校验）——孤儿 intent 直接拒收，文件一个字节不动。
- 读侧兜底（手工/第三方写进来的坏日志）：`fold` 的孤儿 intent 改为**具名损坏 + 跳过**——
  记进 `FoldedSession.toolFailures`（与 `team.failures` / `asks.failures` 同一口径），
  state 保持最后一个合法状态，**不 throw**。

**边界（如实记）**：孤儿 `tool/result` 的 fold 分支仍 throw（写侧自 issue #18 起就拒收，绕过写侧的坏日志
属「日志已损坏」；本笔只把 `tool/intent` 这条被实测到的路径改成可打开）。`toolFailures` 是**只读诊断面**，
不参与模型可见内容与预算。

**测试**：`event-log.test.ts`（孤儿 intent append 落盘前拒收且文件未变；手工塞一条孤儿 intent 的日志
`restore` 能完整打开、`toolFailures` 点名该 id）。
