# 会话生命周期（rename / fork / archive）

> 状态：**accepted（实现与本文同批，2026-09-15）**。里程碑 M1-3（`TODO.md`「对齐 dsh Web 端」）——
> dsh 侧证据：`packages/api/session-controller/src/index.ts:325`（`@Remote('rename')`）、`:335`（`fork`）。
> M1-2（workspace）的 Out of Scope 第 2 条把本块明确推迟到这里。

## Problem Statement

会话只有「跑出来」和「列出来」（`daluo ls` / `GET /sessions`），没有生命周期操作：
不能改名（列表里只有文件名与末条消息摘要）、不能归档（旧会话永远混在列表里）、
不能从某条消息分叉（想试另一条路线只能整段重跑）。

## Solution

### 决策 1：真相位置——会话**自身日志**的事件，不另建注册表

- workspace 需要第三种日志（`workspaces.jsonl`）是因为它**跨项目共享**；会话元数据属于会话本身，
  塞进全局注册表等于多一份「可被外部编辑的第二真相」。
- 契约演进（`spec/session-event.md` 演进法则）：**两个新事件** + `session/created` 加一个 optional 字段。

| 事件 / 字段 | 内容 | 投影 |
|---|---|---|
| `session/renamed` | `title`（非空） | `state.title`（最新值） |
| `session/archived` | `archived: boolean` | `state.archived`（最新值；缺省 `false`） |
| `session/created.forkedFrom` | `{ sessionId, file, seq }`（optional） | `state.forkedFrom`（**出生记录随出生事件一起来**，见决策 2） |

- 三者都是**元数据**：不进 `messages`（fold 只改状态字段，与 planMode/goal 同类处理）；
  **compaction 不触碰**（压缩折叠的是 messages 窗口，不碰这些状态位——同 goal/todos 的既有约定）。
- `session/archived` 用单类型带布尔（而非 archived/unarchived 两个类型）：unarchive 是同一状态位的
  翻转，对齐 `goal/set` 的 upsert 先例。归档**不移动、不改动文件本身**——「显式取回」=
  再 append 一条 `archived: false`（或直接 `--resume` 续跑，文件从未被锁）。

### 决策 2：fork = **出生记录作首事件** + 复制源 `[2..seq]` + 重写 sessionId

**（2026-09-15 重写。初版把出生记录 `session/forked` 追加在复制前缀**之后**、身份另铸 `s-${Date.now()}`；
两处都不合理，逐条换掉——`unreleased-product-prefer-cleaner-design`：无外部旧数据时按耦合最低选。）**

- 新日志 **seq 1 = 我们自己的 `session/created`**，带 `forkedFrom { sessionId, file, seq }`（源身份 / 源文件名 / 切割点）。
  **出生记录随出生事件一起来**，理由三条：
  1. **首事件即自描述**：读日志不用读到末尾才知道「我是从哪分出来的」。
  2. **复制中途失败也仍是诚实的**：半截日志照样说得出自己是 fork（旧设计中断后来源静默消失，
     那份日志看起来**就是一个原会话**——这是它最实质的毛病，不是口味）。
  3. 不必把源的 `session/created` 改个 `sessionId` 抄过来——**那是源会话的身份声明**，不是新会话的。
- **复制源 `[2..seq]`**（跳过源自己的 `session/created`），逐事件只重写 `sessionId`。
  因跳过 1 条而重编号**恰好与源逐条对齐**（源 2..seq → 新 2..seq），于是「除 sessionId 外逐字段一致」
  可以逐条对拍（判据 ①）。新日志总条数 = `seq`（旧设计是 `seq + 1`）。
- **身份 = 新文件名**（`s-<ts>.jsonl` → `s-<ts>`）：与主路径**同一约定**（`run.ts` 也是
  `sessionId: \`s-${Date.now()}\`` 配 `s-<ts>.jsonl`），于是「名字唯一 ⇒ 身份唯一」是同一件事。
  旧设计在这里另铸一份 id、CLI 又另走撞名避让 ⇒ **同一毫秒两次 fork 会得到同一身份**（名字避开了、id 没避开）。
- **为什么必须重写 sessionId（而不是逐字复制）**：`EventLog.append` 校验「sessionId 与首个事件一致」
  （防串 session）——复制段带旧 id、后续带新 id 会被拒；而保持旧 id 则两份**活跃**日志共享同一身份，
  ls / 搜索索引 / 续跑的身份语义全部崩坏。`sessionId` 是身份不是内容。
- **复制取原始记录，不取 parse 后的 typed 事件**（2026-10-15，判据在 `test/session/lifecycle.test.ts` 的
  「未知字段保真」）：`SessionEvent.parse` 会把契约**不认识**的字段剥掉（zod 缺省 strip），而 fork 的语义是
  **复制**——拿 typed 事件重新序列化，等于用旧版 fork 新版写的日志时**静默丢字段**（同款纪律在设置文件那侧
  早就有：`test/settings/settings.test.ts` 的「读到的未知键在写回后仍在」）。
  实现走 `loadRawRecords`（与 `loadEventsDetailed` **同一套校验**：版本头 / 校验和 / seq 单调 / 未知类型 / schema），
  复制时只重写 `sessionId`、剔除旧 `$sha256`（写侧按新内容重算，见 `serializeEvent`）。
  **边界（如实记）**：保的是**字节**——本版契约不认识的字段**不进 fold 态**（本版不解释它，留给读得懂它的
  那一版）；派生面（`snapshot()`）仍以本版 schema 为准。「字节保真」与「本版理解」是两件事，别互相冒充。
- `--at <seq>` 缺省 = 源末条（fork 整个会话）；越界（<1 或 >末条 seq）fail loud。
- **锚点必须落在回合边界上**（2026-09-15 补齐：实现与本文原先都只校验了范围，漏了上游这句限定词）：
  上游那个 verb 的 JSDoc 是 "Fork one cold-readable **completed-turn** prefix into a new Session"
  （`.scratch/dsh-latest/packages/api/session-controller/src/types.ts:301`）。
  落在「工具正在跑」的位置上（assistant 发了 tool-call、它的 `tool/result` 还没到）就是**半回合**——
  fork 出来的会话会带一个没有结果的工具调用，用户视角是「从半句话接着走」。
  - **判定**：`selfContainedBoundaries(events)` = 那些「前缀内每个 tool-call 都有对应 tool/result」的 seq。
  - **只校验显式给的 `--at`**：省略 `--at` 是「fork 整个会话」，那是**忠实复制**，
    源自己若停在半工具调用上，复制它不引入新问题（约束的对象是**切割点**，不是源日志的形状）。
  - **不合法时列出两侧最近的合法锚点**（可行动，不让调用方猜），且**不留下半个目标文件**。
- **落盘原子性与性能**：**单次写入 + 单次 fsync**（走存储层批量 append；不逐条 append——
  那是每事件一次 fsync，3000 事件会话的 fork 会慢到不可用）。中断的后果是「一条出生记录 + 一段较短的前缀」
  ——**知道自己是 fork、且知道自己不完整**（对比 `snapshot().length` 与 `forkedFrom.seq` 即可判），
  符合 append-only 纪律，不做回滚。
- **判据的精确口径**（TODO 原判据「逐事件一致」在本决策下的等价形式）：
  ① `snapshot()[1..seq-1]` 与源同区间**除 `sessionId` 外逐字段一致**（`seq` 因跳过源出生事件而正好对齐）；
  ② 两边 fold 态 `messages` 在该前缀上**等价**（用户视角重放等价）；
  ③ **首事件**带 `forkedFrom { file, seq, sessionId }`（`fold` 态 `forkedFrom` 同步在位）；
  ④ fork 之后向新会话 append 正常（不因 sessionId 被拒）；
  ⑤ 新会话身份 = 新文件 basename（`s-<ts>.jsonl` → `s-<ts>`）；
  ⑥ **未知字段保真**：源里本版 schema **不认识**的字段，经 fork 后仍在目标文件的**字节**里（读原始行可验）；
     而本版 fold 态**不解释**它（`snapshot()` 里没有）——「字节保真 ≠ 本版理解」这条边界要有判据钉住。

### 决策 3：操作入口是 core 助手 + CLI 子命令，HTTP 端点推迟

- core（单一校验来源）：`packages/core/src/session/lifecycle.ts`——
  `renameSession(log, title)`（title 空/缺 → throw，不静默）、`setArchived(log, archived)`、
  `forkSession({ sourceFile, atSeq?, newFile, now? })` → 新 `EventLog`。
- CLI：`daluo session <sub>`（`packages/cli/src/session.ts`，对齐 `daluo workspace` 的形态）：
  `rename <file> <title>` / `fork <file> [--at <seq>]` / `archive <file>` / `unarchive <file>` /
  `revert <file> --to <seq>`（**消息级回退**：文件 + 对话一起回到那条消息——
  契约在 `spec/workspace-rewind.md` 演进「第五片」，那里才是文件时间线的主场；此处只登记入口形态）。
  寻址 = 日志文件 basename（与 `--resume` 同语义，复用 `resolveResumeTarget` 补前缀）。
  用户错（缺参/空 title/seq 越界/文件不存在）→ 一行可读错误 + exit 42。
- HTTP 端点**不在本块**：与 M1-4 的分页/API 面一起做（单做只能得到半截 API——M1-2 同款结论）。

### 决策 4：ls 的归档语义——缺省排除、显式取回

- `listSessions` 返回值加 `title?` / `archived`；**缺省排除 `archived: true`** 的会话，
  `daluo ls --archived` 显式包含（取回视图）。显示上：有 title 优先显示 title。
- 损坏会话（restore throw）拿不到投影——维持现状标注 `[corrupt]`，不因新增字段改变容错行为。

## Testing Decisions

- schema：三个新事件的合法 fixture `parse` 通过；坏样本（空 `title`、`archived` 非布尔）fail loud；
  **演进防线**（历史最小集 fixture）仍全绿。
- fold：`session/renamed` / `session/archived` 各自投影正确、不进 `messages`；
  `session/created.forkedFrom` 投影到 `state.forkedFrom`；compaction 后 `title`/`archived`/`forkedFrom` 仍在。
- schema：`forkedFrom` 缺字段 / `seq` 非正 → fail loud；**不带该字段的 `session/created` 照样合法**（零迁移）。
- fork（决策 2 的五条判据各一用例）：前缀等价（除 sessionId，逐条对齐）、messages 等价、
  **首事件**带出生记录、后续 append 不拒、身份 = 文件名。
- fork 的**锚点边界**（2026-09-15 补，三条）：①`--at` 落在工具调用未收尾处 → 拒 + 错误里给出
  「最近的合法锚点：2 / 4」+ 目标文件没被创建；②同一源锚点落在边界（结果之后）→ 通过且前缀无悬空调用；
  ③省略 `--at` 而源**自己**停在半工具调用上 → 照常复制（不因源形状被拦）。
- CLI E2E（真文件）：rename → restore 重放 title 在；archive 后 `ls` 不见、`ls --archived` 见、
  `unarchive` 后又见；fork 输出新文件名且 `--resume` 可续。
- 空值纪律（对齐 workspace spec 自审 1e）：`session rename <file> ''` → exit 42，不静默。

## Out of Scope

- HTTP 端点（`POST /session.rename` 之类）——与 M1-4 的分页 API 同批。
- 会话在 workspace 间移动（dsh 归 workspace-controller 管）。
- 「从某条消息 fork」的 UI 选择器——`--at` 已是宿主语义，UI 是呈现层。
- 输入队列与 mid-turn steer（M2-11）。

## 演进：标题的**显示层兜底**（2026-09-16）

> 这一节已迁出（2026-11）：正文见 `session-lifecycle-history.md`（同名小节）。

## 演进：会话行操作的**宿主面**（2026-09-16）

> 这一节已迁出（2026-11）：正文见 `session-lifecycle-history.md`（同名小节）。

## 演进：会话日志的**写者锁**（2026-09-16）——把「有人在写」变成可读的

> 这一节已迁出（2026-11）：正文见 `session-lifecycle-history.md`（同名小节）。

## 演进：撕裂 turn 的**语义级闭合**（P0-5，2026-09-21）

> 这一节已迁出（2026-11）：正文见 `session-lifecycle-history.md`（同名小节）。

## 演进：把「没跑完的调用」摆到人类面前（`G3-16`，2026-10-13）

> 这一节已迁出（2026-11）：正文见 `session-lifecycle-history.md`（同名小节）。

## 演进：读侧方向感知——`ignorable` 信封 + seq 分配收敛（P0-6，2026-09-21）

> 这一节已迁出（2026-11）：正文见 `session-lifecycle-history.md`（同名小节）。

## 演进：续跑的一致性自检（`G3-19`，2026-10-13）

> 这一节已迁出（2026-11）：正文见 `session-lifecycle-history.md`（同名小节）。

## 演进：标题的 **kind 语义**与自动标题（2026-10-14，`G3-41`）

> 这一节已迁出（2026-11）：正文见 `session-lifecycle-history.md`（同名小节）。

## 演进：写者锁的**领取原子性**与**认主释放**（2026-11-14，issue #25）

> 这一节已迁出（2026-11）：正文见 `session-lifecycle-history.md`（同名小节）。

## 演进：执行意图让「没开始 / 结果未知」可分（`P0-1`，2026-11-19）

P0-5 闭合撕裂 turn 时只有**一个** code（`tool-outcome-unknown`，措辞覆盖两种可能），原因写在
`session-lifecycle-history.md` 那份演进里：「本仓没有独立的 tool/call 事件，分辨不了」。

`tool/intent` 事件（见 `spec/session-event.md`「演进加入：tool/intent 事件」）把「开始执行」变成事实后，
闭合分两码：**有意图 ⇒ `tool-outcome-unknown`**（可能已部分执行，先查再决定）；
**无意图 ⇒ `tool-not-started`**（没执行过，可安全重试）。旧日志没有意图 ⇒ 按 `tool-not-started`，
不凭空升级。人类面的报告与中断提示按两码分组给建议（`interruptedCallsReport` / `interruptedTurnNotice`）。

## 演进：结果未知未确认前**拒绝推进**（`P0-2`，2026-11-19）

`P0-1` 把「执行过」变成事实（`tool/intent`）之后，只剩一个决定：上一回合有「结果未知」的调用时，
新的一轮可不可以直接继续？**不可以**——「可能已部分执行」的动作重跑一次就是第二次副作用，而
「要不要重试」是**人的判断**，不是 harness 的默认。

**做法**：`AgentRunner` 在 run 开头（`closeInterruptedTurn` 之前）用 `pendingUnknownOutcomes`
检测「悬空 + 有执行意图」的调用；非空且 `RunInput.resolveUnknownOutcome !== true` ⇒
**一个事件都不写**（连本轮 user prompt 都不写），返回 `stopReason: 'unknown-outcome'`，
reply 是 `unknownOutcomeRefusal` 的指引（查实际状态 → 显式确认 → 重跑）。
`--resolve-unknown`（run/chat/tui 都认）才闭合为 `tool-outcome-unknown` 并继续。

**与「未开始」的区别**：没有 `tool/intent` 的悬空调用不拦——它没执行过，自动闭合（`tool-not-started`）
并继续是安全的（`P0-1` 前的老日志因此保持原行为）。

**边界**：拒绝推进只发生在**续跑**上（新会话没有悬空调用）；日志保持原样，查完再回来是同一份真相
（`--resolve-unknown` 不会「重跑」任何已执行动作，它只是把这段历史如实登记并让模型看到中断提示）。
