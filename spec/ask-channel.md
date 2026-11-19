# 审批 / 提问通道（ask channel）：让宿主接管，并把问答落成事实

> 状态：**proposed（2026-09-15）**。`TODO.md`「对齐 dsh Web 端」里程碑 **M2-12**。
> 它填的是 `spec/c1-permission-ask.md` 自己留的那个口子：决策 4 原文「**server 的 HTTP permission 通道
> （sirius serve permission reply）留后续**」；判据原文「无交互通道（run/server 一次性）fail-safe deny」。

## Problem Statement

两个通道（权限布尔 `askUser`、结构化提问 `askQuestion`）**已经存在且接线正确**，但只接在 CLI 的 readline 上：

1. **服务器进程里没有通道**：`createDaluoFetch` 只是把 `opts.askUser` 透传；HTTP 侧没有内建通道 ⇒
   `daluo serve` 下命中 `ask` 规则时走 fail-safe deny（正确但无用——UI 永远没法放行）。
2. **问答不是事实**：`spec/c1-permission-ask.md` 决策 5 明写「放行/拒绝最终都经 tool/result 回 LLM……
   **（LLM 看不到中间提问过程——同 policy 哨兵内存态，不进日志）**」。
   于是「谁在什么时候批了哪次 `write .env`」**没有任何记录**——对一个能写文件、能跑命令的 agent，
   审批恰恰是最该留痕的动作。UI 也读不到它：跨进程只能经日志（`/events` 已是日志的视图）。

## Solution

### 决策 1：问答落成**元数据事件**（这是对 c1 决策 5 的**有意修订**，不是遗忘）

理由两条，都不靠口号：
- **可审计**：审批是安全相关动作（`spec/c1-permission-ask.md` 的动机就是 agent 能 write/跑命令），
  内存哨兵一停就没了；「批了什么」进日志才可复盘。
- **UI 只能经日志取**：宿主与 UI 在不同进程/不同载体，`/events` 是既有且唯一的会话视图通道（M1-1b）。

**c1 决策 5 真正要保的那条不变**：**LLM 看不到中间提问过程**。所以这两个事件是**元数据**——
不进 `messages`（同 `session/renamed`/`goal/set` 的处理），fold 只投影状态，`buildMessages` 看不见。

**一处如实记的重复**（复核发现的边界）：结构化提问（`question` 档）**本来就落盘了**——
`ask-user-question.ts` 的头注原文「零新事件：问题在 assistant tool-call input、回答在 tool/result.output，
均可重放」。真正没有记录的是**权限 ask**（c1 决策 5 的内存哨兵）。
本决策仍然给两档都记 `ask/requested`，理由是**统一面**：UI 只订阅这一种事件就能弹审批/提问，
不必分两套形状（`tool-call` 的 input 是 LLM 协议结构，不是给批准用的呈现面）。
代价是 question 档的内容在日志里有两份（tool-call 与 ask/requested）——**知道并接受**，
换的是 UI 与审计面的一致性。

| 事件 | 字段 |
|---|---|
| `ask/requested` | `id`、`kind: 'permission' \| 'question'`、`question`、`options?`（结构化提问的候选）、`multiSelect?`、`toolName?`、`expiresAt?` |
| `ask/answered` | `id`、`allow?`（permission）、`answer?`（question）、`reason?: 'user' \| 'timeout' \| 'no-channel'` |

`fold` 投影 `pendingAsks: AskRequest[]`（requested − answered）与 `askFailures`（对未知 id 的应答等违规）。

### 决策 2：通道实现 = 事件（真相）+ 进程内等待者（唤醒）

`packages/core/src/session/ask-channel.ts`（与 `session/inbox.ts` 同处——都是会话级状态）：

```
createAskChannel(log, opts) → { askUser, askQuestion, ask(id, decision) }
```

- `askUser(question)` / `askQuestion(q)`：append `ask/requested` → 等应答（**有界**，`timeoutMs` 缺省 5 分钟）
  → 等到即返回；**超时 → append `ask/answered{reason:'timeout'}` 并返回「拒绝」**（fail-safe 不破）。
- `ask(id, decision)`：**宿主调**（HTTP 端点 / TUI / 测试）→ append `ask/answered` → 唤醒等待者。
- **必须容忍「落盘 ⇄ 折叠」的窗口**（2026-09-15 定位并修）：`EventLog.append` 是**先落盘、后折叠**
  （`appendEventLine` → `events.push` → `foldEvent`），而 `/events`（以及任何读磁盘的观察者）在**落盘那一刻**
  就能看到 `ask/requested` ⇒ **比服务端内存 fold 见到它更早**。UI 看到帧后**立刻**应答就会落进这个窗口。
  两个子窗口，各有一个机制：
  1. **折叠尚未发生**：`settle` 对「本进程刚写入、尚未折叠」做**有界重试**（20×10ms）——
     超出仍不在 pending 则照旧按未知/已应答拒。**不把错 id 变成接受**（有单元样本钉住：未知 id 仍被拒，
     且确实走完了窗口才放弃）。
  2. **应答早于等待者注册**（`request()` 是 `await append` → 注册等待者两步）：若应答落在两步之间，
     等待者会一直等到超时 ⇒ **日志说「用户批准了」而运行按拒绝走**。故已应答的决定记一份，
     `request()` 注册等待者前先查一次（用完即删，不留增长）。
- **为什么等待者在进程内**：`EventLog` 是单写者（append 前校验 `dev/ino/size`，外部改动即拒）——
  应答必须由**持有同一实例**的那个进程写入。这正好匹配目标架构：`daluo serve` **同进程**既跑会话又服务 UI。
  跨进程应答（另一个终端去批）**不在本里程碑**（要它得先做并发写者/reload-merge，与 M2-11 同一条边界）。
- **无 `expiresAt`/无宿主**：不装通道 ⇒ **fail-safe deny 照旧**（`spec/c1-permission-ask.md` 判据 3 不破）。
- **一条必须如实记的语义后果**（2026-09-15，由既有用例抓出来）：服务器**缺省装通道**之后，
  「命中 ask → 立刻拒」变成「**没人答 → 超时后拒**」——**fail-safe 的结果不变（不放行）**，
  变的是**延迟**（从瞬时变成有界等待，默认 5 分钟）。这条在 `daluo serve`（人可能在浏览器前）是想要的，
  但内嵌脚本场景会白等——故 `askTimeoutMs` 是显式旋钮（测试与脚本按需收紧）。
  既有那条用例（`server-assembly.test.ts` 的「无 askUser 通道 → fail-safe deny」）已按新语义改写：
  收紧到 300ms，断言「文件没写 + 日志里留下 `reason:'timeout'`」——**结果不变、留下痕迹**。

### 决策 3：服务器侧接管（`daluo serve` 内建通道）

- `GET /events` **无需改动**：`ask/requested` 已经是会话事件，UI 订阅它就能弹出审批条
  （这正是 M1-1b 那条流的第一批真实用途）。
- 新增 `POST /answer { session, id, allow? , answer? }`：
  走与 `/events` **同一条路径门**（`resolveSessionFile`，越界即 400），要求 cookie（同围栏），
  转调 `ask(id, …)`；未知/已应答的 id → 409（**不静默成功**）。**应答必须只生效一次**（幂等拒绝重复）。
- `createDaluoFetch` 缺省装配该通道（`opts.askUser/askQuestion` 仍可覆盖，覆盖优先——与 M2-11 的
  `messageInbox` 同一约定）。
- `/chat` 是**阻塞**的 POST：审批期间它一直挂着不返回——这是既有形态（M1-4 的分页/流式已解决「看见过程」），
  **不在本里程碑改**（改成流式是 `/chat` 的形态变更，另案）。

## 演进（`P1-59`）：`expiresAt` 是个没人读的字段——遗留询问要有人收尾

> 这一节已迁出（2026-11）：正文见 `ask-channel-history.md`（同名小节）。

## 演进（2026-10-31）：ask 等待绑定 **run 生命周期**（中止即收口，不靠 5 分钟超时兜底）

> 这一节已迁出（2026-11）：正文见 `ask-channel-history.md`（同名小节）。


## Testing Decisions

1. **事件/fold**：两个事件合法 parse；坏样本（缺 `id`/`kind` 非枚举）fail loud；
   `pendingAsks` 收敛正确（answered 后不再 pending）；未知 id 的 `ask/answered` → 拒应用 + 记 `askFailures`。
2. **通道**：`askUser` 在 `ask(id,{allow:true})` 后返回 true、false 后返回 false；
   **超时 → false 且日志里有 `reason:'timeout'`**（fail-safe）；`askQuestion` 的选项/多选原样回传；
   未装通道（无 askUser）→ 既有 fail-safe deny 不破（回归）。
3. **服务器 E2E（判据的核心）**：真起服务 + mock LLM 触发一次 `ask` 命中的动作：
   - 订阅 `/events` 能**看到 `ask/requested`**（UI 接管的前提）；
   - `POST /answer {allow:true}` → 动作**真的执行**（tool/result 非 error）；
   - 不答（超时收紧到 ~200ms）→ **拒绝**且 tool/result 是 error（fail-safe）；
   - 重复应答同一 id → 409；越界的 `session` → 400；无 cookie → 401。
4. **真实用途**：`daluo serve` 下 `write .env`（`ask` 规则命中）经 HTTP 应答放行——真跑一次。

**变异记录**（断言式：命中恰好 1 次 + 还原核 md5 + 前后基线）：
① 去掉超时即拒（无界等待）→ 判据 2 超时用例红；② 应答不 append 事件 → 判据 1/3 红；
③ 重复应答不拒（幂等失效）→ 判据 3 的 409 红；④ 无通道时不 deny（fail-safe 破）→ 判据 2 回归红；
⑤ `/answer` 不走路径门 → 越界用例红。
**竞态的验收方式（如实记）**：子窗口 1（落盘⇄折叠）**无法在单测里确定性复现**（要卡在 `append` 内部那段
await 里），所以它的判据是**服务端 E2E 在重复真跑下的比例**：修前全量跑 **~2/3 次红**（那条 instant answer），
修后**连跑 3 次全绿**（1953 passed × 3）。子窗口 2 由「已应答决定记一份」的机制处理，
其可观测处同一批 E2E 覆盖。**不靠放宽断言**——E2E 仍是**单次**断言（一次应答必须被接受）。

## Out of Scope（本文不排，附理由）

1. **跨进程应答**（另一个终端批）：单写者边界，见决策 2。
2. **`/chat` 改流式**：形态变更，另案（M1-4 已给「看见过程」的通道）。
3. **审批的 UI 组件**（弹条、键盘快捷键）：里程碑 3。
4. **审批策略的编辑面**（UI 上改 `ask` 规则）：属于设置体系（`spec/web-desktop.md` 的「设置」行），另案。
5. **审批历史视图**：事件已在日志里，视图归里程碑 3。

## 演进：提问也接 run signal（issue #60，2026-11-19）

**问题**：`askPermission` 已经接了 per-request 的 `request_.signal`（超时/中止走 fail-safe deny），
但 `askQuestion` / `askUser` 没接——`ask_user_question` 挂起时用户 Ctrl+C / 中断 run：权限路径立刻 deny 收尾，
提问路径继续等默认 5 分钟，期间 run 收不了尾（TUI 表现像「卡住」）。

**做法**：
- `createAskChannel(log, { signal })` 增**通道级** run 信号；`askQuestion` / `askUser` 用它，
  `askPermission` 以 per-request `request_.signal` 优先、通道级兜底（`?? opts.signal`）。
- 中断走既有 `request()` 的 abort 分支：不写幽灵 `ask/requested`（已 aborted 时直接收口）、
  等待中 abort ⇒ 记 `reason:'abandoned'` 并唤醒等待者（与权限路径逐字同源，不另立一套）。
- 装配：`daluo serve` 的 run 内建通道时传 `signal: abort.signal`（提问没有 per-request 信号）；
  不传通道级信号的调用方（测试/独立使用）行为与改动前逐字相同。

**判据**：`ask-channel.test.ts`（提问挂起 → abort ⇒ 一个 tick 内 `{answer:''}`、`asks.pending` 空、
日志 `reason:'abandoned'`；无 per-request 信号的权限询问同样被通道级信号收口）。
**边界（如实记）**：CLI TUI 的提问走 `PromptBridge`（UI 自己的队列），不经本通道；本笔只修 core 通道
（server 的 `/chat` 装配面）。
