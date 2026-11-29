# Compaction v1（长会话上下文裁剪）

> 状态：**accepted（已实现，typecheck 0 错 + compaction 4 用例全绿）**。chat 多轮后 LLM 上下文随历史增长会超限（foldToLlmMessages 喂全部历史）。compaction 折叠旧消息为摘要 + 保留最近窗口，**裁剪喂给 LLM 的消息**，让长会话可续。
> **核心定位澄清**：compaction 解决「LLM 上下文超限」，**不解决 fold 重放变慢**——事件日志真相完整，fold 仍全量重放（含被 compaction 遮蔽的旧行，见 Further Notes）。

## Problem Statement

chat 100 轮后，foldToLlmMessages 把 100 轮完整历史（含所有 tool result）喂给 LLM → 超 deepseek 上下文窗口。需要压缩：折叠旧轮为摘要、保留最近窗口，让 LLM 只看压缩后的会话（摘要 + 最近 N 轮），继续工作而不丢会话骨架。

## Solution

**compaction 事件入日志**（append-only 不变）：新增事件 `compaction/summary`，内含 `summary`（规则摘要文本）+ `keepMessages`（保留最近 N 条）+ `shadowedToolCallIds`（被摘要覆盖的 tool result）。fold 遇它：messages 替换为 [摘要消息] + 保留最近 N 条，清被遮蔽 toolCalls。foldToLlmMessages 喂压缩后消息 → 上下文裁剪。

### 领域语言

**compaction**：折叠旧会话历史为摘要的动作，产生一个 compaction/summary 事件。
_Avoid_: 物理截断日志文件（违背 append-only 真相不可变）。

**shadowed tool result**：被摘要覆盖的旧轮工具结果（fold 后从 toolCalls 清掉，不再回 LLM）。

## User Stories

1. 作为核心，我想达到阈值时触发 compaction append compaction/summary 事件，以便 LLM 上下文被裁剪。
2. 作为核心，我想 fold 遇 compaction 用摘要替换旧消息、保留最近窗口，以便 fold 态 messages 是压缩后形态。
3. 作为 agent，我想被压缩的旧轮工具结果不再喂 LLM，以便上下文不超限。
4. 作为用户，我想压缩后会话骨架仍在（摘要 + 最近轮），以便长任务能续。

## Implementation Decisions

### 1. compaction/summary 事件（契约加成员）

给 SessionEvent 契约加一个事件类型（遵循「契约只加不改」演进法则）：
```ts
// schema.ts SessionEvent union 加：
const CompactionSummarySchema = BaseEventSchema.extend({
  type: z.literal('compaction/summary'),
  summary: z.string(),           // 规则摘要文本
  keepMessages: z.number().int().nonnegative(),  // 保留最近 N 条原消息
  shadowedToolCallIds: z.array(z.string()),      // 被摘要覆盖的 tool result id
})
```
- **契约变更 → 先改 spec/session-event.md + schema 测试**（CLAUDE.md 红线：契约是石头）。

### 2. fold 处理 compaction/summary

fold.ts foldEvent 加 case：
- messages = [摘要消息] + 原 messages 保留最近 keepMessages 条。
- 摘要消息：`{ role: 'assistant', content: [{ type: 'text', text: '[前文摘要] ' + summary }] }`。
- toolCalls **按保留的 messages 重新推导**：只有还出现在保留消息里的 tool-call 存活，其余一律删（旧轮结果不再存在 → foldToLlmMessages 不回 LLM）。`shadowedToolCallIds` 是写入方**自报**的清单，投影**不依赖它**——漏列时信它就会留下一个模型已看不见的悬空调用，下一次 `closeInterruptedTurn` 会为它伪造一条 `tool/result`（见演进节「ghost tool-call」）。
- 摘要消息自身 append 时当作普通 assistant？——不，摘要消息是 fold 投影产物非事件（事件是 compaction/summary）。fold 生成摘要消息入 messages，但**不 append 对应 assistant 事件**（真相是 compaction/summary 事件）。

### 3. 触发——已实现（原语 + AgentRunner 自动接入）

`compactSession(log, { keepMessages, summary? })`（session/compaction.ts）：
- append compaction/summary 事件（含 `ruleSummary` 规则摘要 + keepMessages + `shadowedToolIds` 被遮蔽 toolCallIds）。
- `ruleSummary`：确定性规则摘要（role 前缀 + 文本截断 200 字），不依赖 LLM；`shadowedToolIds` 从将折叠消息的 tool-call 块提取。

**AgentRunner 自动接入（首个调用方）**：`AgentRunner.run` 接受可选 `autoCompact: { maxMessages, keepMessages }`——每轮结束消息数超 `maxMessages` 自动 `compactSession(log, { keepMessages })`。chat 传配置即长会话自愈（低阈值集成测试验证：3 轮后 messages 有界 + 日志含 compaction/summary）。不传则不 compact（不隐式改会话）。**（此「按消息数 run 末兜底」已被演进节「发送前 token 预算驱动」取代并删除——保留为 v1 历史记录。）**

### 4. to-llm 只喂压缩后消息

foldToLlmMessages 已消费 log.state.messages——compaction 后 messages 是摘要+保留窗口，自动裁剪。无需改 to-llm。

## Testing Decisions

- **测什么**：compaction 事件 fold 语义 + 触发。
- **好测试的样子**：①schema 加 compaction/summary 合法 parse；②fold 遇 compaction/summary → messages 变 [摘要]+保留 N、shadowed toolCalls 清空；③完整会话 compaction 后 foldToLlmMessages 只含摘要+保留轮（上下文裁剪）；④契约演进：既有事件 fixture 仍绿（加成员不改旧的）；⑤触发函数 append 正确事件。
- **在哪测**：`packages/core/test/session/event/schema.test.ts`（+compaction 事件）+ `packages/core/test/session/fold.test.ts`（+fold case）+ `packages/core/test/session/compaction.test.ts`（集成）。
- **seam 确认**：契约/fold/触发各测公共接口。

## Out of Scope

- **fold 重放加速**（compaction 不使 fold 跳行——真相完整，fold 全量重放；真加速需快照机制，违背逐行真相，未来另议）。
- LLM 摘要（规则摘要 v1，智能摘要后续——enableLlmSummary 选项已接）。
- 自动 context-overflow 触发 → **已接**（2026-09-09，见 scheduler.md 决策 3 演进：LLM context-length 400 → request-step 置 ctx.overflow 路由 detect-overflow → compact step 跑真 compactSession → 回归 request）。
- 物理日志截断/归档。

## Further Notes

- **compaction 后 fold 仍全量重放**（含被遮蔽旧行）——fold 态 messages 是压缩后形态，但 fold 过程重放了所有事件。这保证真相完整可审计，代价是 fold 不加速（LLM 上下文裁剪才是价值）。
- 摘要消息是 fold 投影产物，非事件——真相是 compaction/summary 事件，重放时 fold 再生成摘要消息。
- compaction 触发点：发送前 token 预算（request step，演进节）为常态自动触发；**context-overflow 400 恢复触发已接**（compact step，2026-09-09——见 scheduler.md 演进）；其他调用方可直接用 `compactSession` 原语。

## 演进（token 预算驱动 + LLM 摘要，commit 见 TODO）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进（token 自校准估算，commit 见 TODO）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：产品缺省压缩预算**五入口统一**（2026-09-14 真跑复核后）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：压缩后重注的**显式清单**（P0-2，2026-09-21）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：token 预算的**来源分级**（2026-09-21，G1-26）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：reclaim 闸——回收必须大于重建热前缀的成本（2026-09-21，G1-32）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：reclaim 闸的**裁决留痕**（2026-09-22，工作流② 自审后续 M6，`b502511`）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：拒绝后的**跨轮冷却**（2026-09-22，工作流② 自审后续「拒绝无跨轮冷却」，`8e83be9`）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：降级路径**主动披露**（2026-10-14，`TODO.md` 的 `G1-43`）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：保留窗口的 **token 预算**（2026-10-14，`G1-53`）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：压缩策略的**单一来源**（2026-10-15，红线③的机械化）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：规则摘要**取的是什么内容**（2026-10-21，`P1-31` 的「200 字符硬切」那半）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：摘要不再腰斩单条、也不再丢掉中段（2026-11-10，`G-2`）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：阈值公式里那两笔扣减的**产品出口**（2026-10-21，`P1-29` 的「阈值可配」那半）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：压缩边界给模型**一个坐标**（`P1-30` 的「尾巴可寻址」那半，2026-10-21）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：压缩旋钮的**设置面**（`P1-29` 第二批，2026-10-21）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：压缩前的**模型可见预警**（GitHub issue #2 后半，2026-10-22）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：设置面 **三个入口同源**（`P1-29` 收官，2026-10-23）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：折叠不再信自报清单，ghost tool-call 不再伪造结果（2026-11-13，issue #19）

> 这一节已迁出（2026-11）：正文见 `compaction-history.md`（同名小节）。

## 演进：分级回收——先裁旧巨型工具结果，够用就不摘要（`P0-4`，2026-11-19）

**问题**：长会话撑爆窗口的往往不是「话多」，而是**几条旧的巨型工具输出**（构建日志、grep 全量、
`du` 输出）。直接摘要要么调一次模型（钱 + 延迟），要么规则把细节压成 800 字（丢信息）——
而这类输出模型通常**只需要认出「这是哪次跑、结论在哪」**。

**做法**（若存 `agent/compact.py` 分级思路，按本仓事件模型重写）：

- 新事件 `compaction/prune`（见 `spec/session-event.md` 演进）：列出被裁的 `toolCallId` +
  `headChars/tailChars/originalChars`。**原文不动**——`tool/result` 事件仍完整；fold 把裁剪信息挂到
  `toolCalls.get(id).clipped`，`to-llm` 渲染时应用（头 + 尾 + 「已裁剪 N 字符」标记）。
- 实现落 `session/prune-tools.ts`（候选 + 一次裁剪尝试）、`session/fold-prune.ts`（投影应用）、
  `agent/to-llm.ts` 的 `clipToolResultText`。阈值是**符号**（`PRUNE_MIN_CHARS` / `PRUNE_HEAD_CHARS` /
  `PRUNE_TAIL_CHARS`），本 spec 不复述数值。
- **顺序**：`compactSession` 一进来先做一次裁剪尝试；**提交了就本轮不摘要**（调用方重建投影；
  若仍超阈值，下一轮进来时候选已空，自然走摘要）。
- **保护「当前这一步」**：候选排除**最近一条 assistant 消息**里的 tool-call —— 那批结果是模型正在用的，
  裁它会让它立刻重读、多一轮。
- **闸**：裁剪同样改历史头（炸热前缀缓存），所以复用 `reclaim-gate` 的地板；`force`（撞窗口 400 /
  溢出恢复）放行地板。与摘要不同，裁剪**零 LLM 成本**，因此拒绝时**不留裁决事件**——
  摘要那边的 `compaction/reclaim` 要承担跨轮冷却，混用会把冷却判据污染掉。
- **旧日志零迁移**：没有 `compaction/prune` 事件 ⇒ fold 不挂 `clipped` ⇒ 投影与改动前逐字一致。

**边界（如实记）**：
- 裁剪是**有损视图**：模型看到的是头尾，中间需要细节得自己重读文件/重跑命令。标记如实说「原文仍在
  会话日志里」——**不承诺本仓今天没有的检索能力**（`session_search` 尚不索引 tool result；
  让折叠区间可寻址是 `P0-5`）。
- 不等同于「保留窗口裁剪」：保留窗口里（最近一轮）的超长结果**不裁**，那是上游 `P1-e` 的事。
- 不按 token 精确裁剪：本仓无 tokenizer，按字符阈值裁（与重注附件的口径一致）。

**测试**：`test/session/compaction-prune.test.ts`（候选/保护/投影/重放/闸/force/与摘要先后）、
`test/agent/continue.test.ts`「分级回收先于摘要」真跑 request 路径（请求里已裁、无 summary 事件）、
`compaction.test.ts` 的 keepTokens E2E 改为「最近一轮巨结果 ⇒ 保留窗口压到 1 条」。

## 演进：自动压缩**缺省走 LLM 语义摘要**，规则摘要退为降级（`P0-3`，2026-11-19）

> 本节**取代**上文 v1 的「规则摘要」缺省口径（正文保留作历史语义：`ruleSummary` 仍是降级路径与
> `/compact` 之外的兜底之一，但不再是产品缺省）。

**问题**：规则摘要只是「role 前缀 + 800 字截断」。压缩后模型读不懂自己被压掉了什么——长任务里表现为
反复重读同一批文件、丢任务书。若存的自动压缩**默认就走 LLM 语义摘要**（`RuoCun
src/ruocun/agent/context_runtime.py` 的 `_summarize`），规则截断只作降级。

**改判依据（三条，缺一不可）**：
1. **质量**：语义摘要能保留「在做什么 / 卡在哪 / 结论是什么」，规则截断只有头尾字面；
2. **成本可见**：摘要那次调用的账**已经记账**（`compaction/summary.usage` + `model` →
   `daluo usage` 的旁路口径，2026-10-31），不再是「用户看不见的调用」；
3. **频率有上界**：自动压缩每请求最多 `MAX_COMPACTIONS` 次，且 reclaim 闸（回收 < 地板不提交）+
   跨轮冷却共同限流——不是「每轮无条件多打一次」。

**做法**：
- `sessionCompactBudget().enableLlmSummary` 缺省 **`true`**（`DALUO_SESSION_LLM_SUMMARY` 不设 = 开；
  设置项 `compaction.llmSummary` 缺省 `on`）。显式 `=0` / 设置 `off` ⇒ 退回规则摘要（逐轮压缩想省
  那次调用的部署）。
- 摘要请求**复用暖前缀**：与主请求逐字节相同的 messages + tools、`toolChoice: 'none'`、
  尾部追加 `SUMMARY_INSTRUCTION`（既有实现，本节不改）。
- **降级路径（保持原样且必须出声）**：摘要回调抛错 / 返回空 / 剩余窗口放不下（`maxTokens === 0`）
  ⇒ `summarySource: 'rule-degraded'` + `warnSummaryDegraded` 的 `[压缩] 摘要降级：…`。
  摘要绝不能成为会话的新故障点。
- **零迁移**：旧日志里 `summarySource` 为 `rule` 的事件照常重放；折叠语义与事件字段不变
  （只是缺省值变了）。

**边界（如实记）**：
- 「LLM 摘要质量更好」是**设计判断**，不是本仓的量化结论——没有可复现的摘要质量评测
  （`spec/context-recall-benchmark.md` 的 G-2 仍开着）。
- 摘要**不设 max_tokens**（既有决策：截断会把它逼回规则摘要）；接近窗口时按剩余预算夹紧，
  放不下就降级。
- 手动 `/compact` 不受本旋钮管（它一直走 LLM）。

**测试**：`test/session/context-budget.test.ts`（缺省开 / `=0` 退开 / 非法值 fail loud）、
`test/agent/continue.test.ts`「摘要来源跟着产品旋钮走」真跑两遍（缺省 `llm`、`=0` ⇒ `rule`）、
`test/session/compaction-summary-source.test.ts`（`llm`/`rule`/`rule-degraded` 三档）、
`cli/test/session-setup.test.ts` + `serve`/`mcp-agent`/`compact-settings`（各入口缺省值逐字段钉住）。

## 演进：折叠/裁剪后的**可执行回查**（`P0-5`，2026-11-19）

`P0-4` 的裁剪标记与压缩边界行此前只说「原文还在日志里」。`P0-5` 把这句话变成**可执行**的两步：

1. `session_search` 的检索面包含 **tool/result 正文**（此前只有 user/assistant 文本）——被折叠的工具输出
   能按关键词命中，命中给出 `file#seq`；
2. 新增 `session_read` 工具按**同一个 seq** 读回原始事件（逐字节来自日志）。

两个标记的文案随之更新（`summary-mark.ts` 的 `foldedNote`、`agent/to-llm.ts` 的 `clipToolResultText`）。
细节与安全边界见 `spec/session-search.md` 的演进节；本 spec 只登记「压缩/裁剪的承诺现在是可兑现的」。

## 演进：压缩阈值纳入静态 system + 工具面开销（`P1-d`，2026-11-19）

**缺陷对象**：`contextThresholdTokens` 的判据此前只比「历史」（`measureContextTokens` 的 `tokens`，
不含静态 system 与工具定义）。但**窗口是模型的窗口**——静态 system（几 k）与工具定义（可达 30k）
同样吃它。于是工具面 30k + 历史 70k 时：历史没超阈值（95k = 窗口 128k − 预留 20k − buffer 13k），
整请求却已 100k+ ⇒ 压缩不触发，只能等 provider 返回 context-length 400 再走 overflow 自愈——
而那次失败请求已经白付，且恢复路径的保留窗口更粗。

**做法**：
- `ContextAccount` 增两个字段：`overheadTokens`（静态 system + 工具定义的估算，与历史同一估算器）
  与 `promptTokens`（= `tokens + overheadTokens`，**整请求估算**）。
- `request-step` 的**压缩触发**与**临界预警**都改比 `promptTokens`（`tokens` 仍是历史口径，
  `context/report.historyTokens` 照旧——issue #43 的两把尺子不受影响）。
- 估算来源分工不变：provider 锚点仍用来估「锚点之后的历史增量」，只是最后把开销估算加回去再比阈值。

**代价（明说）**：工具面大的会话会更早、更频繁地触发压缩（阈值里被静态开销吃掉一段）；reclaim 闸
（回收必须大于重建成本）与跨轮冷却继续兜底——早压不等于乱压。极端小窗口（阈值 < 静态开销）会每轮
都尝试压缩，这是配置问题：阈值应按「模型窗口 − 预留 − buffer」设置，静态开销本来就在窗口内。

**测试**：`context-budget.test.ts`（`promptTokens = tokens + overheadTokens`；开销变大只推高
`promptTokens`，`tokens` 不动）；`agent/compact-overhead.test.ts` 三例（大 coreSystem 把历史推过阈值 ⇒
真压缩；同一历史 + 小开销 ⇒ 不压缩；**大工具 schema** 同样推过阈值 ⇒ 压缩）；`prefix-cache.test.ts`
的阈值算式按新口径重定（窗口保持足够大以承载摘要那次暖前缀调用）。

## 演进：保留窗口里的超长 tool result 也裁（`P1-e`，2026-11-19）

**缺陷对象**：`P0-4` 的裁剪**保护「最近一条 assistant 消息里的调用」**（当前这一步要完整）——于是压缩后的
**保留窗口**里常常正躺着一条 40k 的 `read_file`/构建日志：摘要压完，投影仍然巨大（`保留条数` 的
「单条就超预算时保留的就是它」会把它原样留下）。`keepTokens` 只能把它挡在**窗口外**（进摘要，丢细节），
挡不住「它就是窗口」。

**做法**（`prune-tools.ts` + `compaction.ts` 的两阶段）：
- `pruneCandidates(log, { protectLatest })`：缺省 `true`（P0-4 语义不变）；`false` 时**连最近一条
  assistant 的调用一起进候选**。
- `compactSession` 里：第一阶段照旧（保护当前这一步）；**没提交**就再来一轮 `protectLatest:false`
  ——「保留窗口里的超长结果」裁成**头 4k + 尾 1k + 可回查标记**。`tool-call` / `tool/result` 的配对
  不变 ⇒ 请求协议自证仍过；细节仍可按 seq 回查（`session_read`，`P0-5`）。
- 同一条纪律：**够用就不摘要**（零 LLM 成本的裁剪优先）；reclaim 闸照旧（回收不够不提交，一个事件都不写）。

**为什么敢裁「当前这一步」**：模型此刻需要的是「这条结果是哪次跑、结论/报错在哪」，这正是头尾能给到的；
真要看全文有 `session_read`。代价是**多一次工具调用**（读回细节），收益是整条历史不再被一条输出顶满。

**测试**：`test/session/compaction-prune.test.ts`——`protectLatest:false` 时才进候选（默认仍保护）；
40k 结果在「当前这一步」⇒ `compactSession` 第二阶段提交、**投影降 ≥30k 字符**、`summarize` 零调用、
标记在场、tool 消息仍与 tool-call 配对；真跑一轮（`AgentRunner`）⇒ 请求协议自证通过且 `context/report`
存在（证明真发出去了）。`compaction.test.ts` 的 G1-53 E2E 改用 **8k（< PRUNE_MIN_CHARS 8192）** 的大结果，
让它继续只测 keepTokens 的窗口逻辑（否则会被 P1-e 先裁掉）。

## 演进：重注也要过读权限（issue #51，2026-11-19）

**问题**：压缩时把「最近碰过的文件」正文重新注入摘要——但这条链路 ①从日志里的 assistant `tool-call`
取路径、**不与 `tool/result` 对账**（被 policy 拒绝的调用同样被收集），②直接 `readFile` **不经过
policy/file-gate**。后果：一次被拒绝的 `read_file ~/.ssh/id_rsa`、或工作区外文件，会在下一次压缩时被读进
摘要并进入上下文——**读权限在压缩路径上被降级成无**，且用户看不到那次读。

**做法**（两层都收紧）：
- `recentTouchedPaths`：只收**成功结果**的调用——`tool/result` 输出被 `isDeniedToolResult` 判为拒绝、
  或带 `{error}` 的结果都不算「碰过这个文件」（执行失败/被拒的路径不会因为调用过就进重注）。
- `buildCompactionAttachments(paths, cwd?)`：按**可及根**再判一次——相对路径按 `cwd` 解析后必须
  `isWithinDir(cwd, 绝对)` 才读；`cwd` 缺省 = **不重注**（fail-closed，压缩路径不许当绕过读权限的第二条路）。
  调用方从 `ctx.workspace.cwd` 给（与 policy 的边界同源）；跳过的路径照旧进 `skipped` 记账（「未重注」）。

**边界（如实记）**：可及根只用 `cwd`，**不带** `readOnlyRoots`（技能目录）——重注技能目录正文属缺失能力
（收紧方向），真需要时再把根清单注入 `CompactOptions`；`ctx.workspace.cwd` 是**会话起点根**（权限边界），
不是会话内切换后的当前目录——与 policy 的边界口径一致，不随切目录放宽。

**测试**：`compaction.test.ts`（被 policy 拒绝的 read_file 不进清单；`{error}` 结果不进清单；
工作区外路径不进 attachments 且如实记「未重注」；对照：工作区内成功读过的文件仍照旧重注）。

## 演进：折叠边界给出**被折叠事件的 seq 区间**（`V-01`，2026-11-29）

**问题**：`P0-5` 起 `session_read` 已能按 `from_seq`/`to_seq` 读回原始事件，`foldedNote` 也已说「折叠了 N 条、
原文在日志里、先检索再按 seq 读回」。但摘要**不给区间**——模型得先 `session_search` 猜一个关键词命中，
才拿到 `file#seq` 再回读；忘了当时关键词时这一跳可能走不通。`P0-5` 只补了「回读」，没补「读哪一段」。

**做法**（纯派生：不改 `SessionEvent` schema、不新增事件/存储）：
1. **投影消息带来源事件 seq**（`FoldedUserMessage.seq` / `FoldedAssistantMessage.seq`，可选）。四类消息投影
   （`message/user` / `context/injected` / `message/assistant` / `session/branch-summary`）都从 `event.seq` 赋值；
   摘要消息自身取 `compaction/summary` 的 `event.seq`——它是这条投影消息的真相来源事件。
2. `foldEvent` 的 `compaction/summary` 分支：既有 `折叠条数` 之外再算**折叠区间**，交给
   `foldedNote(N, {from,to})` 渲染 `seq a..b`，并直指 `session_read` 的 `from_seq=a / to_seq=b`：
   - **左界 `from`** = 被折消息来源 seq 的**最小值**（这批对话在日志里最早出现的位置；跨层时能把
     上一层保留窗口一并覆盖）。
   - **右界 `to`** = **保留窗口第一条消息的 seq − 1**（折叠段在日志里延伸保留窗口之前）；`keepMessages = 0`
     时取**本次 `compaction/summary` 事件 seq − 1**。**不取"被折消息的最大 seq"**：被折前缀最后一条若是
     assistant tool-call，它那条 `tool/result` 的 seq 比消息大一条、却同样被 `toolCalls.delete` 掉——
     只看消息 max 会把这条被折的工具结果漏在区间外（`session_read` 读不到它）。
   - 两个边界都覆盖折叠段里夹着的 `tool/result` / 元数据事件；`to` 与"被折消息 max"取大值，保证
     跨层时被折的摘要事件本身不漏。
   - 摘要里不承诺「一次读完」：`session_read` 有单次上限，note 措辞改为「超出按返回的续读点分页继续」。
3. `foldedNote` 保留**不带区间**的降级措辞（任一被折消息缺 seq，例如 SDK 手搓的投影）——宁可不给坐标，
   也不给错坐标。

**为什么不另存一个并行 `number[]`/新状态字段**：`compactSession` 的 reclaim 估算是**在 fold 态的浅拷贝上
干跑 `foldEvent`**（`compaction.ts` 的 `干跑态`）。并行数组在浅拷贝里共享引用，需要每个拷贝点记得同步、
否则「真 fold」与「干跑 fold」会算出不同区间；把 seq 挂在消息对象上则跟着消息一起被拷贝/替换，没有对齐不变式。
代价是投影消息多一个可选字段（非事件契约）。

**为什么区间不会串**：每次压缩只对**当时投影的被折前缀**算 min/max，保留窗口（后缀）不在其中；多次压缩时
上一条摘要消息带的是**它自己那条 `compaction/summary` 的 seq**，下一层折到它时，区间自然从上一层保留窗口的
起点接上（两层实测 `2..9` → `10..17`）——各层各算各的，不把别层的边界搬进来。
**为什么老日志零迁移**：输入只有已落盘事件的 `seq` 与既有 `keepMessages`，重放同一份日志得到同一区间；
没有新字段、没有新事件、没有派生存储（`spec/no-second-truth.md` 的不变量不变）。

**判据**（`packages/core/test/session/compaction-recall.test.ts`）：
- [AC-1] 真压缩后摘要含 `seq a..b`，且等于被折叠消息的事件范围（保留窗口的 seq 在区间外）。
- [AC-2] 按该 `from_seq`/`to_seq` 用 `session_read` 读回的事件与日志真相深比较相等（原文逐字节相同）。
- [AC-3] 连压两层：每层边界各给自己那一段（第一层 `2..9`、第二层 `10..17`），互不包含；折到第一层边界
  重放时仍读出第一层区间。
- [AC-4] 日志只经磁盘重放（`EventLog.restore`）后区间不变；在重放态上再压一层，区间仍正确。
- [AC-5] 被折前缀末条是 assistant tool-call 时，它那条 `tool/result` 也在区间内（否则被删了却读不到），
  按区间 `session_read` 能读回该事件。
- [AC-6] 被折前缀含 `context/injected` 块时区间仍正确（该块也带来源 seq）。
- [AC-7] 被折前缀含 `session/branch-summary` 消息时区间仍正确（该消息也带来源 seq）。
- [AC-8] 刚压完紧接再压（不追加消息）：被折的摘要消息自身 seq 取自 `compaction/summary` 事件；
  跨层区间仍包含该摘要事件（`6..8`）。
- [AC-9] `keepMessages = 0`（全折叠）时右界落到摘要事件前一条，夹着的元数据事件也在区间内。
- [AC-10] 投影消息缺 seq（SDK 手搓）⇒ 走降级措辞，不输出 `seq a..b` 或 `from_seq`。

**边界（如实记）**：
- 区间是**连续 seq 跨度**：跨度内夹着的 `tool/result`／元数据事件也在其中（同一段日志的一部分，按区间读回
  无害；被折轮次的工具结果正是靠右界=保留窗口前一条才不漏）。跨层再压时还有一个已知的超集：上一条摘要消息带的是 `compaction/summary` 的 seq（较新），而它折掉的
  前一层保留消息 seq 更早——若紧接着再压且保留窗口夹在两者之间，仍**可见**的那条消息会落在区间内
  （实测：`[摘要 seq8, 消息 seq6]` 折掉、保留 `seq7` ⇒ 区间 `6..8`，`seq7` 可见却在内）。单区间无法
  既包含 6 与 8 又排除 7；按 `from_seq..to_seq` 读回是**无害超集**，端点始终是被折消息的真实 seq。
  自动压缩（总有新消息追加在摘要之后）不会碰到这条；只有「刚压完立刻再压」这类手动连压才可能。
- 区间指「**本次压缩**折掉的那批」。历史各层的边界行会随旧摘要正文被 `ruleSummary` 的 `剥掉折叠边界` 剥掉
  （既有设计：噪音不逐层累积）——所以连压多次后，可见区间是最近一层的；更早的原文仍走
  `session_search` + `session_read` 回查。
