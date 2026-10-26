# 消息反馈（👍/👎 + 备注）：落进会话真相

> 状态：**proposed（2026-09-15）**。`TODO.md`「对齐 dsh Web 端」里程碑 **M2-10a**
> （原 M2-10 拆两半：**a = 反馈事件**，**b = goal 分操作 API 面**——b 会动 `Goal.status` 语义与完成契约，
> 风险面与 a 不在一个量级，按 M1-3 的先例分开交付）。
> 来源条目：`TODO.md` 的「**结构化人工反馈事件**（批阅产物落进会话真相）」。

## Problem Statement

批阅一个 agent 会话的结论（「这轮做得好/不好」「哪个类别的问题」）今天**无处可落**：
写在聊天里会进模型历史（污染上下文），记在外部又离开了会话真相。dsh 的做法是**一个 log-only 事件**，
并明确「不启动模型工作」（`feedback/command-feedback/src/index.ts:4-7` 原文：
*Recording appends one authoritative log-only event and **does not start model work***）。

## Solution

### 决策 1：两个事件，**元数据**（不进 `messages`，模型看不到）

| 事件 | 字段 | dsh 对照 |
|---|---|---|
| `feedback/recorded` | `id`、`kind: 'message' \| 'session'`、`rating?: 'positive' \| 'negative'`、`messageSeq?`、`category?`、`note?` | `MessageFeedbackItem { rating: 'positive' \| 'negative' }`（`message-feedback/src/types.ts:17,20`）；`FeedbackRecord { text?, category? }` |
| `feedback/retracted` | `id` | dsh 的 `MessageFeedbackDelete`：「**Log-only deletion; earlier ratings and notes remain in the log**」（同文件 `:57`） |

与 `ask/*`、`inbox/*` 同款边界：**元数据不进 messages**——这正是「不进模型历史」的实现方式
（`fold` 投影成状态，`buildMessages` 看不见）。用户批阅的结论因此**可审计、可导出**（`/sessions/export`）。

- `kind: 'message'` 指**某一条消息**（`messageSeq` 指向 `message/user|assistant` 的 seq）：必填 `messageSeq` + `rating`。
- `kind: 'session'` 指**整会话**（对应 dsh 的 `/feedback` 命令）：必填 `note` **或** `category` 之一。
  **与 dsh 的分歧如实记**：dsh 允许「既无 text 也无 category」也记一条（其命令本身就是意图表达）；
  我们要求二者之一——理由：没有内容的会话反馈**不携带任何信息**，在 API 面看更像误用；要表达「就是不爽」
  用 `kind: 'message'` 的 `rating` 更准。分歧写清，不假装对齐。
- `feedback/retracted` 只标记「这条不再计入」——**不删历史**（dsh 同语义）。

## Testing Decisions

1. **契约**：`feedback/recorded` 合法 parse（两类各一）；坏样本（`rating` 非枚举、`kind` 非枚举、`messageSeq` 非正）fail loud。
2. **fold**：`entries` = recorded − retracted（撤回的不再计入）；`failures` 对「撤回未知 id」拒应用 + 记录；
   **不进 `messages`**（投影前后 `messages` 深比较相等——「不进模型历史」的判据）。
3. **助手**（`session/feedback.ts`，唯一校验源）：message 缺 `messageSeq`/`rating` → 抛；session 两者都缺 → 抛；
   空 `note`（全空白）按**未提供**处理（dsh 原文「blank text is recorded as **absent**」）；
   撤回未知/已撤回 id → 抛。
4. **零迁移**：老日志（无 feedback 事件）→ `entries` 空、`failures` 空。
5. **可导出**（与 M2-13 串起来）：反馈落盘后 `/sessions/export` 的字节里含它（真相可带走）。

**变异记录**（断言式：命中恰好 1 次 + 还原核 md5 + 前后基线）：
① 去掉 message 的 `messageSeq` 校验 → 判据 3 红；② fold 不把 retracted 排除 → 判据 2 红；
③ 空白 note 存成空串（不按未提供处理）→ **单层不红**：助手与 fold **两处**都做了这句归一化
   （纵深防御）；把两处一起去掉才红——如实记，不当成「用例没钉住」；④ 撤回未知 id 不拒 → 判据 3 红。

## Out of Scope（本文不排，附理由）

1. ~~**HTTP 端点**（`POST /feedback`）与 `/feedback` 斜杠命令的接线~~ —— **两条都已落**：端点见
   `packages/server/src/server.ts` 的 `/feedback`（GET 列表 / POST 记录 / POST 撤回）；命令面见下面的
   演进节（2026-10-23）。
2. **聚合/统计面**（好评率、按类别的趋势）：dsh 也没有跨会话聚合；有真实诉求再做（避免空壳）。
3. **匿名用户 id / 上报平台**：dsh 的 `getOrCreateAnonymousUserId` 服务的是**回传厂商**，daluo 不上报任何东西
   （立场独立成立，不挂在任何「不做」清单下——与 `spec/web-ui.md` 决策 1 的「零外部请求」同源）——反馈只落本地日志。
4. **反馈影响模型行为**（如自动重试）：本里程碑只记录，不改任何执行路径（dsh 原文「does not start model work」）。

## 呈现侧的一条修正（2026-09-17，用户实测）

**反馈事件不画对话行**。用户实测：在最底下那条消息上点一次好评，对话里就多一行
（`反馈：positive` + 一行裸的 `feedback/retracted`），看着像"点一下就多一条日志"（截图两处圈出）。

- 根因：`render()` 没给这两个事件分支，落到兜底的 `metaOf`（`feedback/recorded` 有条显式分支、
  `feedback/retracted` 连分支都没有 ⇒ 印出裸事件名）。
- 判定：反馈是**元数据事件**（本文开头那条：不进上下文、不启动模型工作，只由 fold 投影成
  "这条消息的批阅结论"）⇒ 它的呈现**只在**那条消息动作行上的按钮状态里（dsh 同款）。
  轨迹视图仍会列出它们——那是**全事件**视图，对话区只放对话。
- 顺带把状态改成**从事件同步**（`recorded` 按 id 去重后 push、`retracted` 按 id 摘除，两处都重画动作行）：
  多端/重放时按钮不会停在旧结论上。
- **落盘这件事不变**：点一次仍然写一条事件（刷新后结论还在）。改的只是"不再把它画成对话里的一行"。
- 判据：页面 1 条（**按分支切片判**——第一版按"往后 900 字符"判，两次变异都没红：两个分支的代码互相掩护）
  + 变异 3/3 转红。活体：点好评 → 按钮变"取消好评"、`meta` 行数不变（3 → 3）、日志 +1 条事件。

## 演进（2026-10-23）：TUI `/feedback`——命令面补上，批阅现在有四条路

**起因**：`TODO.md` 的「结构化人工反馈事件」要求「新事件类型 + **一个 CLI 入口**」。事件、fold、HTTP 端点、
Web UI 的按钮都在（上面的呈现侧修正就是 Web 端实测出来的），**只有终端里没法批**——而本仓主界面是终端。
这一刀补的就是它，形态是 `/feedback <+|-|备注…>`。

**三条判断**（都是故意的，不是缺省走出来的）：

1. **评级的目标是「最后一条有正文的助手回复」**（`+`/`-`）：TUI 没有「选中某条消息」的通道，让用户手敲
   `seq` 等于先逼他翻日志。目标由壳挑，所以**回执必须点名 `seq N`**——不点名，用户无从确认批的是不是
   想批的那条。`readMessageIndex`（`/rewind` 锚点用的那份只读重放）就是挑目标的来源，不新开读入口。
2. **首 token 必须恰是 `+` 或 `-`** 才算评级：`+1`、`-_-` 一律当备注（session 级 `note`）。猜意图的代价是
   一条**记错评级**的元数据，而记错的元数据比没有更糟（下游统计会当真）。
3. **拒绝时一个字节不落**：空参数 ⇒ 用法；本会话还没有助手回复 ⇒ 明说「改成 `/feedback <备注>` 记在
   会话上」，不写半截事件。空日志（`/new` 之后还没说话）先补 `session/created` 再写——
   与 `/rename` `/model` `/compact` **同一条路子**（缺了它会得到「日志无 sessionId」这种假故障）。

**不做**（重估条件逐条给）：`--at <seq>` 指名某条（重估：用户真要点名，或出现「批完发现批错条」的现场）；
`/feedback show` 看历史（Web UI 的动作行已能看/撤回，终端里再摆一份 = 同一语义第二处呈现）；
命令面记 `category`（首版只给 `note`；分类在端点/UI 面已有出口，等真有「按类统计」的诉求再说）。

**判据**：`packages/cli/test/tui-feedback.test.ts` 9 条（纯函数 4：空参数/恰为 token 才评级/`+1` 当备注/回执
点名 seq 与「不进模型历史」；真写盘 5：末条回复的 `messageSeq`、session 级不带 `rating`/`messageSeq`、
无助手回复时**零落盘**、空参数零落盘、空日志先补 `created`）+ 真 pty e2e 1 条（装配层：说一句 →
`/feedback - 答得准` → 屏上回执含 `seq N`、盘上 `feedback/recorded` 一条且 `messageSeq` 指**最后**那条 →
空参数不落新事件）。

**变异 3/3 真红**：① 目标写成 `末条[0] - 2`（评错条）⇒ e2e 在 `messageSeq` 上红；② 评级分支失效
（`if (false && …)`）⇒ e2e 等不到「已记下差评」；③ 首**字符**而非整 token 判 `startsWith('+')`
⇒ `+1` 被当评级，纯函数判据当场红。

**如实记的边界**：命令走 dispatch 的排队（刀60：回合跑着时回车是排队）⇒ 不会与回合的 writer 并发写同一份
日志，因此不像 `/compact` 那样需要「压缩中」互斥；撤回（`feedback/retracted`）仍只有 Web UI 一个入口。
