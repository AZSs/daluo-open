# trajectory.md 的演进记录（2026-11 从 `spec/trajectory.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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
