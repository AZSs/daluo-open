# 轨迹（trajectory）：事件的派生投影

> 状态：**accepted（2026-09-15）**——契约、判据与**实现**同批落地（`session/trajectory.ts`）。
> 用户 2026-09-16 提出「轨迹这块也需要接入，看看是否可以使用插件，和 dsh 的方式一致」。
> 归属：`spec/web-desktop.md` 的对齐清单第 9 行（Trajectory 视图 + 记录检查器，**呈现**，
> dsh 证据 `packages/client/ui-trajectory/src/client/index.ts:77`）。

## Problem Statement

会话真相是事件日志，但**「这一轮都干了什么」今天要人肉读 JSONL**：
一轮里 assistant 说了什么、调了哪些工具、哪些被拒绝/批准、什么时候压缩了上下文、有没有入队/反馈——
这些信息都在事件里，**没有面向呈现的派生结构**。

dsh 有「轨迹视图」，机制是：`ui-trajectory` 是个**浏览器插件**
（自述 *Browser trajectory plugin contributing one entry to the conversation view*），
靠 `ctx.slots.inject('conversation.view', { id: 'trajectory', order: 10 })` +
`ctx.uiSession.provide({ hooks: ['trajectory'] })` 挂载；**派生发生在客户端**
（`trajectory-snapshot-builder.ts` 的入参全是 `dsh-client-ui-conversation/client` 的类型），
`loadOlder()` 做分页。

## Solution

### 决策 1：**派生在宿主侧**（纯函数），不是浏览器里的 builder

`packages/core/src/session/trajectory.ts`：`buildTrajectory(events) → Trajectory`——纯函数，
输入只有事件数组，输出是呈现导向的派生结构。

**为什么不在客户端派生**（这是「和 dsh 方式一致」这句里**不能一致**的那一半）：
dsh 的挂载机制（客户端插件 + Slot 组合 + `dsh.client` 声明）今天在我们这边**不存在**——它落在
`spec/web-desktop.md` 三态登记 §③ 第 3 条（送第三方浏览器代码进页面，2026-09-16 已拍板不做；理由与边界在那一节）。
**即使那条以后被拍成立，本片也仍应走在宿主侧**，因为宿主侧派生带来 dsh 那套给不了的两件事：
**可单测**、**UI/CLI/MCP 共用同一份**。
（2026-09-16 更正：原文把理由写成「dsh 的扩展模型是宿主侧技能+工具 ⇒ 硬对齐等于把 dsh 当基座」——
那半句是**现状描述**、且 `packages/cordis` 本就是 dsh 的 fork，拿它当禁令理由不成立。）

**能一致的那一半照搬**：①轨迹是**旁路派生投影、非第二真相**（dsh 的定位，也正是 daluo 的强项）；
②**分页加载**（dsh `loadOlder`）——daluo 已有 `GET /page`（M1-4）。

### 决策 2：**不新增真相**——派生结果不进日志、不写事件，且**可丢弃可重算**

与 `spec/derived-index.md`（SQLite 派生索引）同一条纪律：派生物是**可丢弃缓存**，
真相同样只有 JSONL 一份。故：

- `buildTrajectory` 是**纯函数**：不读时钟、不读磁盘、不写任何东西（同 `foldSession` 的确定性要求）。
- 判据用「**重算等价**」钉：切片拼接 = 全量、删掉重算 = 原值。
- 轨迹**不参与模型上下文**（`buildMessages` 看不见它）——它是呈现层的形状，不是模型可见面。

### 决策 3：分组口径 = **turn → step → cell**，每格**必须带 seq 定位**

- **turn**：从一个**真实 user 消息**起（`[system 纠正]` 那种 harness 注入不开新回合——与
  `extractTextRuns` 的既有判据同一口径，不另立一套）。
- **step**：一次 assistant 产物 + 它触发的工具调用/结果往返。
- **cell**：呈现的最小单位，且**每格只引用 seq**（`fromSeq`/`toSeq`），不复制事件正文——
  这样 UI 拿到格之后，用 seq 与 `/page`（按 seq 窗口取事件）对账，**不可能出现「轨迹与日志不一致」**
  （复制正文就会有两份可漂移的真相）。

cell 种类（**逐个对应已有事件**，不发明新数据）：`assistant-text`（`message/assistant` 的 text 块）、
`tool-call`（含 `tool/result` 的成败）、`user`（`message/user`）、`compaction`（`compaction/summary`）、
`ask`（`ask/requested|answered`，M2-12）、`inbox`（`inbox/*`，M2-11）、`feedback`（`feedback/*`，M2-10a）、
`goal`/`todo`（`goal/set`、`todo/update`）、`subagent`/`workflow`/`team`（`subagent/*`、`workflow/*`、`team/*`）、
`system`（`prompt/system`——这一轮真发出去的那份系统提示词）、`context`（`context/injected`——注入的上下文块）。

**为什么单独立一个投影而不塞进 `fold`**：`fold` 服务的是**模型上下文与完成门**（谁在跑、谁被阻塞）；
轨迹服务的是**呈现**（这一轮长什么样）。把呈现关切塞进 fold 会让完成门依赖呈现细节——
两个投影、各自可丢弃，是耦合最低的切法。

## Testing Decisions（实现时按此写）

1. **纯函数/确定性**：同一事件数组两次 `buildTrajectory` **深比较相等**；不改动输入。
2. **重算等价**（可丢弃）：①把事件按 turn 切片后分别 build 再拼接，与全量 build **等价**；
   ②「删掉派生结果重算」得到原值（没有隐藏状态）。
3. **分组正确性**：构造一笔**含工具调用/审批/入队/反馈/压缩/子代理**的会话，断言：
   turn 边界落在真实 user 消息上（`[system 纠正]` 不开新回合）；每个 cell 的 `fromSeq`/`toSeq`
   指向的事件类型与 cell 种类一致；工具调用 cell 关联到它的 `tool/result`。
4. **不新增真相**：输入只有事件数组（无磁盘/时钟依赖，用固定 `ts` 的事件构造）；
   运行前后日志文件字节不变（不写事件）。
5. **空/缺数据**：空数组 → 空轨迹；只有 `session/created` → 无 turn（不是 `[空 turn]`）。

**变异记录（已执行；断言式：命中恰好 1 次 + 还原核 md5 + 前后基线，3/3 全红）**：
① 纠正消息也开新回合 → 判据 3 的 turn 边界用例红；② **格子带上正文副本** → 判据 4 红（轨迹成了第二真相）；
③ 工具调用格不延展到结果（往返配对断掉）→ 判据 3 的 step 用例红。
（③ 原写作「切片拼接丢 step」，实测那条不易构造出判别样本，改记为此处的**往返配对**——如实记改动。）

**实现中由用例抓出的真 bug（记一笔）**：初版把元数据格路由进了**当前 step**（只要 step 开着），
于是它们既不在 `turn.cells` 里、也不延展 `turn.toSeq` ⇒ **切片重建与全量不等价**（判据 2 红）。
按本文口径修（step 只装「产物 + 往返」，元数据一律归 turn）后三条判据同时转绿。

## Out of Scope（本文不排，附理由）

1. ~~**视图本身**（轨迹页、虚拟滚动、跳转、时长条）：**M3**。~~ 2026-11-04 已落地第一版
   （模块 9：账本 + 四态导轨 + 检查器，见 `spec/web-ui.md`「模块 9」）——本 spec 仍然只管派生契约；
   视图里的虚拟滚动**还没做**（见那一节边界）。
2. **模型可读的 trace 工具**（dsh 的 `session_trace`/`session_event_trace`）：**不接**——
   dsh 自己**默认不发**（`.agents/notes/archived/feature/2026-07-24-model-facing-session-query-tools.zh.md`，
   隔壁笔记名即 `session-search-not-shipped-default`）；要接是另一个决定（影响模型可见面与 token 预算）。
3. **把轨迹落成事件/新日志**：**不做**——那就是第二真相（决策 2）。
4. **跨会话的轨迹聚合**：有真实诉求再说（现在加是空壳）。


## 演进（2026-11-04，用户拍板「dsh 请求行有 tokens，我们要补」）：请求行的事实 + 两种新格

背景：dsh 的轨迹账本每行有「请求 #N · 模型 · 用量 · 耗时」，我们的投影此前只有 `ts`/`durationMs`
（而且助手格的 `durationMs` 是「上一条事件 → 这条」的差，会把等工具的时间算进去）。用户 2026-11-04
明确要求补 tokens，故：

### 契约新增：`TrajectoryStep` 上的三个事实（**不是第二真相**）

| 字段 | 来源（逐字） | 规则 |
|---|---|---|
| `usage` | `message/assistant.usage` | **原样搬**：`promptTokens`/`completionTokens` 必有，`cachedTokens`/`reasoningTokens` **没回就不出现**（不补 0、不减缓存，减了就是第二份算法） |
| `model` | `message/assistant.model` | 观测到的产出者（不是会话设置）；没有该字段的老日志不出现 |
| `durationMs` | `message/assistant.durationMs` | **优先**用它（真实请求墙钟，不含工具执行）；老日志退回「上一条带 ts 的事件 → 这条 assistant」的差；两者都测不到就不出现 |

为什么挂在 **step** 而不是 cell：step = 一次 assistant 产物 = 一次请求的落点（与 dsh 的「请求行」同粒度）；
摊到每个文本格会让同一次请求的账在账本里重复好几遍。

### 助手格时长改口径

`assistant-text` 格的 `durationMs` 从「ts 差」改为 **`event.durationMs ?? ts 差`**。
理由：ts 差把「上一条事件到发请求之间」的等待也算进去了（实测：请求 3.9 s，ts 差 6 ms、37 ms 这种数字
在导轨上完全没有意义）；日志有实测值就用实测值，没有才退回旧口径。

### 两种新 kind

`prompt/system` → `system`（此前兜底 `event`）、`context/injected` → `context`（此前兜底 `event`）。
对齐 dsh 的 SYSTEM / CONTEXT 行；**不漏格纪律不变**（未分类事件仍兜底 `event`）。
行摘要也补了四处人话：`policy/profile` → 「用户切到权限档 danger-full」、`tool/batch` → 「并发批次 N 个调用」、
`context/report` → 「上下文水位 21,635 tok（窗口 100,000）」、`memory/extract` → 「记忆抽取：入账 N 条 / 拒绝 M 条」
（内部类型名对读者没信息量，字段缺了就不写对应片段）。

**判据**：`packages/core/test/session/trajectory.test.ts` 判据 6 共 8 条——用量原样搬（含「没回的字段不补 0」）、
老日志三键都不出现、step 字段集合被钉住（不许正文键）、无 durationMs 时退回 ts 差、system/context 各自成 kind、
权限档/批次摘要、遥测/记忆摘要、助手格优先取实测 durationMs。
`npx vitest run packages/core/test/session/trajectory.test.ts` 18/18。
