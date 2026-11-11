# ask-channel.md 的演进记录（2026-11 从 `spec/ask-channel.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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
