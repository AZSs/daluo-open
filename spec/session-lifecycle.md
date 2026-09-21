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
  ⑤ 新会话身份 = 新文件 basename（`s-<ts>.jsonl` → `s-<ts>`）。

### 决策 3：操作入口是 core 助手 + CLI 子命令，HTTP 端点推迟

- core（单一校验来源）：`packages/core/src/session/lifecycle.ts`——
  `renameSession(log, title)`（title 空/缺 → throw，不静默）、`setArchived(log, archived)`、
  `forkSession({ sourceFile, atSeq?, newFile, now? })` → 新 `EventLog`。
- CLI：`daluo session <sub>`（`packages/cli/src/session.ts`，对齐 `daluo workspace` 的形态）：
  `rename <file> <title>` / `fork <file> [--at <seq>]` / `archive <file>` / `unarchive <file>`。
  寻址 = 日志文件 basename（与 `--resume` 同语义，复用 `resolveResumeTarget` 补前缀）。
  用户错（缺参/空 title/seq 越界/文件不存在）→ 一行可读错误 + exit 2。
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
- 空值纪律（对齐 workspace spec 自审 1e）：`session rename <file> ''` → exit 2，不静默。

## Out of Scope

- HTTP 端点（`POST /session.rename` 之类）——与 M1-4 的分页 API 同批。
- 会话在 workspace 间移动（dsh 归 workspace-controller 管）。
- 「从某条消息 fork」的 UI 选择器——`--at` 已是宿主语义，UI 是呈现层。
- 输入队列与 mid-turn steer（M2-11）。

## 演进：标题的**显示层兜底**（2026-09-16）

决策 4 定了「显示名 = `session/renamed` 的投影，用户起的名字优先」——但**没有任何兜底**，于是从 Web 建的
会话（没人敲过 `/title`）在侧栏里全是 `s-1789534717731.jsonl`。实测：`.daluo/sessions/` 下 16 个会话，
`session/renamed` 命中 **0** 条。

本片补兜底，口径照 dsh（`packages/session/session-title/src/normalize.ts` 的 `fallbackSessionTitle`）：

- **读时派生，不落日志**：从日志里**首条 `message/user`** 派生一个标题（洗掉终端转义/控制/不可见方向符，
  压空白取首行，字符与 UTF-8 字节双上限，**不切断码点**）。日志里**一个事件都不多**——判据断言
  「列一次会话后日志字节逐字节不变，且不含 `session/renamed`」。删掉这段代码只是列表重回文件名。
- **从原始事件取，不从 `fold.messages` 取**：`state.messages` 会被 compaction 重写成「[摘要] + 最近若干条」，
  压缩过的老会话在那里已经没有首条用户消息了（判据专门钉这条）。
- **洗空了就不造名字**（回溯 `undefined`，列表回落成文件名）——显示空串比显示文件名更不诚实。
- **用户的名字永远优先**：有 `session/renamed` 就不用派生（core 单测钉住优先级）。
- 服务端 `/sessions` 与 CLI `daluo ls` **同一口径**（`sessionTitleOf`），不许两套标题。
- 页面上：侧栏显示名字、文件名退成第二行与 tooltip（`daluo chat --resume` 要用的仍是文件名），
  头部也显示名字、文件名进 tooltip。

**仍然不做**：自动**写入**标题（LLM 起名 / 落日志）。dsh 有那一层（可插拔 provider + provenance），
但那要改契约（新事件 + 机器名与用户名的区分），属于单独一次拍板；本片只做到「列表不再只有文件名」。

## 演进：会话行操作的**宿主面**（2026-09-16）

决策 4 定了改名/归档的语义在 core（`renameSession`/`setArchived`），CLI 也早就有 `daluo session rename|archive|unarchive`，
但**网页端一个入口都没有**（侧栏只有文件名，点只能切换会话）。本片把它补齐，并对齐 dsh 的 Session actions。

- **三个端点**：`POST /sessions/rename`（`{session,title}`）、`POST /sessions/archive`（`{session,archived}`）、
  `POST /sessions/delete`（`{session}`）。都走同一道路径门（`resolveSessionFile`）、同一套认证、同一套错误映射
  （空 title / 越界 → 400、不存在 → 404、**在跑 → 409**）。
- **`/sessions` 加归档口径**：缺省**排除**归档（否则「归档了还在列表里」看起来就是坏的），`?archived=1` 连归档一起给
  并带 `archived: true`——与 `daluo ls --archived` 同一条口径，顺带回吐被隐藏的条数。
- **删除是新的、不可逆的能力**（会话日志是唯一真相，删掉就没了），所以：①**在跑拒删**（409）；
  ②页面上**两步**（先「删除」把按钮换成「确认删除？（不可恢复）」，再点才真发；中途点别处/ Esc 作废）；
  ③端点只负责校验与执行，不假装能撤销。**不做回收站**：真要「后悔」，用归档（文件不动）。
- **页面上**：每行悬停出现「⋯」→ 菜单（重命名 / 归档或取回 / 删除）；改名在**行内**做（不弹原生 prompt：
  它挡整页、样式不可控），回车才提交、Esc 或点到别处作废；归档会话带「归档」徽标；
  侧栏搜索框旁有「归档」开关（`aria-pressed`）切换是否连归档一起显示。

### 判据（补充）

13. **三个端点**（服务端）：改名后标题变了（用户名字优先）、归档后**缺省列表看不到**而 `?archived=1` 看得到且带
    `archived: true`、取回后又出现、删除后文件**真的没了**；路径门 400、不存在 404、空 title 400、无 cookie 401。
14. **在跑拒改**（服务端）：会话在跑时 rename/archive/delete 一律 **409**。**变异**：去掉那道闸 ⇒ 判据红。
15. **页面接线**（判据 17）：行容器与「⋯」存在、菜单三项在、删除是**两步**（`data-armed`）、改名是行内输入、
    归档开关带 `aria-pressed`、脚本真调那三个端点。

## 演进：会话日志的**写者锁**（2026-09-16）——把「有人在写」变成可读的

`EventLog` 是单写者：append 前校验文件身份（dev/ino/size），外部改动即拒。那道校验保护「别把日志写坏」，
但它**不能在写入前告诉你有人在写**。实测复现（`packages/core/test/session/cross-process-writer.test.ts` 的
前置探针）：另一个进程往**正在跑**的会话里 append 之后，

1. 运行中那轮的**下一笔 append 直接抛**（`已被外部改动`）→ run 断掉；
2. 运行中的实例读的是内存 fold 态，**看不见**外部那条 → 「排队了但没人理」。

也就是说 CLI 的 `daluo queue add` 打在一个正在跑的会话上，**既没效果又把它弄坏**。修法是**检测 + 拒绝**：

- **锁文件** `<日志>.writer`（`session/writer-lock.ts`）：`AgentRunner.run` **外层**持锁（递归续跑的
  queued 回合复用同一把锁，不重复宣告），`finally` 释放。为什么在 run 外层：它是「这一轮我在写」的宣告，
  而不是某一笔写入的互斥。
- **写之前先看锁**：CLI 的 `queue add/edit/steer/rm` 与 `session rename/archive/unarchive` 在 append 前查
  `liveWriterPid`——有活着的写者就**如实拒绝**（可读文案含对方 pid、exit 2）；服务端的会话行操作也把锁并进
  「在跑吗」那道 409 里（这样另一个 `serve`/CLI 正写着同一条会话时，这边也不会写坏）。
- **陈旧锁当没有**：`kill(pid, 0)` 判活，死进程留下的锁**顺手清掉**——一次崩溃不该把会话永久锁死。
- **为什么是拒绝而不是等**：会话是**长事务**（一轮可能几分钟起），「再加一行」不该等它——等它结束是用户的选择，
  不是我们替他做的决定。文案里把这条出路说清楚（「等它这一轮结束再写，或去那个界面里操作」）。

**边界（如实记）**：锁是**建议性**的（拦不住绕过的人）、**按 pid 判活**（同机、非跨容器；pid 复用理论上
会误判成活着，那也只是多拒绝一次，不会写坏日志）、**拿不到锁文件时 fail-soft**（真写冲突仍由
`EventLog` 的身份校验兜底）。

判据：①另一个进程持锁 → CLI `add` 拒绝（exit 2）、错误里带对方 pid、**日志一个字节没动**，写者走后能加
（阳性对照：不是永远拒绝）；②陈旧锁（死 pid）当没有并清掉；③服务端在外部写者持锁时回 409。

## 演进：撕裂 turn 的**语义级闭合**（P0-5，2026-09-21）

**两类「撕裂」要分清**（本仓此前只处理了第一类）：
| 类 | 形态 | 现有处理 |
|---|---|---|
| **字节级** | 末行写了一半（强杀/断电）——**非法 JSON** | ✅ 已容忍：`storage/jsonl.ts` / `log-io.ts` 丢弃残行 + append 前补尾换行（G3） |
| **语义级** | 每一行都是**合法 JSON**，但进程死在「append `message/assistant`（含 tool-call 块）」与「append `tool/result`」**之间**，或被 Ctrl-C 打断 | ❌ 此前没有处理（本节） |

**语义级撕裂的后果不是「少点信息」，是请求非法**：`to-llm` 只在 `'output' in callState` 时才补 tool 消息
⇒ 悬空 tool-call 折出来的请求是「assistant 声明了 `tool_calls`，却没有对应的 tool 响应」——多数 provider
直接 **400**。也就是说**续跑建立在一个错的请求上**。

### 决策：`closeInterruptedTurn(log)`——确定性、幂等、落在 run 开头

- **落点选在 `AgentRunner.runInner` 恢复日志之后**（不是逐处 CLI resume 接线，`EventLog.restore` 有 20+ 处调用点）。
  理由：同一个 run 内 request 与 tool-dispatch 是**同步相位**，所以「开新 run 时仍悬空」只可能来自
  **被中断的上一回合**。一处接线即覆盖 CLI(`run`/`chat`/`tui`) + server 全部入口。
- **闭合动作**：对每个悬空 tool-call append 一条 `tool/result`，`output = { error, code: 'tool-outcome-unknown' }`；
  只有在**真闭合过**时才再 append 一条 `context/injected` 的中断提示（已平衡的日志 ⇒ **一个事件都不追加**，
  否则每个新会话都带一条噪音）。
- **幂等**：悬空判据 = `toolCalls` 里 `'output' in call` 为假；闭合后该判据恒假 ⇒ 再调是 no-op。
- **确定性**：结论只由 fold 态推出，且写入的事件进日志 ⇒ 重放同一条日志得到同一结果。

### 中断语义显式化（对齐 codex `<turn_aborted>`）

codex `core/src/context/turn_aborted.rs` 原话：*"The user interrupted the previous turn on purpose. Any
running unified exec processes may still be running in the background. If any tools/commands were aborted,
they may have partially executed."* ⇒ 本仓同样**显式告诉模型**（走既有的 `context/injected` 通道）三条：
①那些调用**可能已部分执行**（写了一半的文件、跑了一半的命令），别假设它们没生效；②后台进程/命令**可能仍在运行**；
③要判断现状请**自己查**，别凭这段叙述推断（本仓的「自己去查」纪律）。

### 与 sirius-base 的**一处有意不同**（如实记）

sirius-base `packages/sdk/src/event/interrupted-turn.ts` 的 `interruptedTurnClosers` 区分两个 code：
`tool-not-started`（assistant 里有 tool-call 块、但没有 `tool/call` 事件）与 `tool-outcome-unknown`
（有 `tool/call` 没结果）。**本仓分辨不了这两种情况**——事件模型里没有独立的 `tool/call` 事件
（tool-call 只在 assistant 消息的 content 块里），只会有一个「声明了但没结果」的形态。
⇒ 本仓只发**一个** code `tool-outcome-unknown`，措辞如实覆盖两种可能（「可能根本没执行，也可能已部分执行」）。
**不发明一个我们观测不到的区别**（对齐本仓「如实标注 / 不静默降级」纪律）。

### 判据与变异

- 判据 +8（`core/test/session/recovery.test.ts`）：★**先证明洞存在**（闭合前 assistant 有 `tool_calls`、
  请求里 0 条 tool 消息）→ 闭合后每个调用都有响应 / 幂等（第二次 no-op、事件数不变）/ 已平衡日志 no-op
  且不注入提示 / 中断提示含三条要点与工具名 / payload 如实覆盖两种可能 / 写进日志且 restore 后重放同态 /
  悬空判定只认「无结果」（有 placeholder 结果不算悬空）/ notice 纯函数。
- 变异（「规则必红过」）：**M-A** 不写 closer（只返回）⇒ **4 红**；**M-B** 去掉幂等短路（空日志也注入提示）
  ⇒ **2 红**；**M-C** 措辞改成「假装知道没执行」⇒ **1 红**。三者退出码均 **1**，还原后逐字节一致、8 全绿。
