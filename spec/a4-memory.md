# A4 跨会话项目记忆

> 状态：**accepted（实现验证 2026-09-09）**。roadmap 阶段 A A4——agent 记住项目结构/约定，跨会话复用。锚点：不是聊天历史（EventLog 已有），是**显式项目知识记忆**。
> 完成判据：新会话能引用旧会话总结的项目约定/知识。自审：记忆真持久化可检索（非聊天历史重放）。

## Problem Statement

agent 每次 `daluo chat`/`daluo run` 都是独立 session（独立 EventLog），进程重启后模型对项目零记忆——同一项目反复被告知同一约定（测试命令、代码惯例、目录说明）。需要**跨会话的项目级记忆**：agent 在会话里获知的稳定项目知识显式持久化，后续新会话能检索复用。锚点语义（sirius memory 工具）：记住项目结构/约定，跨会话复用。

## 与三原则的关系（关键约束）

- 原则①「会话真相=事件日志，禁止日志外另存真相快照」。项目记忆跨会话 → 必须持久 → 不是「进程内可丢弃」豁免。
- **本项目记忆 = 项目级 append-only 事件日志（memory log）的 fold 投影**——不是会话日志（会话日志有 sessionId 概念，跨会话检索会扫全部 sessions/），是独立的项目级事件日志。它同样是「JSONL append-only 唯一真相 + fold 推导」，是原则①对**项目域状态**的自洽延伸，不违反红线。
- [红线] 禁止为记忆另存真相快照（如 SQLite/内存表当真相）——memory log 之外无第二真相。
- 记忆事件契约**独立于 SessionEvent**（不塞进会话契约 union——项目级语义与会话真相分离；会话契约防线不动）。

## Solution

**最小落地**（非大架构）：
1. **项目 memory log**：`<项目根>/.daluo/memory.jsonl`（项目根 = git canonical 根，见「演进：项目记忆按 git common dir 归集」）（append-only JSONL，版本头同 storage 层）→ fold 成 `Map<key, latest>`（项目知识键值，同 key 覆盖更新，全历史事件可审计可重放）。
2. **两个工具**：
   - `remember(key, content)`：append `memory/write` → 持久化项目约定。
   - `recall(query)`：fold memory log → 匹配 key/content → 返回相关条目（新会话开头检索复用）。
3. **工具即决策**：agent 自主决定何时 remember（获知稳定约定）/recall（新会话先检索）——无需专门决策点。

### 领域语言

**项目记忆（project memory）**：项目级 append-only 事件日志（memory log）的 fold 投影，key→latest content 键值——跨会话共享的显式项目知识。
**约定（convention）**：一条记忆，如测试命令 / 目录说明 / 代码惯例。
_Avoid_: 记忆 = 聊天历史重放（那是 EventLog 已有能力）；记忆存进程内存当真相（进程死即失 + 违反原则①）。

## User Stories

1. 作为 agent，我想在会话里获知「测试命令是 npm test」后调 remember 持久化，以便跨会话复用。
2. 作为新会话的 agent，我想在开工前调 recall 检索项目既有约定，以便不重新打探。
3. 作为核心，我想记忆存项目级 append-only JSONL（memory log）且 fold 推导，以便符合原则①、可审计可重放。
4. 作为用户，我想重启 daluo chat 后 agent 仍记得上一会话总结的约定，以便不重复沟通。

## Implementation Decisions（敲定）

### 1. MemoryEvent 契约（独立，演进法则加入 MemoryEvent union）

```ts
// src/memory/memory.ts（独立于 session/event/schema.ts）
memory/write: { seq, ts, key, content }   // key: 语义键（如 'test-cmd'）；content: 约定正文
```
- 无 sessionId（项目级）；seq 单调；runtime zod 校验（`key`/`content` min(1) 非空）。
- v1 单事件类型 memory/write（forget/update 后续）。
- **演进防线说明**：单成员 zod discriminated union 的 infer 是单对象类型（非真 union），fold 的 `never` 收窄不可用——fold 以「非 memory/write → throw fail loud」兜底，防线靠契约 parse 测试 + 未来加事件时 fold 需补分支。

### 2. MemoryLog：append-only JSONL + fold + 串行 remember + recall

- `src/memory/memory.ts`：版本头（复用 `DALUO_FORMAT_VERSION`）+ append/load（IO 独立于 SessionEvent storage——记忆事件 schema 独立）；restore 全量重放 fold。
- `remember({key, content})`：**seq 自动递增**（调用方不手算）——内部 zod 校验脏事件先拒（未落盘）→ 先落盘 fsync → 增量 fold `map.set(key, latest)`。
- **串行 append**：executeCall 并行跑多个工具（两个 remember 并行）会并发算 seq 撞车——`remember` 用 promise chain 串行化（同 A3 makeAnnotator 模式）；**并发安全边界 = 同 file 共享同一 MemoryLog 实例**（装配方保证：CLI/测试建单例传工具工厂）。
- `recall(query)`：key 或 content 含 query（大小写不敏感）→ 命中 facts 按 seq 稳定序。
- fold → `MemoryState.facts: Map<key, MemoryFact>`（facts 是 key→latest，`emptyMemory()` 起步、确定性纯函数、restore 等价测试）。

### 3. remember/recall 工具（工厂注入 MemoryLog）

`src/agent/tools/memory.ts`：`rememberTool(store)` / `recallTool(store)`（两 Tool，工厂注入 store）。
- remember 缺参/空 content → error result；成功 output `已记住：<key>`。
- recall 无命中 output `无相关记忆`；命中 output 每行 `- <key>: <content>`。

### 4. 装配

- CLI（run/chat）：`projectMemoryFile(cwd)` = `<项目根>/.daluo/memory.jsonl`（cli-shared helper）；`MemoryLog.restore` 建单例；tools = `[...daluoTools, rememberTool(store), recallTool(store)]`。chat 循环复用同一 tools 数组 → MemoryLog 单例跨轮。
- **request-step 指引拼接**：tools 含 remember/recall 时 `AGENT_SYSTEM_PROMPT` 追加 `MEMORY_PROMPT`（「新会话开工前先 recall 复用旧知识；获知稳定约定用 remember 持久化」）——真冒烟依赖 agent 自主 remember/recall，行为基线引导（A2 教训防糊弄）。

### 5. 跨会话判据的达成

memory log 在 `<cwd>/.daluo/`（项目级，跨所有 sessions）——会话1 remember 后，会话2（不同 logFile + 新 `MemoryLog.restore`，模拟进程重启）restore 同一 memory log → recall 可见。

## Testing Decisions

- **测什么**：MemoryLog append/fold/recall + 跨会话复用 + 工具 + 指引。
- **在哪测**：
  - `packages/core/test/memory/memory.test.ts`（9 用例）：MemoryEvent parse + 缺 content fail loud；remember 落盘 seq 自动递增（JSONL + 版本头 + append-only）；同 key 覆盖 latest + 历史保留；restore 全量重放同态；脏 remember 拒且不落盘（seq 不跳）；**并发 remember 同实例 seq 串行连续不撞**；recall 匹配（key/content 大小写不敏感 / 无匹配空）；fold 确定性。
  - `packages/core/test/agent/memory-tools.test.ts`（4 用例）：remember 写入 + recall 检索；空 content error；无匹配；**跨会话 E2E（mock LLM）**——会话 A remember 约定 → 会话 B（新 logFile + 新 restore 同 memory.jsonl）mock 调 recall → 决定性断言会话 B 的 tool/result 真实含会话 A 写入的 `- test-cmd: npm test`；会话 B 首请求 system 含记忆指引段（`sequencedLlm` memoryPrompt 断言）。
  - `packages/core/test/memory/memory.smoke.test.ts`（skipIf !DALUO_LLM_API_KEY）：会话1（真 LLM）remember smoke-cmd → 进程重启模拟（新 restore）→ 会话2 recall 引用，reply 含 SMOKE_PROBE_VALUE。
- **seam 确认**：MemoryLog remember/recall 公共接口 + 工具工厂注入 store + 跨会话共用同一 memory 文件。

## Out of Scope

- 记忆自动总结（会话结束把关键信息自动落记忆——v1 agent 自主 remember）。
- forget/update 语义（v1 同 key 覆盖即 update；删除后续）。
- 检索升级（embedding/向量/模糊——v1 子串匹配够过判据；**常驻索引不算检索升级**：它只把 key
  列出来让模型自己判断，不做任何匹配，见下方演进节）。
- 记忆作用域分层（项目/全局——v1 项目级 `<项目根>/.daluo/memory.jsonl`（同一仓库的 worktree 共用））。
- 记忆版本迁移。

## Further Notes

- **与 A3 衔接**：subagent/report 结果经主会话积累——主代理可从中提炼约定 remember（A4 的候选知识来源），v1 不做自动提炼。
- 防糊弄：mock E2E 证明「新会话（新 logFile + 新 restore）recall 到旧会话 remember 的内容」——非同会话内存，是跨会话持久记忆。
- 契约演进防线：MemoryEvent 独立，SessionEvent union 不动——会话契约既有测试全保。

## 演进路径：完整对齐记忆体系（codex + dsh + claudecode + sirius）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进（Phase 1：type 四类 + 有效性窗口，commit 见 TODO）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进（Phase 1.5：失效**写入口**——「invalidate-don't-delete」的另外半边，2026-09-21）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进（Phase 2：scope 三级，commit 见 TODO）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进（Phase 3：检索打分 + drift + citation，commit 见 TODO）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进（Phase 4/5：提取判据 + secret 脱敏，commit 见 TODO）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进（recall 相关性排序 + 预算滤噪，commit 见 TODO）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进（召回增强：词元/中文 bigram 重叠，commit 见 TODO）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进：溯源即准入（2026-09-21，G4-19 / H#7、H§2.4#1）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进：知识准入闸（essence gate，2026-09-21，G4-01 / E§2#8）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进：记忆是**可授权对象**且**可撤销**（2026-09-21，G4-04 后半 / A§3.2）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进（2026-10-14 第 109 批）：记忆治理四条的逐条核对（`G4-05`/`G4-06`/`G4-16`/`G4-21`）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进（2026-10-14 第 110 批）：召回栈 / 卫生 / 可核对 —— 十五条（`G4-07`…`G4-26`）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进（2026-10-14 第 111 批）：取代链完整性（`G4-37` 真改动）+ ③ 收尾十八条

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进（2026-10-19 自审 P1/P2 收口）：并发、容量、召回、留痕

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。


## 演进：提取那次调用的**账**（`P1-39` 步一，2026-10-21）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进：`failedClosed` 是一条假警报 —— 三种空结果（2026-10-23）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进：人格记忆隔离（2026-11-01）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进：引擎拆出 core —— 内核边界收敛第 5 刀（2026-11-05）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进：机器渠道不得**覆盖**、也不得**撤销**用户口述（`G4-52`，2026-11-10）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进：项目记忆按 **git common dir** 归集（`G4-21` 兑现，2026-11-10）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进：注入与检索都报**记忆年龄**（`G4-53`，2026-11-10）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进：把「注入了有没有用」量成一条命令（`G4-54`，2026-11-10）

> 这一节已迁出（2026-11）：正文见 `a4-memory-history.md`（同名小节）。

## 演进：语义召回已撤回，改索引常驻（2026-11-12）

> 正文见 `a4-memory-history.md`（同名小节）：为什么撤回、三条实测读数、参考项目对照、
> 索引常驻的实现落点与两条踩出来的约束、以及 `source:auto` 抄自己答案的口子怎么堵。
> 一句话：向量召回整条线已从代码删除，自动注入回到纯词法 + **常驻索引**（`context:memory-index`，
> 一行一条 key，正文仍走词法 top-5 与 `recall` 工具）；检索升级仍在本文件 Out of Scope 里。

## 演进：记忆面总闸 `DALUO_MEMORY`（2026-11-13）

> 正文见 `a4-memory-history.md`（同名小节）：为什么 `DALUO_AUTO_RECALL=0` 只是半扇门（库还在建、
> 三个带 schema 的工具每轮进 prompt、模型还能主动 recall 一个没人消费的库）、两层各管一摊、
> 坏值为什么必须 fail loud、落点与四条判据。
> 一句话：`opts.enableMemory ?? 记忆面开着(env)`——不设 = 开，`0/false/off/no` = 关
> （不建库、不挂 `remember`/`recall`/`forget`，自动抽取随之消失）。

## 演进：记忆维护——合并 + 留存 GC（`P0-6`，2026-11-19）

> 本节补的是大罗此前**完全空白**的一环：机器记忆（`auto`/`dream`/`consolidation`）跨会话只增不减，
> 同命名空间的重复条目把召回挤满；`daluo gc` 明确把 `memory.jsonl` 排除在候选之外。若存的做法是
> 「按域阈值 + 模型合并计划 + 留存分 GC」；本仓**不请模型**，用确定性规则做同一件事
> （实现：`@daluo/memory` 的 `maintenance.ts`；CLI：`daluo memory maintain [--apply]`）。

**决策 1：合并 = 同命名空间的机器记忆折叠到最新一条**
- 命名空间 = key 的第一段（`:` 或 `/` 之前；大小写/空白不敏感）。`deploy:steps` / `deploy:rollback`
  同属 `deploy`；没有前缀的 key 各成一组（**不合并**——规则保守于「宁可少合，不可乱合」）。
- canonical = 语义时间（`validFrom ?? ts`）最新；同刻比 `seq`。其余条目 `forget({reason:'consolidated',
  supersededBy: canonical})`：**正文不删**、取代链可查、`recall(..., includeHistory)` 仍看得到。
- 取号/写盘全走既有 `MemoryLog` 写入口（不新开写路径）；取代目标必须已存在（既有 `forget` 的完整性门）。

**决策 2：留存 GC = 只清「旧 **且** 低置信」的机器记忆**
- 两道判据都要过：`ageDays ≥ retentionMinAgeDays`（缺省 90）且 `confidence ≤ retentionMaxConfidence`
  （缺省 0.5）。留存分 `confidence × exp(-ageDays / halfLifeDays)` 只用于解释/排序，**不参与阈值**
  （双门槛比单分数好解释、也更好调）。
- 动作是 `forget({reason:'retention'})`：同样 invalidate-don't-delete。

**两条硬豁免（不做成旋钮）**：①**人工记忆永不被自动合并/清退**（`source` 非机器渠道，含缺省）；
②只封口不删正文。自动维护可以收拾机器自己的重复，不能替用户决定哪些口述不再需要。

**契约**：`MemoryInvalidationReason` 增 `consolidated` / `retention` 两个值（`memory/invalidate.reason`
枚举同步；旧日志零迁移——只是新增可接受值）。UI 显示原样原因字符串（与 `resolved`/`forgotten` 同款）。

**幂等与确定性**：计划只看 current 条目 ⇒ 应用后重规划为空（CLI 应用后会**再规划一次**复核，
不靠自我汇报）；分组按 key 排序、canonical 按时间+seq 定 ⇒ 同输入恒同计划（重放/演练稳定）。

**CLI 面**：`daluo memory maintain` **缺省干跑**（与 `gc` 同款纪律），`--apply` 才写事件；
`--global` / `--project <路径>` 选作用域，`--min-age-days` / `--max-confidence` 覆盖阈值，`--json` 给脚本。
`daluo gc` **只报告**记忆维护计划并指路本命令——记忆维护动作是「追加事件」而不是「删字节」，
不借 `--apply` 顺手改记忆（`spec/session-gc.md` 同步注明）。

**边界（如实记）**：①**不压缩日志字节**——append-only 是真相，压缩需要另立快照语义，未做；本维护
解决「召回/索引里的有效条目膨胀」，不解决文件体积；②**不请模型合并**——语义合并（不同内容归并成
一条可读条目）留待将来（触发条件：真出现「大量不同内容同主题」的现场）；③只清机器记忆，
所以「人工写了很多只增不减」仍要靠用户 `memory show` 审阅。

**测试**：`packages/memory/test/maintenance.test.ts`（分组/canonical/豁免/双判据/策略覆盖/幂等/
重放同态/失败逐条收集）；`packages/cli/test/memory-maintain.test.ts`（干跑零写入 / `--apply` 只追加
invalidate / `--json` / 用法错 / gc 只报告不执行）。

## 演进：自动沉淀的**证据结构 + 引用校验**（`P0-7`，2026-11-19）

**问题**：自动提取把 LLM 的产出直接写进长期记忆——「适用条件」与「凭什么」只活在 prompt 里，
写进去的是一段自由文本。模型可以把自己的推测写成看似有据的结论，事后无从核；而记忆**写进去就永远在**
（占的是未来每一次召回的上下文）。若存的做法是：每条经验必须给「适用条件 / 做法 / 证据」，且
**quote 必须是证据原文的连续子串**——可机械核对，不靠自述。

**做法**（`evidence.ts` / `auto-memory.ts` / `essence-gate.ts`，纯函数 + 写入前校验）：

1. **证据包**（`buildEvidencePack`）：把能当依据的东西编号——`[u1]` 用户原话（排除 `source:'context'`
   的动态上下文块：日期/技能清单是系统注入的，不是用户说的）、`[t1]` 工具输出（边界从 fold 态取最近
   4 条）。单条上限 `EVIDENCE_ITEM_MAX_CHARS`，截断如实标注；**助手的话不进包**（自我强化回路，
   与既有的 `无用户依据` 同一条纪律）。确定性：同输入同 id/同文本。
2. **候选结构**：`{condition（适用条件，非空）, evidence: [{id, quote}]（1–3 条）}`。prompt 里写明
   引用规则，并给出证据包编号。
3. **引用校验**（`verifyEvidence`，写前机器判）：quote 必须 ①对应 id 在包里 ②是该条证据文本的
   **连续子串**（改写/跨条拼接一律拒） ③长度 8–240 ④`user`/`feedback` 类必须引到用户原话
   （不能只靠工具输出替用户说话）。不合格候选**就地摘掉并留痕**：理由进 `memory/extract.rejected`
   （如「证据引用不通过：引用不是证据原文的连续子串」）。
4. **结构性硬闸**（`applyEssenceGate`）：`condition` 空 / 无证据引用 / 引用条数或长度越界 ⇒ **降级 reject**
   （LLM 的 `admit` 只是意见，与既有 `transferableTo` 硬闸同一形态）。过闸的 `condition/evidence`
   **随记忆一起入库**（`memory/write` 增可选字段 ⇒ 旧日志/旧调用方零迁移），审计能回答「凭什么记」。

**边界（如实记）**：
- **文件版本哈希**（引用源码时绑定具体版本）不在本片——等真出现「记忆引用了源码、而源码已改」的现场再做
  （触发条件）。证据目前只有「用户原话 + 工具输出」两类。
- 引用校验是**精确子串**（不做空白/标点归一）：改写、拼接、引到被截断部分之外都会被拒——这是
  「引用必须真实」的代价，宁可拒也不放宽。
- 手工 `remember`/工具写入**不强制** condition/evidence（可选字段）；本闸只约束**自动沉淀**这条
  机器产出路径（手工记忆的权威来自用户本人）。
- 证据包每条截断到 2k 字符：超长工具输出只有前 2k 可被引用（prompt 里如实标注「已截断」）。

**测试**：`packages/memory/test/evidence.test.ts`（包内容/确定性/伪造 quote/未知 id/长度/用户类规则）、
`auto-memory.test.ts`（伪造 quote 被摘且理由可回灌 / 缺 condition / 用户类只引工具输出被拒 /
condition+evidence 随记忆入库且 restore 同态）、`essence-gate.test.ts`（结构硬闸三档）。

## 演进：沉淀成本——证据预判 + 每进程分析上限（`P1-f`，2026-11-19）

**缺陷对象**：自动提取是**每个 run 一次旁路 LLM 调用**，而多数 run 没有任何「值得学」的证据
（闲聊、顺做、只读探索），提取器只能回 `[]`——花钱、把整段会话发出去，却几乎不产出记忆。
此前的唯一前置闸是**授权**（撤销后不调用），不是成本闸。若存的做法：先判「本轮有没有值得学的证据」
再决定发不发，并给每次启动一个硬上限（6 次）。

**做法**：
- **证据预判**（`learning-signal.ts` 的 `detectLearningSignal`，纯函数、确定性）：三类证据——
  `correction`（用户这轮说了「记住/以后/不要/应该…」等纠错/偏好线索）、`verification`（本轮有
  `verify/verdict`：verified/falsified 都算）、`tool-failure`（失败的 tool result：`{error}` 或
  `exitSemantics.code ≠ 0`）。**动态上下文块与助手发言不算证据**（与「用户依据」闸同一条纪律）。
  优先级固定（correction > verification > tool-failure），同输入同结论。
- **零成本跳过留痕**：没有证据 ⇒ **不发提取 LLM 调用**，写一条 `memory/extract` 带
  `gate: {reason:'no-evidence', detail}`（契约见 `spec/session-event.md` 演进）。不写调用账
  （这次根本没发）。
- **每进程分析上限**：`autoExtractBoundary({ maxAnalysesPerProcess })` 缺省
  `DEFAULT_MAX_ANALYSES_PER_PROCESS = 6`。计数器在**装配闭包**里（进程内运行态，豁免进日志：
  进程死即灭），CLI / server / TUI 共用同一份语义。只计**真发过 LLM 的分析**——被成本闸跳过的
  不占额度（没花钱的不算一次分析）。超限写 `gate: {reason:'analysis-limit', detail}`。

**边界（如实记）**：
- 这是**成本优化**，不是安全门：线索表取宽（判宽了只是回到旧成本；判窄了才丢学习机会），
  命中理由写进 `gate.detail` 供事后调参。
- 证据只看**本轮这棵日志树的事件**（续跑时含历史轮次——那是可接受的放宽）。
- 上限是**每进程闭包**而非全局配额：多个进程各 6 次（与「进程内运行态」一致）；要全局配额得另立
  持久账本，未做（触发条件：真出现多进程长驻把成本打爆的现场）。

**测试**：`packages/memory/test/learning-gate.test.ts` 9 例——纯函数（线索/上下文块与助手不算/验证/
工具失败/优先级）；边界（无证据 ⇒ 0 次调用 + gate 留痕；纠错线索 ⇒ 真发一次并写入；工具失败与验证
结论各自放行；上限 2 ⇒ 第 3 次起跳过且 detail 带上限；被跳过的不占额度；缺省上限 6）。
既有 auto-memory / 用户依据 / 授权 / 心跳 / TUI 判据的 fixture 均补了「记住：」线索以继续覆盖
「真发提取」的路径（成本闸不能顺带把正常学习关掉）。

## 演进：命中计数与时效进召回排序（`P1-g`，2026-11-19）

**缺陷对象**：`recallRanked` 的打分是「词法相关度 × 置信度」——**用没被用过**完全不参与排序。
于是「三个月前写下、从没被召回」的低置信条目与「昨天刚被注入过」的高价值条目同分并列，
长期记忆的召回面只会越来越平。若存有留存分与 `importance × 0.995^age` 的选择，但它的 `uses`
只在合并时 +1（名字叫「命中」却不计命中）——本仓按事件模型做**真的命中计数**。

**契约（`memory/hit`，记忆日志自己的事件，不动 `SessionEvent` 词表）**：
`{ seq, ts, type:'memory/hit', keys: string[]（去重后 ≥1，≤64）, hitAt?: number }`。
`MemoryFact` 增可选 `hits?: number` / `lastHitAt?: number`（旧日志 undefined ⇒ 当「从未命中」，零迁移）。
fold 对**引用不到的 key 跳过不抛**：命中是纯遥测（不改正文/有效性），一次记账失败不该让投影读不出来。

**写入口**（`MemoryLog.recordHits`，与 `remember/forget` 同一条 chain + 记忆锁，seq 按盘上末条 +1）：
- `recall` 工具：模型**真看到**的那些（截断后的 `shown`）——不是「库里有」也不是「query 能匹配」；
- 自动召回注入面：`MemoryPartCtx.recordMemoryHits` 在**真正注入 fresh 条目**后调用（跨轮去重后不重复计数）；
  装配闭包（`buildAutoRecall`）转发 `AutoRecallStore.recordHits` 并**吞掉同步/异步失败**——记账是遥测，
  绝不能把注入带崩。

**排序**（`recall.ts` 的 `rankedFacts`）：`base(词法) × confidence × (1 + boost)`，
`boost = log1p(hits) × 0.5 + exp(-ln2 × 距今天数 / 45) × 1`——「常被用到」饱和增长、「最近被用到」45 天折半。
乘法叠加且 `base = 0` 不进结果：加成只调整**已相关**条目之间的次序，不会把不相关的老热门挤进来。
`recallRanked(..., { now })` 供判据注入固定时钟；时间衰减只看 `lastHitAt`（最近被用到），
与展示用的写入年龄（`语义时间`）不是同一件事。

**边界（如实记）**：命中事件是**追加式遥测**，会随使用增长（每批一次事件，召回上限内一两条）；
不为主观「重要度」单独建字段（需要时从 hits/时间派生）；进程内不另存计数器（判据：restore 后同值）。

**测试**：`packages/memory/test/hits.test.ts` 7 例（recordHits/重放同值/幽灵 key 跳过/旧日志零迁移/
判据「30 天未命中 + 低置信排在 7 天内命中后」/衰减单调与半衰期/recall 工具记账）；
`packages/core/test/agent/memory-hits-injection.test.ts` 5 例（注入即记账、去重后不重复、记账抛错不影响注入、
装配闭包转发与吞错、旧 store 不暴露）。
