# daluo 记忆机制设计评审

> 评审日期：2026-10-19
> 评审对象：`packages/core/src/memory/`、`packages/core/src/agent/tools/memory.ts`、`packages/core/src/agent/runner.ts` 的记忆写入/召回链路、`packages/cli/src/memory-grants.ts`，以及 `spec/a4-memory.md`。
> 方法：只读源码 + spec 对照。**初版（2026-10-19）未运行测试、未改代码**；文中行为判断均为静态阅读，动态结论以第 7 节「未核实」为界。
> **修订（2026-10-19 下午）**：P0 已落地并跑过定向测试；以本节与第 3 节「P0（已修）」、第 7 节为准。
> **修订（2026-10-19 傍晚）**：问题清单里**能今天修扎实的 P1/P2 已全部落地**（见各条标题上的「已修」与落地段）：
> 召回 query 短句回溯、跨进程文件锁 + 写前追平、单条正文上限（写入 2000 / 注入 400）、提取失败留痕
> （`memory/extract.error`）、`memory show` 规模可观测。**不修**的四条（词法召回天花板、global 不自动注入、
> 非 TTY 默认信任、手动 remember 不受 essence gate）各带理由与触发条件 —— 它们是**裁定**，不是漏项。
> 逐条落法在 `spec/a4-memory.md` 的「演进（2026-10-19 自审 P1/P2 收口）」。

## 0. 结论摘要

**合理，但不完整。**（P0 与可修的 P1/P2 已于 2026-10-19 收口；余下四条是按触发条件不做的裁定。）

这套机制的骨架是合理的：它守住「JSONL append-only 是唯一真相 + fold 推导」的原则，写入前有准入/脱敏/校验，失效采用 invalidate-don't-delete，自动提取有结构性硬闸，自动注入有明确预算。它不是「聊天记录换皮」，而是一套独立的项目级长期事实库。

当前最值得修的不是存储，而是**授权语义在自动召回路径上没有闭合**：

- `remember` / `recall` / `forget` 三个工具都过授权门；
- `autoExtract` 也过授权门；
- 但 `autoRecall` 直接调 `store.recallRanked`，没有授权检查（`packages/core/src/agent/runner.ts:972-975`、`packages/core/src/agent/request-step.ts:238-249`）。

于是用户执行 `daluo memory revoke` 后，工具会拒、自动写入会停，**自动注入仍可能把该项目记忆放进模型上下文**。这与「撤销的是通路」的产品承诺不一致。spec 的自审节已经记录了这条严重项，但当初落地只修了 `autoExtract` 那一半（`spec/a4-memory.md:334-335`）。**P0 已修（2026-10-19）**：autoRecall 加授权闸、五处装配补齐、autoExtract 的检查前移到提取调用之前。

除此之外，多数问题是**有意的取舍**（词法召回、无向量、global 不自动注入、日志不自动 GC），不是设计错误；应按触发条件再动，而不是现在重写。

---

## 1. 机制全貌

### 1.1 真相层：两份独立 JSONL

| scope | 路径 | 装配 |
|---|---|---|
| projects | `<cwd>/.daluo/memory.jsonl` | `projectMemoryFile`（`packages/core/src/session/project-paths.ts:46`） |
| global | `<userConfigDir>/memory.jsonl` | `globalMemoryFile`（`packages/core/src/session/project-paths.ts:51`） |

两份日志在 `restoreMemoryStores` 里分别恢复（`project-paths.ts:95-96`），互不覆盖。sessions scope 不另建 memory log，由 `session_search` 承担。

事件只有两类：

- `memory/write`：`seq`、`ts`、`key`、`content`、`memoryType`、`confidence`、`source`、`validFrom/validTo`、`origin`
- `memory/invalidate`：`key`、`reason`（`resolved` / `forgotten`）、`invalidatedAt`、可选 `supersededBy`

契约在 `packages/core/src/memory/memory.ts` 的 `MemoryEvent`（zod discriminated union）。

**IO 纪律**与 session 日志共用 `packages/core/src/session/storage/log-io.ts`：

- 一次 append = 一次 `write`，空文件先写版本头，写完 `fsync`；
- 失败回滚到写前 size，不留半行；
- 加载时容忍「最后一个有内容的 torn tail」，中间损坏或版本过新则 fail loud；
- `JSONL_LOGS` 明确登记 memory 日志的纪律（`log-io.ts:181`，memory 条目在 `:204`）；该条目**没有文件身份校验**（写者是一次性命令进程），**没有单事件体积上限**。

**投影**：

- `MemoryLog.restore` 全量重放 → `foldMemorySession` → `Map<key, MemoryFact>`（`memory.ts:301`、`:314`）
- `MemoryFact` 保留正文、类型、置信度、来源、有效性窗口、`origin`、`conflictingOrigins`、`revivedFrom`（`memory.ts:143`）
- `isCurrentFact` 判断当前有效（`memory.ts:217`）
- `foldMemoryEvent` 对 `invalidate` 找不到 key 会 fail loud，不静默造空事实（`memory.ts:231`）

一句话：**记忆是「只追加事件 + 投影」，不是「覆盖写一份 JSON」**。历史不会因覆盖/失效消失。

### 1.2 写入路径

#### A. 模型工具

装配在 `packages/core/src/agent/assembly.ts:109`：

```ts
...(memory ? [rememberTool(memory), recallTool(memory), forgetTool(memory)] : [])
```

- `rememberTool`：`tools/memory.ts:85`
- `recallTool`：`tools/memory.ts:135`
- `forgetTool`：`tools/memory.ts:196`

`remember` 的 `provenanceScoped: true` 让 dispatch 注入本次 tool-call 的 `sessionId + seq`，`originFromInput` 把它转成 `{kind:'session'}`（`tools/memory.ts:24`）。无会话入口（MCP 等）得到 `{kind:'external'}`，**不会被伪装成「用户当面要求」**。

三个工具共用 `authorizationRefusal`：项目/全局各自授权；撤销后返回 error result，并给可行动原因。

#### B. run 结束后的自动提取

`autoExtract` 在 run 主循环之后执行（`runner.ts:1121`）：

1. 输入：会话消息 + 现有事实清单（防重复）
2. `extractMemories` 复用当前 LLM，一次调用，最多 4 条
3. 过 `applyEssenceGate`（`memory/essence-gate.ts:60`）：`admit` / `supersede` 必须给出非空 `transferableTo`，否则降级为 reject
4. 落 `memory/extract` 审计事件（`ignorable: true`，不进 fold）
5. `admitted` 才 `store.remember({ source: 'auto', origin: 会话末事件 })`（`runner.ts:1157-1161`）
6. `supersede` 再 `forget({ reason: 'resolved', supersededBy })`（`runner.ts:1163-1164`）

失败/解析不了 → 空列表，调用方静默 catch，不阻断主 run。设计意图是「旁路增强，不是主循环真相」。

#### C. 写入顺序

`MemoryLog.remember` 的顺序是：

> 准入闸拒绝 → scrub → 计算 seq → zod 校验 → `appendEventLine`（fsync）→ push 事件 → fold 投影

即**先校验、再落盘、后投影**。`forget` 的 key 不存在、已失效、取代目标不存在、自指取代，全部在写盘前拒绝。

### 1.3 读取路径

#### A. 模型主动 `recall`

`recallRanked`（`memory.ts:481`）是词法/词元打分，不是向量检索：

- 查询切词：CJK bigram + Latin 词元
- 排序：key 命中、content 词元重叠、`confidence`、新旧程度
- 默认只返回当前有效；`includeHistory` 才看失效条目
- 工具层取前 `MAX_RECALL_HITS = 8` 条，单条内容截断到 `MAX_RECALL_CONTENT_CHARS = 400`（`tools/memory.ts:235-241`）

#### B. 每轮自动召回

链路：

1. `runner.ts:972-975` 把 `store.recallRanked(query)` 包成 `autoRecall`
2. `request-step.ts:238-249`：
   - query = **最后一条 user 消息**
   - 过滤本会话已注入的 key
   - `slice(0, min(autoRecallLimit, room))`
   - 更新 `memorySession.injected` 与 `used`
3. 结果作为动态 context 块注入（`[context:memory]`），不是静态 system prompt

预算：

- 每轮最多 5 条：`MAX_AUTO_MEMORY_TURN_FACTS`（`agent/context-block.ts:11`）
- 每会话累计最多 20 条：`MAX_AUTO_MEMORY_SESSION_FACTS`（`context-block.ts:13`）
- 单块最大 4000 字符：`MAX_CONTEXT_BLOCK_CHARS`（`context-block.ts:9`）

压缩后重置：`resetMemoryAfterCompaction`（`session/compaction-policy.ts:49`）清空 `injected`、`used` 归零；`scheduler/steps/overflow.ts:124` 与 `request-step.ts` 的压缩路径都会调用。含义是：旧上下文已压掉，同一批记忆可以重新注入。

### 1.4 治理层

- **授权对象**：`{scope:'project', project:<绝对路径>}` / `{scope:'global'}`，各授各的。
- **账本**：用户设置文件；新键 `authorizations` 优先，旧键 `memoryGrants` 只读兼容（`memory/authorization.ts:104`）。
- **缺省**：设置文件不存在 → 已授权；存在但读不出来 → **fail-closed 拒绝**。
- **CLI**：`daluo memory ls / revoke / grant / show`（`packages/cli/src/memory-grants.ts`）；`show` 直接看记忆库，`--history` 含失效条目。
- **目录信任**：`packages/cli/src/trust.ts:6` 明确防的攻击面——项目 `.daluo/memory.jsonl` 会被自动召回注入上下文，项目 `.daluo/skills/` 会进模型视野，项目 `.env` 可影响配置；信任状态存用户级，不存项目内。非 TTY 不弹、直接放行，避免挂起 CI。

---

## 2. 为什么说骨架合理

### 2.1 与三原则自洽，不是「第二真相」

记忆日志是项目域状态的 append-only 事件日志，投影由 fold 推导；没有「SQLite 当真相」或「内存表当真相」。`spec/a4-memory.md` 把这条边界写得很清楚：记忆事件契约独立于 `SessionEvent`，会话契约防线不动。

### 2.2 写入纪律扎实

「先准入/脱敏/校验，再 append+fsync，最后 fold」的顺序，保证了：

- 脏事件不落盘，不会在下次 restore 时炸；
- 落盘成功才投影，不会出现「内存有、磁盘没有」；
- 失败回滚不留半行，torn tail 有明确容忍边界。

这比很多「先写内存、异步刷盘」的实现更可靠。

### 2.3 失效语义完整

`invalidate-don't-delete` 不是口号：

- 失效只追加标注，正文与来源保留；
- `supersededBy` 必须指向已存在 key，不能自指，避免旧条目被封口、新 key 又不存在；
- 失效后被普通写入覆盖，`revivedFrom` 留痕，投影侧不比日志更少见；
- `validFrom` 允许回填历史证据，胜负按语义时间而非落盘顺序。

### 2.4 准入与溯源是结构性硬闸

- 无 origin 不写入；
- `auto|dream|consolidation` 必须指向 `sessionId + seq`，不能用「用户当面要求」冒充；
- essence gate 的 `transferableTo` 是硬闸，LLM 说 `admit` 不算数；
- 纯敏感内容 fail-closed 拒写。

这四层把「长期记忆被幻觉/秘密污染」的概率压到较低。

### 2.5 注入有界

每轮/每会话/单块三层预算 + 跨轮去重，避免长会话反复注入同一批约定。这比「把记忆文件整份塞进 system prompt」成熟。

### 2.6 与 session_search 分工清楚

- 记忆 = 经准入的、项目级长期事实；
- `session_search` = 历史会话检索（事件日志的只读派生）。

两者不混为「聊天历史重放」，这是正确的领域划分。

---

## 3. 问题清单

### P0：自动召回绕过授权闸（已修，2026-10-19）

**证据（修复前）**

- `runner.ts:972-975`：`autoRecall` 只做 `store.recallRanked(query)`，没有 `authorization` 参数。
- `request-step.ts:238-249`：调用 `ctx.autoRecall(q)` 前没有授权检查。
- 对比 `autoExtract`：`runner.ts:1135` 明确检查 `input.autoExtract.authorization?.('projects').allowed === false`；但该检查在 `extractMemories` **之后**（`runner.ts:1138`），撤销后仍会烧一次 LLM 调用并把会话内容发出去——「整段跳过」当时的说法不准确。
- spec 自审节已经点名这条严重项，但只写了 `autoExtract` 的修法（`spec/a4-memory.md:334-335`）；`autoRecall` 没有被接进授权判定。

**影响**

用户 `daluo memory revoke` 后：

- `remember` / `recall` / `forget` 工具拒绝；
- `autoExtract` 跳过；
- 但 `autoRecall` 仍可能把该项目记忆注入上下文。

撤销承诺在自动读路径上不成立。这不是「数据被删」级别的问题，而是**授权语义不闭合**，且用户可见的 `memory ls` 会显示「已撤销」，容易误导。

**已落地的修法（2026-10-19）**

1. `RunInput.autoRecall` 增加可选 `authorization`（`runner.ts:264-271`），与 `autoExtract` 的字段同形。
2. `runner.ts` 的 autoRecall 包装先判授权再召回：撤销 projects 直接返回 `[]`。
3. 五处装配全部传入 `memory.authorization`：
   - CLI `run.ts:405`
   - CLI `chat.ts:380`
   - **CLI/TUI `tui.ts:131` 与 `tui.ts:135`**（初版漏了 TUI；且 TUI 的 `autoExtract` 当时根本没传授权）
   - server `server.ts:1414`
   - MCP `mcp-agent.ts:158`
4. `autoExtract` 的授权检查前移到 `extractMemories` 之前：撤销后不再发起提取 LLM 调用（也不落 `memory/extract`——那次提取没发生）。
5. 子代理继承 `autoRecall`（`runner.ts:849-853`）会连 `authorization` 一起继承，无需另开路径。

**验收（已加）**

- `packages/core/test/agent/auto-recall-auth.test.ts`：撤销 projects → 无 `[context:memory]`、无记忆正文、`injected/used` 为空；不传 authorization → 仍注入；撤 global 不影响 projects；撤销 + autoExtract → LLM 调用数 = 1、无新事实、无 `memory/extract`；不传 authorization → 调用数 = 2 且正常写入。

### P1：召回是词法匹配，存在语义天花板

**证据**

- `recallRanked` 用 CJK bigram + Latin 词元重叠（`memory.ts:481`）。
- spec 明确把 embedding/向量/模糊检索列为 Out of Scope（`spec/a4-memory.md` Out of Scope 节）；`G4-07`、`G4-08`、`G4-14` 也都裁定「先量再做」。

**评价**

这是有意的取舍，不是 bug。项目级约定通常是「测试命令」「目录名」「命令名」，词法匹配够用；但用户换说法、用同义词、跨语言描述时召回率会掉。

**建议**

先建立可复现的召回基线，再谈升级：

- 取 20 条真实 query；
- 人工标注 top-3 相关事实；
- 量 recall@5 / 首次命中位置；
- 只有「单路明显不够」的实测出现，才考虑 embedding 或派生索引。

不要因为「向量检索更先进」就引入依赖。

### P1：自动召回的 query 只取最后一条 user 消息（已修，2026-10-19）

**证据**

`request-step.ts:239-241` 反向找最后一条 `role === 'user'` 的消息作为 query。

**影响**

多轮任务里当前句可能很短（「继续」「修一下」「接着来」），召回会偏；长会话中真正相关的约定可能在前几条 user 消息里。

**建议**

- 先量：把最近 2–3 条 user 消息拼起来，比较 top-5 命中是否变好；
- 或从当前 turn 的 goal/task 摘要取 query；
- 不要直接改成「全量会话摘要」，那会引入额外 LLM 调用和噪音。

**已落地（2026-10-19）**：抽 `autoRecallQuery`（`agent/auto-recall-query.ts`）——末条 ≥12 字就原样用它
（与旧行为逐字一致，零回归），短句才往前补最近 3 条（封顶 1200 字、保留尾部）。
判据：`auto-recall-query.test.ts` 7 条边界 + `auto-recall-shortquery.test.ts` 真跑两轮
（第二轮只说「继续」，本轮注入账 `used=1`）。变异（改回只取末条）⇒ 3 红。

### P1：跨进程并发没有文件锁（已修，2026-10-19）

**证据**

- `MemoryLog` 用内部 `chain` 串行化同一实例的 append；
- `seq` 取「当前内存末条 + 1」；
- 代码注释明确并发安全边界 = **同 file 共享同一 MemoryLog 实例**（`memory.ts:314` 类注释）；
- `appendEventLine` 保证一次 write 一行，不会行内交错，但不解决跨进程 seq 撞车。

**影响**

两个 daluo 进程同时写同一项目记忆时，可能算出相同 `seq`。不会损坏 JSONL 行结构，但会破坏「seq 单调」的审计假设与稳定排序。

**建议**

- 短期：把「同一项目同一时间只允许一个写者」写进使用约束，CLI 侧可加锁文件（若真出现并发写场景）；
- 长期：`seq` 取 `max(现有 seq) + 1` 仍不能防并发，需要文件锁或单写者服务；
- 不建议现在上 SQLite/数据库，代价大于收益。

**已落地（2026-10-19）**：`带记忆锁`（`open(<file>.lock,'wx')` 原子创建，抢不到等约 1s，等满 fail loud）
+ **写前追平磁盘**（`stat` 比「已知字节」，变了就重放——`seq` 按磁盘末条算）+ `refresh()`（模型主动检索前调一次）
+ 陈旧锁按 mtime 10s 作废。判据：`concurrency.test.ts` 5 条；变异（去锁 / 去追平）⇒ 2 红 / 3 红。
**边界**：锁是**本机**的，NFS 共享目录不在保证内。

### P1：日志无体积上限/GC，restore 全量重放（可观测已加，2026-10-19；GC 待触发条件）

**证据**

- `JSONL_LOGS` 的 memory 条目没有单事件体积上限（`log-io.ts:181`、`:204`）；
- `MemoryLog.restore` 全量读入 + 重放；
- 没有看到内建 prune/GC。

**影响**

长期项目会线性增长。按自动提取最多 4 条/run 估算，增长不算快；但「每次启动全量 restore」是 O(事件数)，项目用几年后需要关注。

**建议**

- 先加可观测：记录 memory.jsonl 大小与 restore 耗时；
- 触发条件：restore 明显影响启动，或文件达到数十 MB；
- 届时再做「派生快照/索引」；注意快照只能是可丢弃派生件，不能成为第二真相。

**第一步已落地（2026-10-19）**：`daluo memory show` 每行给出 `—— N 条（日志 M 个事件 / X KB）`，
让「长到多大了」成为**可观察**的触发条件（拿不到就只说条数，不编数字）。
跑数/restore 速度的直接读数仍没有——若真出现启动变慢，再看要不要把 restore 耗时也摆出来。

### P2：冲突只留来源标签，不留 loser 正文

`conflictingOrigins` 只记「另一个来源是谁」，不记它说了什么（`memory.ts:143`）。好处是投影小、冲突信号可见；代价是召回时看不到「另一个说法」。原始 JSONL 仍可审计。是否要扩字段，取决于是否真出现「需要并列展示两种说法」的场景。

### P2：单条记忆正文没有硬上限（已修，2026-10-19）

`memory/write` 的 `content` 只要求 `min(1)`，没有 max。自动召回块整体 4000 字符截断，一条超长记忆可能挤掉同块里的其他记忆。工具 `recall` 有 400 字符截断，但 `autoRecall` 是直接拼 `f.content`。

建议在写入 API（不是 schema，避免旧日志读不了）加一个合理上限，或在自动注入时按条截断。

**已落地（2026-10-19）**：两层各管一段 —— 写入侧 `MAX_MEMORY_CONTENT_CHARS = 2000`（**拒绝**并说清怎么办，
不静默截断）；注入侧 `MAX_AUTO_RECALL_FACT_CHARS = 400` 按条截断（兜住存量日志里的超长条目）。
判据：`concurrency.test.ts`（2001 拒 / 2000 过）+ `auto-recall-fact-limit.test.ts`（纯函数边界 + 真跑一轮：
长条目被截、同块短条目仍在）。变异 ⇒ 1 红 / 2 红。

### P2：自动提取失败默认不可见（已修，2026-10-19）

`autoExtract` 的失败痕迹要分两种：解析失败 → `extractMemories` 返回空 → 仍落 `memory/extract` 且带 `failedClosed: true`；但 LLM 调用本身抛错（网络/HTTP）会直接进 `catch {}`，**零痕迹**（`auto-memory.ts:131` 注释明确「LLM 失败 → 抛错，由调用方静默捕获」）。后者审计不够用：看不出「这次为什么一条都没记住」。可以考虑在 `daluo memory show` 增加提取审计视图，或加调试日志；不要为此阻断主流程。

**已落地（2026-10-19）**：`memory/extract` 增加可选 `error`（错误摘要 ≤500 字）——「调用挂了」与
「解析失败（`failedClosed`）」「都拒了」三者在日志里从此可区分。判据：`auto-extract-error.test.ts` 2 条；
变异（去掉留痕）⇒ 1 红。撤销授权时仍**不落**这个事件（那次提取根本没发生）。

### P2：手动 `remember` 不受 essence gate 约束

spec 明确「有意不闸 remember 工具那条路」，理由是工具代表用户/模型的显式指令，不该让一次 LLM 裁决否掉用户要求（`spec/a4-memory.md` 知识准入闸节）。这个理由成立，但要注意：在 agent 里，模型自主调用 `remember` 也走这条路，等于给「模型自己想记的事件性描述」留了一个 bypass。是否要加轻量校验（例如 key 语义、content 非事件性），是产品判断；不建议直接把 essence gate 套到手动路径上。

### P2：global 记忆不参与自动召回/自动提取（维持现状，2026-10-19 写明）

CLI 只把 `memory.projects` 传给 `autoRecall` / `autoExtract`（`chat.ts:380-381`、`run.ts:405-406`）；global 只能显式 `recall(scope='global')`。这可能是「全局记忆噪音更大」的有意取舍，但目前没有自动注入。保持现状可以，前提是文档写清楚，避免用户以为全局记忆会「自动生效」。

**裁定（2026-10-19）：保持现状**，理由写进 `spec/a4-memory.md` 本批演进节 ⑥ —— 跨项目知识的噪音/串味风险
高于收益，显式 `recall(scope='global')` 更稳；这也是第 5 节「不建议做的事」第 4 条的同一条。

### P2：非 TTY 默认信任目录（维持现状，2026-10-19 写明）

`trust.ts` 对非 TTY 直接放行，避免 CI 挂起。代价是管道/CI 场景默认信任项目内 `.daluo/memory.jsonl` 的自动注入内容。这是可接受的风险，但应在安全文档里明确；如果未来要收紧，需要提供 `--trust` / 环境变量，而不是让 CI 无法运行。

**裁定（2026-10-19）：保持现状**（有意的取舍，不是遗漏）。理由：CI 里挂起比「管道场景默认信任工作目录内的
`.daluo/memory.jsonl`」更常见、更难绕过；真要收紧，必须先给出 `--trust` / 环境变量的形态。

---

## 4. 建议落地顺序

### 第一步（已完成，2026-10-19）：补 P0 授权闸

- 改 `runner.ts` 的 `autoRecall` 输入与包装；
- 改 CLI/server/MCP 三处装配，传 `authorization`；
- 加正向/零回归测试；
- 同步更新 `spec/a4-memory.md` 的自审节：把「autoRecall 照读」从问题陈述改成「已修」，并写清修法。

预计改动面：1 个核心文件 + 3 个装配点 + 1–2 个测试文件。风险低，收益是让「撤销」真正成立。

### 第二步（有实测再做）：召回质量 —— **仍待实测**（2026-10-19：未做，缺基线）

- 先建 20 条 query 的人工基线；
- 再决定是否改 query 拼接、是否加派生索引/embedding；
- 不要在没有基线时改排序权重。

### 第三步（有触发条件再做）：容量与并发 —— **并发已修**（2026-10-19）；容量只加可观测

- 加 memory 日志大小/restore 耗时观测；
- 真出现跨进程写，再加锁；
- 真出现启动变慢，再做派生快照（必须可丢弃）。

---

## 5. 不建议做的事

1. **不要重写存储层**。append-only JSONL + fold 与项目三原则一致，换成 SQLite 当真相会直接踩红线。
2. **不要为了「更智能」直接上向量库**。先有召回失败的实测，再引依赖。
3. **不要禁止记忆复活**。新证据覆盖旧结论是合法且常见的；要的是留痕，不是禁止。
4. **不要把 global 记忆默认自动注入**。跨项目知识的噪音/串味风险更高，显式召回更稳。
5. **不要把手动 `remember` 也套 essence gate**。那会让一次 LLM 裁决否掉用户/模型的直接要求；要补的是「模型自主写入」的产品约束，不是再加一道 LLM 闸。
6. **不要把记忆日志当会话日志用**。历史对话检索用 `session_search`，两者语义不同。

---

## 6. 验证方案

**初版只读评审、不改代码**；P0 修复后按下表实跑（结果见 6.1）。

### 6.1 定向测试

```bash
npx vitest run \
  packages/core/test/memory \
  packages/core/test/agent/memory-tools.test.ts \
  packages/core/test/agent/auto-memory.test.ts \
  packages/core/test/session/storage/jsonl-logs.test.ts
```

P0 修复新增了 `packages/core/test/agent/auto-recall-auth.test.ts`（**5 例全绿**，2026-10-19 实跑）：

- 撤销 projects → `autoRecall` 返回空、无 `kind=memory` 注入；
- 未传 `authorization` → 行为不变；
- global 撤销不影响 projects（反之亦然）。

### 6.2 类型与结构

```bash
npx tsc --noEmit
```

如果改了 `RunInput.autoRecall` 的形状，重点看 CLI/server/MCP 三处装配是否都满足类型。

### 6.3 全量

按项目约定跑 `npm test` 或 `npm run check`；注意本机既有环境红灯（sandbox/listen EPERM、缺 ripgrep），不要把环境失败算成这次改动引入。

**已跑（2026-10-19）**：`npm run check` 全绿 —— 443 文件 / **5033 passed | 7 skipped**（含本节的定向用例）。

---

## 7. 未核实项

以下内容本轮没有动态验证，读者不要把它们当成已实测结论：

1. **初版未运行测试，已于 2026-10-19 下午补跑 P0 定向验证**：`auto-recall-auth.test.ts` 等 4 个文件 67 passed，`npm run typecheck` exit 0；**全量 `npm test` 未跑**。本节的其余条目仍然有效。
2. **未验证 `autoRecall` 在 server/MCP 的全部装配点**。文中列了 `server.ts:1414` 与 `mcp-agent.ts:158`，但没有逐个跑起来确认 `authorization` 是否可用。
3. **未验证跨进程 seq 撞车的实际后果**。这是基于「seq 取内存末条 + 1」与「无文件锁」的静态推导；没有起两个进程做对照实验。
4. **未验证 memory 日志的真实增长曲线**。没有统计现有 `.daluo/memory.jsonl` 的事件数/大小/restore 耗时。
5. **未核实是否存在离线 GC 脚本**。只确认 `JSONL_LOGS` 没有体积上限、`MemoryLog.restore` 全量重放；仓库里是否有其他清理工具，未逐个搜。
6. **未核实 `dream` / `consolidation` 是否有写入者**。当前 grep 只看到 `source: 'auto'` 与默认 `manual`；这两个枚举值可能是预留。
7. **未核实 `daluo memory show` 的全部输出细节**。只读了 `memory-grants.ts` 的入口与职责，没有逐一核对渲染字段。

---

## 附录 A：关键文件索引

| 关注点 | 文件 |
|---|---|
| 事件 schema / fold / 冲突裁决 / recallRanked | `packages/core/src/memory/memory.ts` |
| 准入闸（无源不写入、机器渠道） | `memory.ts:82` |
| 冲突裁决 | `memory.ts:184` |
| 当前有效性 | `memory.ts:217` |
| fold | `memory.ts:231`、`:301` |
| MemoryLog restore/remember/forget | `memory.ts:314` |
| 召回排序 | `memory.ts:481` |
| 三个工具 | `packages/core/src/agent/tools/memory.ts:85/135/196` |
| 工具装配 | `packages/core/src/agent/assembly.ts:109` |
| 自动提取 | `packages/core/src/agent/runner.ts:1121` |
| 自动召回包装 | `runner.ts:972-975` |
| 自动注入消费 | `packages/core/src/agent/request-step.ts:238-249` |
| 注入预算 | `packages/core/src/agent/context-block.ts:9-13` |
| 压缩后重置 | `packages/core/src/session/compaction-policy.ts:49` |
| 授权账本 | `packages/core/src/memory/authorization.ts:104` |
| 授权 CLI | `packages/cli/src/memory-grants.ts` |
| 目录信任 | `packages/cli/src/trust.ts:6` |
| 存储路径 | `packages/core/src/session/project-paths.ts:46/51/95` |
| JSONL 纪律 | `packages/core/src/session/storage/log-io.ts:181` |
| 设计 spec | `spec/a4-memory.md` |

## 附录 B：一次写入的完整链路

```
模型调 remember
  → dispatch 注入 provenance(sessionId, seq)
  → originFromInput → {kind:'session'}
  → authorizationRefusal(scope)
  → MemoryLog.remember
      → memoryAdmissionRefusal(origin, source)   // 无源/机器渠道假溯源 → 拒
      → scrubMemoryText(content)                 // 纯敏感 → 拒
      → seq = 末条 + 1
      → MemoryEvent.parse(...)                   // zod
      → appendEventLine(..., fsync)              // 落盘
      → foldMemoryEvent(...)                     // 投影
  → tool/result success
```

自动提取走同一条 `MemoryLog.remember`，差别只在：`source:'auto'`、origin 必须是会话坐标、写入前多一道 `applyEssenceGate`。

---

_本文初版是设计评审；P0 已于 2026-10-19 落地，并通过定向测试（67 passed）与类型检查（exit 0）；全量测试未跑。_
