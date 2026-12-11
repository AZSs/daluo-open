# event-log.md 的演进记录（2026-11 从 `spec/event-log.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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

## 演进：写入口的串行化与「同 seq 只能成一个」（2026-11-14，GitHub issue #14）

### 问题（issue 的探针能复现，但成因与 issue 写的不同）

issue 的探针（原样重放）：

```js
const log = await EventLog.createInMemory('probe-concurrent')   // 注意：标签不带 memory: 前缀
const e = (seq) => ({ sessionId: 's1', seq, ts: '…', type: 'session/created' })
await Promise.all([log.append(e(1)), log.append(e(1))])
console.log('seqs =', log.snapshot().map((x) => x.seq))        // [1, 1]
```

**但这条探针走的不是内存分支。** `createInMemory('probe-concurrent')` 的标签不是内存标签
（`isMemoryLogRef` 要求 `memory:` 前缀 + id）⇒ `append` 里 `if (!isMemoryLogRef(this.file))` 为真
⇒ 它去 `appendEvent('probe-concurrent', …)` —— 在当前工作目录里**真的写了一个文件**，
而且这条实例的 `identity` 是 `undefined`（没有磁盘身份可比）⇒ 没有任何兜底。

改前实测三种形状（同一段代码，只差标签 / 是否经 `restore`）：

| 形状 | 结果 |
|---|---|
| `memory:probe-a`（真内存档） | `[fulfilled, rejected]`，seqs `[1]` —— **不会**产生重复 seq |
| `probe-b`（裸标签 ⇒ 文件分支，`identity === undefined`） | `[fulfilled, fulfilled]`，seqs `[1, 1]`，当前目录真的多了个 `probe-b`（4 行） |
| 正常文件会话（`create` + `restore`，`identity` 已设） | `[fulfilled, fulfilled]`，seqs `[1, 2, 2]`；**磁盘回放直接抛** `corrupt session log at s1.jsonl:4: seq 非单调` —— 日志被写坏、会话打不开 |

为什么真内存档不会重复：内存分支的 `append` body 里**没有 `await`**（落盘那一步是 no-op），
两次调用是同步跑完的，第二次看到的 `lastSeq` 已经是 1。重复 seq 的**真成因**是
「检查与落盘之间有一个 `await`」这一条；文件分支具备它，内存分支不具备。

**「文件会话有磁盘身份校验兜底」这个说法是范畴错误**（本片初稿写过，实测推翻）。身份校验比的是
「**这个实例**上次写完时的 `dev/ino/size`」与「现在的 `dev/ino/size`」——它防的是**外部**（别的写者、
删除、替换、截断），对**同实例自己**的续写恒等：

- 并发时：两个写者都在任一写入落盘**之前** stat ⇒ 两边都比中；
- 串行时（变异 M4 把 seq 不变量拆掉、只留闸与身份校验）：第二条的 `expected` 已被第一条更新成
  最新身份 ⇒ 照样比中。

两路都放行 ⇒ 重复 seq 直接落盘。所以这条缺陷的后果比 issue 描述的更重：**不是「内存会话里 seq 难看」，
而是文件会话的日志会被写成 `restore` 拒读的状态**（`corrupt session log … seq 非单调`，需人工改行或弃档）。
是否真有这种并发由调用方决定——仓内 55 处 `append` 调用没有一处并发（都是 `await` 串行），但 `EventLog`
是 `@daluo/core` 的公开面，嵌入方 `Promise.all([log.append(a), log.append(b)])` 是最自然的写法
（issue 的探针就是这么写的）。

⇒ 这条 issue 的症状是真的、修法也是对的，但「内存会话完全裸奔」这个归因要纠正：
裸的是**被裸标签误导到文件分支**的那条路。

### 修法两半

1. **`append` 整体串行**（所有路径）：「读 `lastSeq` → 校验 → 落盘 → 推进」排进本日志的写入队。
   同 seq 的并发只能一成一败；不同 seq 的两条按提交顺序依次落盘（改前第二条会被误判成
   「seq 不单调」，因为它的比对基准停在前一条落盘之前）。
   落点在 `event-log.ts` 的模块级 `写闸`（`WeakMap<EventLog, {尾}>`）+ `排队`：
   **为什么不是实例字段/私有方法** —— `extension-surface.test.ts` 的结构闸钉着
   `EventLog.prototype` 的成员恰好是 `{append, nextSeq, snapshot, state}`（TS 的 `private` 仍上原型）。
   队尾只记「跑完了」不记成败：被拒收的那条不该让后面所有写入跟着挂（否则一次 `seq 不单调`
   就把整份日志变成只读）。
2. **`createInMemory` 的标签必须是内存标签**（否则抛）。这是探针打中文件分支的**根因**：
   函数名写着 InMemory，传裸标签就悄悄写盘——「前缀写错 ⇒ 悄悄落盘、内存档其实没被测到」
   本仓已经踩过一次（`test/session/storage/event-size.test.ts` 里那条判据的注释），
   所以在 API 上 fail loud，不靠调用方记得。

### `nextSeq()` 的边界（如实记）

它是 `lastSeq + 1` 的**同步快照**，返回 `number`、等不了锁 ⇒ **取号不是预留**：两个并发调用方
会拿到同一个号。本片**没有**让它预留（那会让「取了号但没 append」留下永久空洞，
后续 append 全部撞「seq 不单调」）；撞号改成**落盘时 loud 失败**，并发写的正确用法是
一次一条：`for (const e of 列表) await log.append({ ...e, seq: log.nextSeq() })`。
这条已写进 `nextSeq()` 的 jsdoc。

### 判据（5 条，`test/session/event-log.test.ts`）

1. 「内存会话：两条同 seq 并发 ⇒ 一成一败，日志里只有一条」；
2. ★「文件会话：两条同 seq 并发 ⇒ 一成一败，磁盘日志仍可 restore」——并断言**拒因是「seq 不单调」**
   （改前这条会红在状态断言上：两条都 `fulfilled`，随后 `restore` 抛 `corrupt session log … seq 非单调`。
   拒因断言是**随附断言**，不独立翻红：拆掉 seq 不变量时先红的仍是状态断言，所以它钉的是
   「将来别把兜底换成身份校验」，不是本刀修好什么的证据）；
3. ★「文件会话：两条**不同** seq 并发 ⇒ 都成功、磁盘顺序 = 提交顺序」（改前第二条被误判不单调）；
4. 「前一条被拒收不毒化队列」；
5. ★「`createInMemory` 收裸标签 ⇒ 抛，且一个字节都不落盘」（阳性前提：同一路径加前缀即可用）。

### 变异验证（3 个）

| 变异 | 结果 |
|---|---|
| `排队` 变直通（等于没有串行化） | 红 2：判据 2、3 |
| 队尾记成败（`闸.尾 = 本次`） | 红 2：判据 4 + 既有的一条 #17/#18 判据（它同样依赖「被拒收后还能继续写」） |
| 去掉 `createInMemory` 的标签守卫 | 红 1：判据 5 |
| **M4**：拆掉 `append` 里的 seq 不变量（`if (false)`），闸保留 | 红 6（原有 3 条 + 判据 1、2、4）——且判据 2 的读数是**两条都 `fulfilled`**：串行化后第二条用的 `expected` 已被第一条更新成本实例的最新身份，比中 ⇒ 放行。这是「身份校验不防同实例写」的第二个实证 |

**判据 1 在变异下不变红，如实说明**：真内存档的 `append` body 没有 `await`，改前也是「一成一败」
（见上表）。它是**契约判据**而不是变异判据——钉住「将来谁往 body 里加一个 `await`，
这条立刻变回 `[1, 1]`」，所以留下。

### 顺带修的一处 spec 漂移

§2 原文写着「`lastSeq` 不另存字段，由 `events` 末事件 seq 推导」——这与同一段上方的
`event.seq === this.lastSeq + 1` 自相矛盾，且早已不是事实（`lastSeq` 是实例字段，由
`lastSeenSeq` 初始化；按长度推会在跳过 `ignorable` 事件后造出重复 seq，P0-6 就是修这个）。
本刀把这一行改成事实。

### 边界（不修）

- **跨进程**并发不在本片射程：那是写者锁（`writer-lock.ts`）的事。磁盘身份校验**不能**当兜底
  （见上表第三例：并发窗口里它一律放行），所以「两个进程同时 append 同一文件」的后果仍是
  未修的一格，需要时按 #23/#25 那套写者锁语义补。
- `appendEvents`（fork / 导入用的批量落盘）不走 `EventLog`，是存储层对**新目标文件**的一次批写，
  不存在同实例排队问题。
- 「一条日志被两个实例打开」（同进程内 `restore` 两次）仍按 #23/#25 的写者锁语义处理，
  排队只保证**单个实例**的写入原子性。
  > **已被 #27 取代（同日）**：闸改成按**规范化文件路径**分键后，两个实例共用一把闸。见下面
  > 「写入门按文件路径分键」一节。

### 另一处已知漂移（本片不修，如实记）

其他 spec 里指向 `event-log.ts` 的**行号**本就已漂（例如 `spec/embedding-sdk.md` /
`spec/session-replay.md` 写 `restore` 在 `:79`，实物在本片之前就已经在 130 行上下）；本片把 `append`
整体缩进一层、并在文件头加了写入闸，行号只会更不准。按**符号名**读（`append` / `restore` /
`nextSeq` / `写闸`），别按行号读——这与 `spec/session-event.md` 里记的同一条教训一致。

## 演进：写入门按文件路径分键 + 服务端读改写原子化（2026-11-14，GitHub issue #27）

> 上一节（#14）把「一条日志被两个实例打开」判给了写者锁；**这一节推翻那个裁定**。
> 契约文本见 `event-log.md` §2 的「闸按规范化文件路径分键」「串行 ≠ 重新取号」「可重入」三条。

### 成因（#14 只修了一半）

#14 的闸是 `WeakMap<EventLog, {尾}>`——**按实例**。服务端每个写端点却是「取会话文件 → 各请求各
`restore` 一份实例 → 读 pending → 算 seq → append」，于是两条并发请求拿到**两个实例、各一把闸**，
双双 200，盘上写下 `[1,2,3,3]`，随后 `EventLog.restore` 直接抛「seq 非单调」——会话在 `daluo ls`
眼里变成 `[corrupt]`。真机形状（issue #27 报告，`daluo serve` + 两条并发 `POST /queue`）：

```
POST /queue ×2 并发 ⇒ 都 200
会话日志 seq      ⇒ [1,2,3,3]
daluo ls          ⇒ [corrupt]
daluo log         ⇒ seq 非递增
```

（附注：`daluo log` 对**截头**日志显示 #5/#6 不算回归——那是 spec 明写的 windowed tail 读策略；
全量读的 `daluo ls` 才是判据。这一条是 issue 报告方自己澄清的，记在这里免得下次又当缺陷查。）

### 修法（三层，每层都能单独被变异打红）

1. **原语层**：`workspace/keyed-serial.ts` 的 `byKey` 直接复用（不再新造闸），键 = `队列键(file)`
   ——文件会话 `resolve`，内存会话按标签；`event-log.ts` 导出 `withLogLock(file, work)`。
   同时给 `byKey` 补**重入**（`AsyncLocalStorage` 记「当前异步上下文已持有的 key」）：闸内再对
   同一个 key 排队会就地执行，否则就是「自己等自己」，症状是**请求永远挂着**而不是报错。
2. **服务端层**：`packages/server/src/session-log.ts` 的 `withSessionLog(file, work, running?)`
   ——「领取实例 + 读改写 + append」整段在闸内；`/queue`、`/command`、`/profile`(policy)、`/goal`、
   `/plan-mode`、`/feedback`、`/sessions/{rename,archive,labels,delete}`、`/sessions/{fork}`（只读源）、
   `/team/{claim,message}` 全部改成这个形状。
3. **判定层**：`packages/server/src/writer-guard.ts` 的 `writerBusyReason` —— 原来「在跑 / 外部写者」
   这段判定在 `session-routes.ts` 里手抄 5 份、`server.ts` 又组装 1 份（`source-budget.json` 里
   「再加第三处用户写入口就抽 helper」的触发条件在这里兑现）。**409 只是提前告知**：闸内还要再判一次，
   否则「判完不忙 → 那一轮刚好起来 → 我照写」仍是 TOCTOU。

### 判据（7 条）

core（`packages/core/test/session/event-log.test.ts`，describe「跨实例并发」）：
1. ★ `create` + `restore` 两个实例并发写同 seq ⇒ **至多一个成**，日志仍可 `restore`（连跑 5 轮：
   窗口本身是时序，单轮偶然撞上不算证据）；
2. ★ 两个 `restore` 实例并发写同 seq ⇒ 同上；
3. ★ 相对路径 / 绝对路径指向同一文件 ⇒ 认出是同一把闸（键要 `resolve` 后再比）；
4. ★ `withLogLock` 两条并发**读改写**（闸内领取实例）⇒ 都成、seq 连续 = 服务端 `withSessionLog`
   的底层形状；
5. 闸内可以再调 `append`（同一 key 重入不死锁）。

core（`packages/core/test/workspace/keyed-serial.test.ts`）：
6. ★ 任务里对同一个 key 再调 ⇒ 就地执行（改前自己等自己，永远挂住）；
7. 重入**只**对同一个 key 生效：内层换个 key 仍要排队（不能变成「谁在里面谁免排」）。

server（`packages/server/test/queue.test.ts`）：
8. ★ 两条并发 `POST /queue` ⇒ 都 200、seq 从 1 连续、日志仍可 `restore`、两条都进了待发队列。
   （日志首行是版本头、没有 seq ⇒ 判据只对事件行判 seq。）

### 变异验证（4 个）

| 变异 | 结果 |
|---|---|
| **M1** 闸键改回「按实例」（`队列键(file)` 前拼实例号），同实例仍串行 | 红 3：判据 1、2、3；判据 4、5 与 #14 的 5 条全绿 ⇒ 证明这次改的**只是跨实例**那一格 |
| **M2** 去掉 `byKey` 的重入短路 | 红：判据 6 **超时 30s**；服务端判据 8 同样**超时 60s**（把 `append` 包进闸的端点全挂死）——症状形状与「请求卡住」的真事一致 |
| **M3** 去掉 `/queue` 端点级写入门（回到各请求各 restore） | 红：判据 8 的两条状态变 `[500, 200]`（拿旧实例写 ⇒ 身份校验 / seq 不单调拒收） |
| **M4** `队列键` 不做 `resolve`（相对/绝对各一把闸） | 红 1：判据 3（两条都成 ⇒ 盘上重复 seq）；其余跨实例判据仍绿 ⇒ 证明这条判据钉的正是规范化 |

### 边界（如实记，与契约段同口径）

- 键只 `resolve`、**不解析符号链接**：不同拼写指向同一实体时退化成两把闸，后果是身份校验
  fail loud（不静默写坏）。要彻底收掉得在 append 路径上引入 `realpath`（同步 fs 调用），本刀不做。
- **跨进程**仍不在射程：写者锁 + 磁盘身份校验兜（fail loud）。
- `/sessions/{rename,archive,delete}` 三个端点共用**同一段 run 体**（历史形态，本刀没动结构），
  所以那段闸内再判也被复制了三份——真正的单一来源是 `writerBusyReason`，复制的是调用点。
- **删除不进 `withSessionLog`**（它要先 `restore`，corrupt 的会话就删不掉了）：删除只进
  `withLogLock`，等正在写的 append 落完即可。

## 演进：#118 写入口统一为 withEventLogWriteLock + appendEventLocked

所有「取号 → append」直写点统一走 `appendEventLocked`；它固定 fileLock→logLock 锁序、锁内取号。公开的
`withLogLock` 仍可用，若调用方已持 log 锁则辅助入口就地执行（`holdsKey`），不会反向抢 file-lock。
memory 标签只走 logLock，绝不落 `memory:*.lock`。Runner 的 run 边界改用 `userSeq-1` 锚定，不再依赖外层长锁。
