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

`ask/requested` 从第一天就带 `expiresAt`，而它**没有任何消费者**：超时收尾只靠 `createAskChannel` 里
那个 `setTimeout`。于是**进程一死（Ctrl+C 两次 / 崩溃 / `kill`），`ask/answered reason:'timeout'` 从未写下**，
那条待应答项就永久留在日志里。实测探针（2026-10-22，`.scratch` 起一份日志再重开）：

```
fold 的待应答项数： 1              ← expiresAt 已过 60 秒
侧栏会显示「在等你拍板」吗： true    ← server 的 waiting 判据只数 pending.length
等 300ms 后还在吗： true           ← 没有任何东西替它收尾
```

两条害处，都是条目原文「永久挂起或语义冲突」的现场：

1. **侧栏永远闪「在等你拍板」**——一条死了的询问。`daluo serve` 的会话列表对每个根都从日志判 `waiting`，
   所以它跨重启恒真。
2. **点它去答只会 409**：`/answer` 拿不到运行中的通道就回「该会话当前没有等待应答的通道」。
   **界面说有、答的时候说没有**——这正是「语义冲突」。（网页那侧 `showAsk` 已经用 `/running`
   挡了一道，所以没弹一条注定 409 的审批条；侧栏那格没人挡。）

### 修法：读写分开（`session/stale-asks.ts`）

- **读侧** `liveAsks(asks, now)`：纯函数，过期项不算「在等」。`server.ts` 的 `waiting` 判据改用它。
  列表是**看一眼**，看一眼不该写盘（要在只读介质上也跑得动）。
- **写侧** `closeStaleAsks(log, {now?})`：把过期项按 `deny` + `reason:'abandoned'` 落进日志。
  它**收在 `recovery.ts` 的 `closeInterruptedTurn` 里**（`runner.runInner` 开头调它），不是 runner 里另起一行：
  闭的就是「上一回合没走完的遗留」，悬空 tool-call 与过期询问是**同一类东西**，收在同一处才不会各入口漏一个；
  放在那个函数的**早退之前**——否则「只有遗留询问、没有悬空调用」的日志永远轮不到它（那正是最常见的一种）。
  结果多一个 `closedAskIds`（与 `calls` 同一份返回）。两件都**幂等**（无需收尾就一个事件都不 append）。
- **`reason` 新增 `'abandoned'` 一档**，与 `'timeout'` **不许混**：前者是「有人等、等超了」（用户在场没答），
  后者是「等的人已经没了」（那一轮早就断了）。模型据此的动作不同（换策略 vs 问用户），审计据此的判断也不同。

### 三条刻意的边界

1. **只闭合已过期的**：未过期的可能真有活进程在等（多入口 attach 同一会话），替它判死是错的。
2. **`expiresAt` 缺失 ⇒ 两侧都不动**：旧事件没这个字段，不能替它发明截止时间（行为与改动前逐字等价；
   现有 `session-status.test.ts` 里那条「没有 expiresAt 的 ask ⇒ waiting:true」因此照旧绿）。
3. **`expiresAt` 解析不出 ⇒ 当「未知」，两侧都不动**：宁可留一条幽灵，也不误杀一条活着的询问。
   真出现说明日志被手改过，那是 `repair` 的事，不是本模块替它猜。

**判据**：core 7 条（`stale-asks.test.ts`，含**真跑 runner** 的集成一条）+ server 1 条（侧栏不亮幽灵 waiting）。
**变异 4/4 真红**：① 读侧不过滤 ⇒ 3 红（core 2 + server 1）；② 写侧不看 `expiresAt`（误杀活询问）⇒ 4 红；
③ `recovery.ts` 不调 `closeStaleAsks`（接线断在装配处）⇒ 只红集成那条；④ `reason` 写成 `'timeout'`（归因说谎）⇒ 2 红。

**为什么没往 `runner.ts` 里加那一行**（预算棘轮的现场，如实记）：先写的就是 runner 里一行调用 + 一段注释，
结果 `runner.ts` 从 1303 涨到 1311、`schema.ts` 涨 6 行、`server.ts` 涨 2 行 ⇒ **三处同时顶穿自己的 ceiling**
（`check:source-budget` 只降不升）。处理是**治本**而不是入账：闭合点挪进 `recovery.ts`（同一个语义位置），
`runner.ts` 归零；另外两处把注释压回单行、净增 0。三份文件的 ceiling 一个都没上调。

### 取证后不做

**TUI 那条路的超时**：`tui/prompt.ts` 的 `PromptBridge` 排队呈现（`队: Waiter[]`，`current()` 是队首），
同一时刻多条询问会**依次**摆出、不会打架；但它**永不超时**（没有定时器）。不做，理由是人在跟前——
把「我正在想」超时成拒绝，比多等一会儿更糟。重估条件：出现「卡片挂着、用户以为程序卡死」的现场。

## 演进（2026-10-31）：ask 等待绑定 **run 生命周期**（中止即收口，不靠 5 分钟超时兜底）

**问题**：`createAskChannel` 的等待只有两个出口——有人应答、或 `DEFAULT_ASK_TIMEOUT_MS`（5 分钟）到点。
构造它时**没有 run 的 `AbortSignal`**，dispatch 的 ask 收口（`tool-dispatch.ts` 的 `resolvePermissionAsk`）
也没把 `executeCall` 已有的 `signal` 传下去。于是**程序化中止**（用户点停止、上层取消、workflow 节点超时）
之后，这次 ask 仍挂在通道里等满 5 分钟：UI 上「在等你拍板」的卡片不肯消失，run 也拿不到收口结果
（上游 codex `a4b4082b5f` 的形态相反：请求结束即收口）。

**落法**（不动事件契约——复用既有的 `reason:'abandoned'`，语义正好是「等的人已经没了」）：

1. **通道侧**（真相写入方）：`AskChannel.request` 接受可选 `signal`。已 aborted 就直接返回拒绝、
   **不写 `ask/requested`**（询问没发生，不落一条幽灵）；等待中 abort ⇒ 先 `settle(…, 'abandoned')`
   （幂等：已应答的不会二次写）、唤醒等待者返回拒绝。`askPermission` 把 `PermissionRequest.signal`
   转发进来；监听器在收口时摘除（不积压）。
2. **dispatch 侧**（执行语义方）：`resolvePermissionAsk` 收 `signal`，两件事都做——①原样塞进每一轮
   `askPermission` 请求（宿主可据此提前收口）；②**自己**与 abort 赛跑，abort 胜出即 fail-safe deny
   （错误文案点名「运行已中止」）。第二件是**兜底**：宿主通道不认这个字段时（第三方实现 / TUI 自绘
   面板），run 的生命周期也不能被它拖住。aborted-before-ask ⇒ 直接 deny，**不发起询问**。
3. `askUser`（布尔旧路）同样与 abort 赛跑，但没有请求对象可带 signal——它只享受 dispatch 兜底。

**边界（如实记）**：abort 落的是 `reason:'abandoned'`，与 stale 收尾器同一个值、同一个语义
（`timeout` = 有人等、等超了；`abandoned` = 等的人已经没了）。审计上两者**不需要**再分：
「谁等没了」不是事件该回答的问题，日志能回答的是「这次询问没有用户决定」。

**判据**：`ask-channel.test.ts` 四条（已 abort 不写 requested；等待中 abort ⇒ deny + `abandoned` + 只写一次；
abort 后应答不产生第二条事件；监听器摘除可用 spy 或「abort 两次不炸」）+ `tool-dispatch` 三条
（signal 透传；等待中 abort ⇒ policy-deny「已中止」；已 abort ⇒ 不调用 askPermission）。
**变异**：通道不接 signal ⇒ 通道两条红；dispatch 不赛跑 ⇒ dispatch 两条红。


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
