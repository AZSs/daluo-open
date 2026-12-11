# input-queue.md 的演进记录（2026-11 从 `spec/input-queue.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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

## 演进：并发 queue add 的跨进程写者锁（GitHub #118）

**问题**：add/rm/steer 只做 `liveWriterPid` 预检，然后各自 `EventLog.restore → 改 → append`；
多个进程能同时通过预检、算出同一个下一 seq，把日志写成重复序号，随后整份 JSONL 被判 corrupt。

**修法**：新增 `withEventLogWriteLock`（fileLock→logLock，已持 log 锁则就地执行）与 `appendEventLocked`，
全部直写点锁内取号；queue、服务端写路由与 TeamService 共用 file-lock。Runner 只在 claim 时持它，
边界按 `userSeq-1` 锚定。ls 走 `queue-view.ts` 的 replayFile，纯只读。

**判据**：8 add/8 ls、CLI↔serve、chat↔queue、启动窗口、残行只读、runner 取号竞态、
100 并发 appendEventLocked、锁内重入、team×queue；全量 8442 项（3 个并行抖动单跑 101/101 绿）。
复盘见 `postmortem/0060`。
