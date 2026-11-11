# token-meter.md 的演进记录（2026-11 从 `spec/token-meter.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **落地（2026-09-29）**：`9b71417`。**合并片** —— 同笔收口 `G1-50`（重放感知的 token / 上下文压力服务）
  与 `P1-28`（token 计量/计价 + `charsPerToken` 声明）：三条在 `TODO.md` 里是**同一件事的三条记录**
  （同一来源 `F§2B7`），本片只造**一份**实现。性质是**接线与定消费方** —— 锚定重放的两半此前已存在于
  `context-budget.ts:162`（来源分级锚点）与 `usage.ts`（`sumUsage` 累计），缺的是 ①单一快照
  ②「当前压力」口径 ③ UI 可见。
- **判据**：core `session/token-meter.test.ts` **19 条**（15 纯函数 + 4 读侧重构）、`llm/env.test.ts` **22 条**、
  `cli/test/provider-models.test.ts` **19 条**、server `test/token-meter.test.ts` **4 条**、
  `cli/test/usage.test.ts` **8 条**（5 → 8）；**变异 16 条全真红**（kill matrix + **0 号基线自检**，
  harness 与读数在 `.scratch/g7-20-2026-09-29/`）。
- **三处消费方接线**：`GET /tokens`（**排在校验表末尾** ⇒ `server.ts` 的 `file:line` 引用**零位移**）、
  `daluo usage` 的「当前压力」行、Web UI 上下文 chip（**分子优先实测、其次快照**，`~` 只在估算态）。
- ⚠️ **会话内 `npm run check` 的 9 条红已逐条定性**：7 条本机**嵌套 seatbelt** 环境项 + 1 条
  `server.test.ts` 的 **409→404 前置 race**（HEAD 基线同红同断言）+ 2 条负载/broker 项；同一工作树的
  独立全量 `npx vitest run` 为 `3581 passed | 7 skipped` / **0 failed**。

- **消费方修正（2026-10-19，`spec/tui.md` 刀50）**：TUI 状态栏的 `ctx` 一格长歪成 `318k/128k (249%)`
  ——它拿的是 `RunOutput.usage.promptTokens`，而那是 **`sumUsage`（本 run 所有请求的累加）**，
  不是「窗口现在占了多少」（正是上面 Problem Statement 里「没有产出者」那条的现场复发）。
  修法**不新增口径**：`run()` 现在把 `contextAnchorTokens(log.snapshot())` 作为 `contextTokens`
  透出去，消费方改吃它。「累计」与「水位」这两个数从此各有一个具名字段，不再靠调用方自觉。

---

# 演进（2026-10-22）：那一行读数在屏上说了两遍（`formatTokenMeasurement` 拆两半）

**现场（真 pty，118×37，`/cost` `/context` 两个面板都命中）**：

```
│   当前压力     当前压力 2429 tok（表层 481）· 来源 估算 · 读了 44 条事件        │
```

**根因不是排版而是「格式化函数的形状」**：`formatTokenMeasurement` 把标签（`当前压力 `）与正文拼成
一整行返回，而它有两个消费方——`daluo usage` 是**裸行**（前面没有 label，标签必须自带），TUI 的
`/cost` `/context` 是 `DialogItem` **表格行**（左列 `label` 已经写着「当前压力」）。两处都调同一版，
于是表格行里标签出现两次：一次在左列，一次在正文开头。这不是「谁忘了去掉」，是**一个函数承担了两种
版面职责**——只要它继续拼标签，任何新加的表格行消费方都会重犯。

**修法（`session/token-meter.ts`）**：拆成正文与带标签两半，**前缀只在一处拼**：

- `formatTokenMeasurementBody(m)` → `2429 tok（表层 481）· 来源 估算 · 读了 44 条事件`（无标签）；
- `formatTokenMeasurement(m)` → `` `当前压力 ${formatTokenMeasurementBody(m)}` ``（`daluo usage` 用）。

两个面板改吃正文版。判据钉的不是「两版文案现在恰好一样」，而是**同源**：`带标签 === '当前压力 ' + 正文`
且 `正文` 不自带标签（把前缀写进正文 ⇒ 红）。另一侧按**屏上那一行**（`label + describe`）数「当前压力」
出现次数 = 1——只看正文的话，把前缀挪回 label 一侧也照样绿。

**同一刀里的第二处（`/context` 的 note，`P1-29` 第二批留下的话）**：那句原本写

> 上面四项（阈值两笔扣减 / 保留条数 / 保留 token / 摘要来源）可在设置 `compaction.*` 里改…

两个毛病：①**数错了**——阈值那两笔扣减是**两个键**（`reserveOutputTokens` / `bufferTokens`），实际是
**五个键**，用户按「四项」去设置里找会以为漏了一个；②`compaction.*` 是通配，抄不进 `settings.json`。
改成从 `SETTING_COMPACTION_*` 常量拼出**五个真键名**，数量也由列表长度算（不手写）。判据拿
`设置项们`（`settings/settings-schema.ts` 的注册表）当尺子：多点名一个不存在的键 ⇒ 红，少点名一个真键
⇒ 红，数量写错 ⇒ 红。为此 `internal.ts` 多导出一个 `settings-schema.ts`（判据侧从内部门取注册表，
策展面不摊它）。

**顺带更正一句与实现不符的头注**：`usage-panel.ts` 原写「一轮都没跑过 ⇒ 不出现压力行（不写 0）」——
实现里只要那份快照读得出就会印，空会话的压力 = **静态 system + 工具定义的估算开销**（mock 这类没有
工具面的装配里恰好是 0）。「量到 0」与「没量到」在屏上是两句话：前者照印，后者整行不给（note 明说
「读不到」）。

**判据 3 条**（core 1 + cli 2，另加 1 条既有判据升级成注册表校准）、**变异 4/4 真红**：
①两个面板改回带标签版 ⇒ 1 红；②正文自己拼标签（消掉同源）⇒ 3 红；③键表少列 `keepTokens` ⇒ 1 红；
④键名手抄成 `compaction.llmSummaryV2` ⇒ 1 红。

---

# 演进（2026-10-14 第 107 批）：分项预算与前缀归因（`G1-36`/`G1-37`，只读核对）

两条都是「前缀里**哪一块**花了多少、超了**砍哪一块**」这一族（来源：spica `engine/prompt-budget.ts:9-11`、
Tianshu `prompt/prefix-budget.ts:1`）。本仓**不是没有**这两件事，而是**形状不同** —— 下面逐条写清
「已在的那一半」与「缺的那一半 + 触发条件」。
