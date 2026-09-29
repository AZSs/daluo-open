# 输入队列与 mid-turn steer（inbox）

> 状态：**proposed（2026-09-15）**。`TODO.md`「对齐 dsh Web 端」里程碑 **M2-11**。
> 现有资产（**先复核再动手**的结论）：mid-turn steer 的**接缝已经存在**——
> `RunInput.messageInbox?: () => string | undefined`，`request-step.ts:57-67` 在**每轮 request 前**取一条，
> append 成 `message/user`，于是本轮 request 就带着它发出去（注释原文「中途改方向/补充」），
> 子代理与异步代理已在用（`async-agent.ts:93-98` 的进程内 registry）。
> 所以本里程碑不是「造 steer」，而是把队列做成**持久的、可编辑的、会话级的**那一层。

## Problem Statement

三处缺口，都可证：

1. **队列不持久**：现有的 inbox 是**进程内** registry（`asyncAgent.ts` 的 `Map<agentId, string[]>`）——
   进程一停就没了，日志里查不到「用户排在队里的话」。会话的真相是 JSONL，队列是会话状态，不能活在内存里。
2. **只有 steer 一种 placement**：现有 `() => string | undefined` 的语义是「下一轮 request 就带上」（= steer）。
   dsh 有**三种**：`SessionQueuedItem.placement: 'queued' | 'steering' | 'context'`
   （`.scratch/dsh-latest/packages/api/session-controller/src/types.ts:529`），
   并且 prompt 提交时就分档：`SessionPromptRequest.mode: 'queue' | 'steer'`（同文件 `:311`）。
   `queue` 的语义是「**这一轮结束后**再当下一轮的输入」，不是打断当前轮。
3. **待发项不可改**：dsh 的 `QueueAction = {kind:'edit', content} | {kind:'remove'} | {kind:'steer'}`
   （同文件 `:153`）作用在 `updateQueue` 上——「Mutate one still-pending queue occurrence on a live Agent」。
   我们既没有 edit 也没有 remove。

## Solution

### 决策 1：队列是**日志里的事实**，不是内存结构

新增三个事件 + `message/user` 加一个 optional 字段（`spec/session-event.md` 契约演进）：

| 事件 / 字段 | 内容 | 说明 |
|---|---|---|
| `inbox/queued` | `id`、`content`、`placement: 'queued' \| 'steering'` | 入队（**接受**即落盘——UI 据此显示待发项） |
| `inbox/edited` | `id`、`content` | 改内容（dsh `{kind:'edit'}`） |
| `inbox/removed` | `id` | 移出队列（dsh `{kind:'remove'}`；**不删历史**，只是标记不再待发） |
| `message/user.inboxId?` | 投递回执 | 该 user 消息来自哪条待发项——**投递即此事件**（对齐团队消息的 queued/delivered：`fold.ts:42-46` 的 `pending = queued − delivered`，也正是 dsh `rpcId` 的用途：客户端据此把本地回声退休） |

`fold` 投影出 `inbox: { pending: InboxItem[] }`，`pending = queued − removed − delivered`，编辑取最新值。
**placement 的变更**（`queue ⇄ steering`）就用 dsh 的第三个动作 `steer`：写一条 `inbox/edited`？
不行——那是改内容。故 `inbox/queued` 的 `placement` 由**同 id 再写一条**表示改档：`inbox/requeued { id, placement }`。
（如实记：这是我对 dsh 三动作的**扩写**——dsh 的 `{kind:'steer'}` 语义是「把这条提升为 steering」，
但我们还需要反向（降回 queue），一个「改档」事件比两个方向的事件更省。多出来的这一个是**我们独有**的，
不假装对齐。）

### 决策 2：steer 复用**既有接缝**，队列的消费者就是 `messageInbox`

- **不新造第二套**：`request-step` 已经每轮 request 前问一次 `ctx.messageInbox()`，
  所以宿主只要接上「从**日志**里取一条 `steering` 待发项」即可——主会话与子代理同一条路。
- **投递回执**：`messageInbox` 的返回类型从 `string | undefined` 改为
  `{ content: string; inboxId?: string } | undefined`，让 request-step 在 append `message/user` 时带上 `inboxId`。
  这是**内部接缝的签名变化**（唯一既有调用方是 `async-agent` registry，改成不带 id 即可）——不改就做不到
  「投递后不再重复投递」（待发项会每轮重复送上）。
- **placement 与投递时机**：
  - `steering`：`messageInbox` 每轮取一条 → 本轮 request 立刻带上（**mid-turn steer**）。
  - `queued`：**这一轮跑完之后**当新一回合的输入。实现放在 `AgentRunner.run` 内：
    一个「回合循环」——`scheduler.run()` 返回后若还有 `queued` 待发项，投递一条并**重建 scheduler**
    （新的 `fromSeq` 与新的 repeat tracker）继续跑，直到队列空或撞上限。
    为什么重建 scheduler 而不是复用：`completion-guard` 的窗口是 `fromSeq`、`repeat-guard` 的 tracker 是 per-run
    ——本仓自己的注释写着「**每 run 新 tracker（用户介入即新 run → 链重置）**」，而一条 queued 输入正是用户介入。
    复用会把第一回合的窗口/计数带进第二回合（完成契约会被第一回合的声明「顺带满足」）。
  - **上限**：同一 `run()` 内消费的 queued 回合数有上限（`MAX_QUEUED_TURNS_PER_RUN = 16`，超限即收尾并
    **在 reply 里如实说明还剩几条**）——没有上限的话，一个持续入队的宿主能让 `run()` 永不返回。
  - **预算语义（如实记，不美化）**：每条 queued 输入走**一个新的 run**（递归 `run()`），因此
    **各自计一份预算**——它等价于「用户把那几句话逐条敲进来」。这是刻意的：本仓既有约定是
    「用户介入即新 run → 链重置」（repeat tracker 与完成契约窗口都是 per-run），
    一条 queued 输入正是用户介入。代价是「队列很长时能烧掉 N 份 maxTurns」，
    上限 16 就是为此设的闸。
- **宿主接缝 `onSessionLog(log)`**（本笔新增，决策 2 的必需件）：run 内部建好/恢复 `EventLog` 后立即回调。
  为什么必须有：`EventLog` 是**单写者**（append 前校验 `dev/ino/size`，外部改动即拒），
  宿主若另建实例再 append 会撞上该校验——要 mid-turn steer 就必须拿到**同一个**实例。
  HTTP server / TUI / 未来的 UI 都按这条接（也解释了「跨进程看不见」那条边界不是懒：是单写者的必然）。

### 决策 3：编辑/删除是**core 助手**（单一校验源），CLI 只是薄壳

`packages/core/src/session/inbox.ts`：
`enqueueInput(log, { content, placement })` / `editInput(log, id, content)` / `removeInput(log, id)` /
`requeueInput(log, id, placement)` / `takePendingInput(log, placement)`（**取一条并投递**，带 `inboxId`）。
校验全在这里：内容非空、id 未投递未移除（对已投递项 edit/remove → fail loud，不静默）；
错误类型沿用 `LifecycleUserError`（CLI 映射 exit 42，与 `daluo session` 同款）。

**CLI**：`daluo queue add <会话文件> <文本> [--steer]` / `daluo queue ls <会话文件>` /
`daluo queue rm <会话文件> <itemId>` / `daluo queue steer <会话文件> <itemId>`。
**它真的有用**（不是陪衬）：队列在日志里，所以**另一个进程**可以在会话跑着的时候入队/编辑/删除。
> 状态：**已实现**（commit 3：`packages/cli/src/queue.ts` + `daluo queue` 分发，无需 LLM 凭证，与 `daluo session` 同形态）。
> 实际用途：队列在日志里 ⇒ **另一个进程**能在会话跑着时入队/编辑/删除；
> 但运行中的进程**不会立刻看见**外部写入（单写者，见上）。

**跨进程的边界（如实记）**：**运行中的会话不会看见另一个进程后写的入队事件**——
`EventLog` 是单写者模型（append 前校验 `dev/ino/size`，外部改动即拒），没有 reload/merge 机制。
所以：同进程宿主（HTTP server / TUI / 未来的 UI，它们持有同一个 `EventLog` 实例）**能** mid-turn steer；
另一个进程的 CLI 入队会在**下一次 run**（`--resume`）时才被消费。
这条边界来自既有设计（`spec/event-log.md` 的单写者纪律），本里程碑不动它，只把它写清楚。

**归档/取消不丢队列**（对齐 dsh `cancel` 的 "without dropping its pending inbox"）：队列在日志里，
中断/归档/改名都不触碰 `inbox/*` 事件——`cancel` 本来就只中止当前回合，无需新机制。

## Testing Decisions

1. **schema**：三个新事件 + `message/user.inboxId` 合法 parse；坏样本（空 content、placement 非枚举值、id 缺失）fail loud；
   不带 `inboxId` 的 `message/user`、不带新事件的旧日志**仍合法**（零迁移，演进防线全绿）。
2. **fold**：`pending` 的推导 = queued − removed − delivered；编辑取最新值；改档生效；
   **投递过的项不再出现在 pending**（`message/user.inboxId` 起回执作用）；`failures` 对非法流转（编辑已投递项等）拒应用 + 记录。
3. **core 助手**：非空校验；对未知 id / 已投递 / 已移除的 edit·remove·requeue → fail loud（不静默）；
   `takePendingInput` FIFO 且**只取对应 placement**。
> 状态：判据 1–5 均已实现并全绿（1–2 core/fold/schema、3 助手、4 E2E、5 CLI）。

4. **E2E 真跑（判据的核心）**：mock LLM + 真 `AgentRunner.run`（`packages/core/test/agent/inbox-e2e.test.ts`）：
   - **steer 真改变下一轮请求**：run 进行中（第一轮工具调用之后）入队一条 `steering`，
     断言**下一轮 request body 里含该文本**（不是只落盘）；
   - **queued 是下一回合**：跑完当前回合后自动开新回合，且新回合的 request 含该文本、`inboxId` 在 `message/user` 上；
   - **运行中可编辑/删除**：入队两条，编辑其中一条、删除另一条 → 断言最终只投递了编辑后的那条；
   - **上限**：入队超过 `MAX_QUEUED_TURNS_PER_RUN` 条 → 收尾并如实说明（不无限跑）。
5. **CLI E2E**：`queue add/ls/rm/steer` 真文件往返；`ls` 显示 id/content/placement；错参 → exit 42。

**变异记录**（断言式：命中恰好 1 次 + 还原核 md5 + 前后基线；**8 条全红**）：
① 去掉入队的内容非空校验 → 红；② `pending` 不减 delivered（fold 不收敛）→ 红；
③ `nextPendingInput` 不看 placement → 红；④ 投递不带 `inboxId` → 红；
⑤ 去掉 queued 回合循环 → 红；⑥ 去掉 queued 回合上限 → 红；⑦ steering 缺省不再接持久队列 → 红；
⑧ request-step 投递不带回执 → 红。（①–④ 属第一笔 core，⑤–⑧ 属第二笔主链接线。）

## Out of Scope（本文不排，附理由）

1. **HTTP 端点**（`POST /queue` 等）：与 UI 批次一起做（M1-2/M1-3/M2-1 同款结论：单做只能得到半截 API）。
2. **运行中跨进程可见**：见决策 3 的边界（要它就得先做「并发写者/reload-merge」，那是另一个决定）。
3. **`placement: 'context'`**（dsh 的第三种：只进上下文、不成回合）：本里程碑不做——它与「记忆/动态上下文块」
   那一层重叠（`spec/a4-memory.md` 的 autoRecall），硬做等于给同一个需求开第二个入口。**不假装对齐，排到最后**。
4. **附件**（`PromptContentPart` 里的图片等）：依赖 M2-13 的附件通路。
5. **队列的 UI**（待发气泡、拖拽排序）：里程碑 3。

## 演进：Web 端队列面板（2026-09-16）

**能力早就在**：core 的 `session/inbox.ts` 助手（`enqueueInput`/`editInput`/`removeInput`/`requeueInput`/
`pendingInputs`）+ CLI 的 `daluo queue add|ls|rm|steer` + runner 的消费侧（`messageInbox`）都已实现并有判据
（`agent/inbox-e2e.test.ts` 验过「运行中编辑/删除待发项，投递的是编辑后的内容」）。缺的只是**页面入口**。

### 决策 1：宿主端点与 CLI **同源**——都是「restore 日志 → core 助手 append」

`GET /queue?session=` → `{ pending: [...] }`（直接读 fold 态，不另存一份）；`POST /queue` 四个 op
（`add` / `edit` / `remove` / `steer`）分别映射到四个 core 助手。**语义单一来源在 core**：
`pending = queued − removed − delivered`，服务端只做参数校验与错误映射（`LifecycleUserError` → 400）。

**单写者边界如实说**：这与 CLI 的 `daluo queue` 是同一条路——**独立于正在跑的进程**去 append 那条日志。
设计上接受它（队列的意义就是「跑着的时候还能说话」），而运行中的进程按既有语义在「下一次 request 前
（steering）或本回合结束后（queued）」取到。**不是新开的口子**，是沿用已实现且已有判据的那条路。

### 决策 2：页面怎么用

- 会话**在跑**时发送键变成「排队」，并给一个档位选择（**下一回合** / **插进当前回合**）；不在跑时照旧是「发送」。
  ——这样用户不必先理解队列概念：跑着的时候敲字，自然就是排队。
- 队列区列出待发项（档位 + 内容），每项可**编辑 / 删除 / 切档位（插话）**。
- 队列随事件刷新：`inbox/*` 事件到达时重取一次列表（真相在日志，页面不自己维护影子状态）。

### Testing 判据（本片）

1. **四态**：`add` 落 `inbox/queued`（读回日志核对 id/内容/档位）→ `GET /queue` 列得出；`edit` 后内容变；
   `remove` 后不在列表；`steer` 后档位变 `steering`。
2. **错误映射**：空内容 400；未知/已投递/已移除的 id → 400（core 的 fail loud 如实转成用户错误）；
   未知 op → 400；越界 session → 400；不存在 → 404；无 cookie → 401。
3. **端到端（最要紧）**：跑一轮的同时 `POST /queue` 入队 → 该待发项**真的被投递进对话**（日志里出现
   带该 `inboxId` 的 `message/user` = 投递回执）——证明「跑着也能说话」这条产品意义成立。
4. **呈现**：页面真接两个端点、跑着时发送键变「排队」、队列区含编辑/删除/插话、`inbox/*` 事件触发刷新。
5. **变异**：①`add` 不落日志（只回 id）②`remove` 不真移除 ③页面永远显示「发送」（不按 running 切换）
   ④队列不随事件刷新。
6. **活体**：真浏览器里跑一条长回答，**在跑的过程中**通过页面入队两条，看队列区出现、再编辑一条、
   删掉另一条，最后看它们是否按档位被投递（对照会话日志）。

## 演进2：Web 端的队列面板（2026-09-16）——顺带把「3b 缺口」查清

**缺口查清了，不是产品缺陷**。旧 3b（skip）说「跑着的时候入队 → 没被投递，原因未定论」。用探针
（runner 的 inbox 拉取 + `/queue` 的两条分支各打时间戳）实测：

```
t=745908 onSessionLog fired          ← 这一轮 run 开始
t=745908 inbox拉取 事件数=6 pending=[]   ← 本轮**唯一**那次拉取
t=745929 POST/queue 活实例=true op=add   ← 21ms 之后才入队
```

也就是说：**入队用的是运行中的活实例（`活实例=true`）**，只是那轮 run 只剩最后一次 request，入队落在
拉取之后——按契约（每轮 request 前取一条）它就该留在待发列表等下一轮，**没丢**。旧判据是「靠 sleep 抢
时序」，抢输就红。新版 3b 用**闸门**把 run 的第一轮 request 卡住，测试在「已经跑起来、下一轮还没开始」
这个窗口里入队再放行 —— 确定性，不睡不抢。

**另外记一条真实风险（本次未修）**：跨进程入队（CLI `daluo queue add` 打在一个**正在跑**的会话上）会写到
磁盘上的另一份实例：运行中的实例看不见它，而且下次 append 会撞**单写者校验**（尺寸变了）⇒ CLI 帮助里
那条「运行中的那个进程……就会取到」的承诺**是假的**。要么 CLI 走宿主服务面，要么明确拒绝在跑会话。

### 面板（对齐 dsh 的 Queue/Steer）

- **两档分得清**：`queued`=「排队」（这一回合跑完接着做，不打断）、`steering`=「插话」（下一次 request
  前投进去，立刻改方向）。措辞含糊等于让人赌，所以文案是纯函数（判据断言两档文案必须不同）。
- **运行中发送 = 入队**：空闲时发送键是「发送」（`/chat`），跑着时变成「排队」（`/queue` add），旁边多一个
  「插话」。跑着时走 `/chat` 会 409（单写者），所以这不是锦上添花，是不这样做就没法说话。
- **待发列表**（`GET /queue`，日志投影，页面不维护影子状态）：每行显示档位 + 内容，带「改排队/改插话」
  「编辑」「删除」；编辑是**行内**输入（不弹原生 prompt 对话框：它挡整页且样式不可控）；投递发生时
  （带 `inboxId` 的 `message/user` 到达）自动刷新。
- 换会话清空队列与运行态；`/live` 的 done 帧把运行态回落（发送键变回「发送」）。

### 判据（补充）

12. **3b 确定性版**（服务端）：闸门卡住 run 的第一轮 request ⇒ 入队 ⇒ 放行 ⇒ 下一次 request 取到并投递，
    投递回执与消息同一条事件、待发列表随之清空。**变异**：`/queue` 不用活实例（改成 restore）⇒ 必须红。
13. **两档文案分得清 + 接线**（页面判据 16）：纯函数区段断言两档文案不同（变异合并文案 ⇒ 红），
    骨架有面板与「插话」键，脚本真用 `/queue` 的四种 op，运行中发送走 `enqueueFromComposer`。
