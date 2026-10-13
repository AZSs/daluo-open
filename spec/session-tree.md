# 会话树 / 分支摘要（产品化）

> 状态：**accepted（实现与本文同批）**。路线图 ⑦ 产品壳与集成 —— `G9-17`（`TODO.md`）/ `H#29`
> （`.scratch/agent-gap-research/H-pi-wave-spica-vega.md:339-341`）。会话**生命周期**（rename / fork /
> archive）的契约在 `spec/session-lifecycle.md`，本文只加**树**与**分支摘要**两件，不重开辟面。

## Problem Statement

`forkSession`（`packages/core/src/session/lifecycle.ts:121`）已经把「本会话从哪分出来」写进出生记录
（`session/created.forkedFrom = { sessionId, file, seq }`，`event/schema.ts:37-47`；fold 投影在
`fold.ts:155-156`）。**但没有任何消费方把它当树读**——`forkedFrom` 唯一露面是 `server.ts:3618` 把入参原样
回吐给 HTTP 客户端。于是：

1. **看不见血缘**：`daluo ls` 只有一列平铺的会话，看不出「这个会话是从 `s-…` 的 seq N 分出来的」，
   更列不出「它分出了哪些子会话」。`forkedFrom` 是**写了没人读的死字段**。
2. **回退会丢上下文**（H#29 的原话）：从 seq N 分叉后，源在 N 之后走的那段（用户后来探索的**另一条路**）
   对新分支**完全不可见**。上游 pi 的解法是「**回退不是删除**」——把被放弃的那条路摘成一段摘要带进
   新分支（`BRANCH_SUMMARY_PREAMBLE`：「The user explored a different conversation branch before
   returning here.」）。

## 参考语义（逐条带出处）

| # | 语义 | 出处 |
|---|---|---|
| 1 | 会话是**追加式树**：每条 entry 有 `id` + `parentId`，「分支」= **移动 leaf 指针**，既有 entry 不删不改 | pi `packages/coding-agent/src/core/session-manager.ts:977-981`（class doc） |
| 2 | `getChildren(parentId)`：直接子项 | pi 同上 `:1417` |
| 3 | `getTree()`：整棵树的**防御性浅拷贝**；**孤儿**（父链断裂）**也当 root 返回**（不丢）；兄弟按 ts 排序 | pi 同上 `:1522` |
| 4 | `branch(branchFromId)`：**只移动 leaf 指针**，`leafId = branchFromId`；下一个 append 成为它的子 | pi 同上 `:1572` |
| 5 | `branchWithSummary(branchFromId, summary, details?, fromHook?, usage?)`：与 `branch` 同，但**额外 append 一条 `branch_summary` entry**（`parentId = branchFromId`，`fromId` = 原 leaf）——**摘要文本是入参**，生成是调用方的事 | pi 同上 `:1593` |
| 6 | 摘要生成器（与树/分支**分离**）：先算**最深公共祖先**收集被放弃路径 → 在 token 预算内选条目 → LLM 生成结构化摘要，前缀就是上面那句 preamble | pi `packages/agent/src/harness/compaction/branch-summarization.ts:87` / `:219` / `:184-187` |
| 7 | daluo 已有的分支原语 = **文件级 fork**（复制源前缀到**新文件** + 重写 sessionId + 出生记录），**不是** pi 的同文件 entry 级树 | daluo `spec/session-lifecycle.md` 决策 2 + `session/lifecycle.ts:121-176` |
| 8 | daluo 已有的「注入给模型的上下文」落法：`compaction/summary` 折成一条带 `[前文摘要]` 头的 **user 侧**消息 | daluo `session/fold.ts:416-428` |

## Solution

### 决策 1：会话树是**跨会话血缘树**，不是 pi 的**会话内 entry 级树**（如实记的有意不同）

daluo 的「分支」在 `spec/session-lifecycle.md` 决策 2 就已定成**文件级**（fork = 复制前缀 + 新文件 +
`forkedFrom` 出生记录），**不是** pi 的同文件 entry 树。本片**继承这个决定**，把**既有** `forkedFrom`
读成树——**不新增 entry 级 `parentId` / leaf 指针**。理由三条：

1. **不重造**：`forkedFrom` 已经**就是**父子边；树是读侧派生，**零契约变更**。
2. **不强扭**：给线性事件日志加 entry 级树＝改 `BaseEventSchema` + 每个写入方维护 leaf 指针，
   与已定的「fork = 新文件」冲突（同一件事会有两套模型）。
3. **够用**：用户级的「从哪来 / 分出了谁 / 有几条兄弟路」在**会话粒度**上就答完了（pi 的 entry 粒度
   是给「回到某条消息重写」用的，daluo 那个动作叫 `forkSession --at`，是**新会话**）。

新模块 `packages/core/src/session/tree.ts`（**纯函数，无 IO**——枚举会话仍是 `listSessions` 的事）：
- `interface SessionLineage { sessionId?: string; file: string; forkedFrom?: { sessionId: string; file: string; seq: number } }`
  （CLI 的 `SessionMeta` 结构上满足它 ⇒ 不必为树再造一份枚举）。
- `interface SessionTreeNode { sessionId?: string; file: string; forkedFrom?: {…}; children: SessionTreeNode[] }`
- `sessionTree(nodes): SessionTreeNode[]`：**roots** = 无 `forkedFrom`、**或** `forkedFrom.sessionId`
  **不在输入集合里**（**孤儿当 root，对齐参考 #3，不静默丢**）；其余挂到父下。**children 按 `file` 排序**
  （确定性重放；`file` = `s-<ts>.jsonl` ⇒ 字典序≈时间序）。
- `childrenOf(nodes, sessionId)`：直接子会话（同一条派生，不另写一套）。
- **环保护**：坏日志（手写/串写导致 A→B→A）**不许死循环**——建树用 `visited` 集，遇已访问的父边
  按孤儿处理（当 root），并**如实标注**（节点带 `cycle?: true`）。不 throw（同 `fold` 的「拒应用 + 记录」纪律）。

### 决策 2：分支摘要 = fork 时把**被放弃路径**带进新会话

- **契约**：新增事件 `session/branch-summary`（`ignorable` **不标**——它**参与 fold**，旧读者必须
  fail loud 而不是跳过；对齐「参与语义的事件不能标 ignorable」的既有规则）：

  | 字段 | 内容 |
  |---|---|
  | `summary` | 摘要正文（非空；空是写入方 bug，schema 层 fail loud） |
  | `abandoned` | `{ sessionId, file, fromSeq }`——被放弃路径的出处：**源会话** id / 文件名 / **从哪个 seq 之后开始**（= fork 的 `atSeq`） |

- **`forkSession` 新增可选 `branchSummary?: string`**（调用方给的摘要文本 —— **对齐参考 #5，摘要作入参**）。
  语义与触发条件：
  - **只在 `atSeq < lastSeq` 时才有「被放弃路径」**（源在该点之后还有内容）。`atSeq === lastSeq`
    （fork 整个会话）⇒ 没有可放弃的东西 ⇒ **不注入**（不是 bug，是语义上没有）。
  - 注入位置 = **复制前缀之后**（新会话的**最后一条**事件，seq = `atSeq + 1`），**不是**插在 seq 2。
    理由：源 `[2..atSeq]` 与源**逐条对齐**这条既有判据（`spec/session-lifecycle.md` 决策 2 判据①）
    因此**原样成立**（摘要只是尾部多一条），且语义对：摘要在「你要接着走之前」出现。
  - **缺省不注入 ⇒ 既有 fork 行为逐字不变**（老判据不受影响）。
- **摘要文本的生产者**：新导出 `branchSummaryText(events, atSeq): string`（**确定性**）——把源的
  `[atSeq+1..]` 渲染成可读文本（`message/user` 原句 + `message/assistant` 的 **text** 块 + 工具名清单，
  压空白、给上限）。没有内容 ⇒ `''`（调用方据此决定不传）。
  - **为什么是确定性渲染而不是本片内调 LLM**：① 参考 #5/#6 本来就把「生成」与「树/分支原语」**分开**；
    ② LLM 摘要要接线凭证/模型/预算三样，属另一个组件（本片 Out of Scope，见下）；
    ③ 确定性 ⇒ 可重放、可测（判据钉在**真被消费的那份文本**上）。
- **fold**：`session/branch-summary` ⇒ push 一条 `{ role: 'user', content: '[分支摘要] ' + summary, source: 'context' }`
  （与 `[前文摘要]` 对称，参考 #8）——**模型看得见**，这正是「新分支不失上下文」。

### 决策 3：产品面 = CLI 薄壳（HTTP 端点仍推迟）

- core 导出：
  - **策展面**（`index.ts`）只加**读侧派生**那一半 —— `sessionTree` / `childrenOf` + `SessionLineage` /
    `SessionTreeNode`（快照 **362 → 366**）。`branchSummaryText` 与 `forkSession` 的 `branchSummary` 选项
    留在**内部面**（`internal.ts`）——同 `renameSession` / `setArchived` 的既有档次：**动词**由 CLI 消费，
    策展面只放「能读出来什么」。
- CLI（`packages/cli/src/session.ts`，形态同既有子命令）：
  - `daluo session children <文件>`：列直接子会话。
  - `daluo session tree <文件>`：打印以该会话为根的子树（缩进）。
  - `daluo session fork <文件> [--at <seq>] [--summarize]`：`--summarize` 时用 `branchSummaryText`
    算源的被放弃路径文本并传入。**没有可放弃路径时不报错，明说「无被放弃路径，未注入摘要」**。
- `SessionMeta`（`packages/cli/src/ls.ts:12-33`）加 `forkedFrom?`（来自 `log.state.forkedFrom`）。
- **Web UI 表态**（`packages/server/src/ui/page.js` 的 `metaOf`）：新事件必须在渲染器**显式表态**
  （画成过程行 or 列进忽略行），否则落到兜底、把原始 `type` 印给用户看——这是既有覆盖门的硬要求
  （`packages/server/test/event-render-coverage.test.ts`）。本片**画**成一元数据行（同 `compaction/summary`
  那档）：`分支摘要：<源会话>（seq N 之后被放弃的路径）`——**带出处**（读者要能说出「哪份会话、哪一段之后」）。
  该文件被 `spec/token-meter.md:140` / `spec/provider-probe.md:116` 按行号引用 ⇒ 编辑取**零位移**
  （净 0 行，两处引用不动）。
- **HTTP 端点不在本片**（同 `spec/session-lifecycle.md` 决策 3 的既有结论：单做只能得到半截 API）。

## 边界（如实记）

- **树是读侧派生**：不落盘、不建索引。会话目录被改（删/改文件）⇒ 下一次派生的树跟着变。
- **孤儿当 root**：`forkedFrom.sessionId` 不在集合里（源已删/在另一个项目目录）⇒ 该会话当 root，
  **不静默丢**（对齐参考 #3）。这是特性不是缺陷——树只承诺「在**当前看到的**会话集合内」的血缘。
- **环**：正常路径造不出（每次 fork 铸新 id），只防手写/串写坏日志；遇到按孤儿处理并 `cycle: true`。
- **`branchSummaryText` 是压缩版**：长会话会被截断（末尾保留、头部省略并标注省略条数）——
  **不假装它是完整历史**（要完整就 `--resume` 那个源会话）。
- **不做自动摘要**：不会在 fork 时偷偷调 LLM（本片根本接不到 LLM）。`--summarize` 是**显式**选项，
  文本是**确定性渲染**（不是「智能摘要」），措辞在 CLI 输出里说清楚。

## Testing Decisions

判据钉在**真被消费的数据**上：真 `EventLog`（真落盘 + `restore`）/ 真 `forkSession` / CLI 真跑。
★ 标最关键的那几条。

- **会话树**（`core/test/session/tree.test.ts`）：
  - ★ 一棵三层树：root → 两个 fork 子 → 其中一个又有子；`children` 归位正确、按 `file` 排序。
  - ★ **孤儿当 root**：子会话的 `forkedFrom.sessionId` 不在集合里 ⇒ 它出现在 roots（不进任何父的 children）。
  - ★ **环不死循环**：A→B→A 的手写输入 ⇒ 返回（不挂），且带 `cycle` 标注。
  - ★ **排序不随输入顺序漂**：根与兄弟都按 `file`——**换个输入顺序，输出仍一样**（确定性重放；
    夹具若「输入序 == 排序序」则删排序抓不到，故专设此条）。
  - `childrenOf` 与 `sessionTree` 的 children **同一份**（同一条派生，不漂）。
  - 空输入 ⇒ 空数组；无 `forkedFrom` 的单一会话 ⇒ 一个 root、零子。
- **分支摘要**（`core/test/session/branch-summary.test.ts`）：
  - ★ `branchSummaryText(events, atSeq)` 只收 `[atSeq+1..]`，含 user 原句与 assistant text，**不含** `[1..atSeq]`。
  - ★ **真 fork 带摘要**：`forkSession({…, atSeq, branchSummary})` ⇒ 新会话**最后一条**是
    `session/branch-summary`（`abandoned.fromSeq === atSeq`），且 `[2..atSeq]` 仍与源**逐条对齐**（决策 2 判据① 不破）。
  - ★ **fold 出模型可见消息**：新会话 `state.messages` 末条是 `{ role:'user', source:'context' }` 且含
    `[分支摘要]`；`abandoned` 三字段在事件里可读（审计）。
  - ★ **`atSeq === lastSeq` ⇒ 不注入**（没有可放弃路径）；`--summarize` 却在无路径时给了文本 ⇒ 也不写
    事件（不给「整段 fork」硬安一个空摘要）。
  - **缺省不注入** ⇒ 既有 fork 判据（逐条对齐 / 身份 / 续 append）**全绿不动**（回归防线）。
  - schema：合法 fixture `parse` 通过；空 `summary` fail loud；`fromSeq` 非正 fail loud。
- **CLI**（`packages/cli/test/session.test.ts` 扩）：`children` / `tree` 打印正确（含缩进与血缘）；
  `fork --summarize` 后新会话日志里真有那条事件；`--summarize` 而源无被放弃路径 ⇒ 明确提示、exit 0。
- **Web UI 覆盖门**（`packages/server/test/event-render-coverage.test.ts` 扩）：★ 新事件
  `session/branch-summary` 在 `metaOf` 表态，且标签**带出处**（读 `abandoned.sessionId` / `abandoned.fromSeq`）
  ——覆盖门只查「字面量有无」，故单钉一条防「写成静态 `'分支摘要'` 也过门」（此洞由变异 M17 实测）。

## Out of Scope

- **LLM 生成的摘要**（参考 #6）：本片只做确定性渲染。要 LLM 走「注入 `summarize` 接缝」的独立一片
  （同 compaction 的 `enableLlmSummary` 双档形态）。
- **会话内 entry 级树 / leaf 指针**（参考 #1）：与 daluo 的「fork = 新文件」决策冲突，见决策 1。
- **HTTP 端点 / Web UI 的树视图**：同 `spec/session-lifecycle.md` 决策 3。
- **`branch_summary` 的 token 预算选条目**（参考 #6 的 `prepareBranchEntries`）：确定性渲染下不需要预算。

## 演进

- 若将来真有「回到某条消息**原地**重写」的产品需求 ⇒ 那时才评估 entry 级树；本片的派生函数
  （`sessionTree` 收 `SessionLineage[]`）形状不变，只是父边来源换成 entry 的 `parentId`。
- 若将来接 LLM 摘要 ⇒ `branchSummaryText` 升级为「有 `summarize` 走 LLM、无则确定性兜底」的双档，
  事件与 fold 面**一个字不用改**（摘要文本仍是入参）。

## 演进：「摘要到此」（`G3-15` 最后一格，2026-10-13）

上游（claude code / gemini 的 rewind 菜单）把「摘要」分**两个方向**，本仓此前只落了一边：

| 上游 | 本仓 | 落在哪 |
|---|---|---|
| **Summarize from here**（从这里往后摘成摘要带过来） | `daluo session fork <源> --at <seq> --summarize` —— 把**被放弃路径**（源在切割点之后那段）摘成摘要注入新会话 | 决策 2（早已落） |
| **Summarize up to here**（摘到这里，之后照旧） | **`daluo session summarize <源> --to <seq>`** —— 源 `[1..seq]` 摘成一条摘要、`[seq+1..]` **原样保留** | **本片** |

### 落法：复用既有事件，不新造类型

产物是**新会话**（源**逐字节不动**，同 fork 的纪律）：

```
session/created(1) + compaction/summary(2, keepMessages: 0) + 源 [upToSeq+1..]（逐条复制、重写 sessionId/seq）
```

- **为什么 `keepMessages: 0` 是对的**：压缩事件的投影是 `messages = [摘要] + 最近 keepMessages 条`；
  此刻新会话里**还没有任何消息** ⇒ `0` 恰好让投影「只有摘要」，随后复制过来的后段原文自然接在它后面
  —— 于是新会话的 fold 就是 **`[前文摘要] + 之后的原文`**，正是「摘要到此」要的形状。
- **前缀里的 tool-call 一并进 `shadowedToolCallIds`**：它们被摘要替代了，投影里就该清掉
  （与既有压缩同一套纪律）。`upToSeq` 必须是**回合边界**（前缀里每个调用都有结果）——否则
  「调用被清掉、结果却留在后段」会造出一个说不清的会话。
- **出处留在事件上**（`compaction/summary.summarizedSource`，可选字段 ⇒ 既有压缩零迁移）：
  那份新会话必须说得出「这段摘要是从哪份源的哪一段来的」。
- **摘要文本**用与「被放弃路径」**同一份渲染器**（`branch-summary.ts` 的 `renderPath`，只换区间与
  省略说明）——「什么算这段路上发生过的事」这件事只该有一个答案。空摘要（`--to` 太靠前）⇒ **拒**，
  不硬安一条空摘要。

### 边界（如实记）

- 摘要**仍是确定性渲染**（不是 LLM）：与决策 2 的取舍同款（要 LLM 摘要得接线凭证/模型/预算，
  属另一个组件；届时把文本换掉即可，事件与 fold 一个字不用改）。
- 截断时**保留末尾**并如实标注省略了多少字符（读者是**从那一点继续的人**，最近发生的更相关；
  与「被放弃路径」的取舍一致）。

### 判据与变异

判据落 `packages/core/test/session/summarize-upto.test.ts` 6 条 + `packages/cli/test/session.test.ts` 2 条：
新会话 fold = 摘要 + 后段原文（seq 从 1 连续、**源逐字节未变**）/ 摘要文本是**前缀**的确定性渲染
（含用户·助手·工具名，不含后段）/ 后段工具调用**配对保留**（`c2` 有结果、前缀 `c1` 被清）/
出处（`summarizedSource`）如实落事件 / 锚点在回合中间与越界 ⇒ 拒且**没造出新文件** / 前缀无可摘要内容 ⇒ 拒。

**变异（真跑，四条全红）**：**M1** 复制后段时不重写 `seq` ⇒ **3 红**（新会话 seq 不从 1 连续 ⇒ 读回即拒）；
**M2** `shadowedToolCallIds` 留空 ⇒ **1 红**；**M3** 去掉回合边界校验 ⇒ **1 红**；
**M4** 前缀区间取反 ⇒ **2 红**。
