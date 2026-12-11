# a4-memory.md 的演进记录（2026-11 从 `spec/a4-memory.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进路径：完整对齐记忆体系（codex + dsh + claudecode + sirius）


> 决策（2026-09-10）：**完整对齐记忆能力面**，锚点覆盖四个参考上游（对齐语义，保持 daluo 原则① JSONL append-only + fold；当前记忆检索用词元重叠打分，**不引 SQLite FTS 是实现选择而非红线**——红线禁的是「当真相」，派生索引约束见 `spec/derived-index.md`；亦不引 .md 文件形态）。前版「category 三层（fact/skill/scenario）」是拍脑袋的"内容类型"，与上游真实维度不符——改为对齐上游的**正交维度**。

### 上游语义对照

| 上游 | 核心记忆语义 | daluo 对齐 |
|---|---|---|
| claudecode | type 四类（user/feedback/project/reference）+ 提取判据（WHAT_NOT_TO_SAVE）+ body 结构（Why/How-to-apply）+ drift 验证 + LLM 检索 | type 字段 + MEMORY_PROMPT 引导 + 召回验证 |
| sirius | scope 三级（global/projects/sessions）+ FTS BM25 + RetainPolicy + 自动巩固（auto_memory/dream/distill） | scope + 打分 + prune + turn-end 提取 |
| Tianshu(dsh) | 有效性窗口（validFrom/validTo/supersededBy，invalidate-don't-delete）+ confidence/source + 词元重叠召回 + secret 脱敏 | 有效性窗口 + confidence/source + 脱敏 |
| codex | citation 回指（`<citation_entries>` + `<rollout_ids>`） | 检索结果结构化回指 |

### 核心维度（对齐目标）

1. **type 四类**：user（用户偏好）/feedback（指导，Why+How）/project（进行中工作）/reference（外部指针）——替代 category。
2. **scope 三级**：global（全局 memory log）/projects（项目，现状）/sessions（EventLog 承载，session_search 检索）。
3. **有效性窗口**：validFrom/validTo/supersededBy/invalidatedAt + **invalidate-don't-delete**（失效封口不删，supersede 链找叶子）。
4. **confidence + source**：置信度 + 来源（manual/auto/dream/consolidation）。
5. **检索打分**：词元重叠 + confidence 加权（对齐 Tianshu recall）+ score floor。
6. **drift 验证**：召回用前验证（对齐 claudecode TRUSTING_RECALL）。
7. **citation 回指**：scope=sessions 命中回指会话（对齐 codex）。
8. **提取判据 + body 结构**：MEMORY_PROMPT 引导（WHAT_NOT_TO_SAVE + Why/How-to-apply）。
9. **自动提取**：turn-end 提取四类（对齐 auto_memory）。
10. **secret 脱敏**：写入前 scrub（fail-closed 丢弃纯敏感，对齐 Tianshu）。
11. **RetainPolicy**：retention + prune（对齐 sirius/Tianshu pruneMemoryStore）。

### 分阶段

- **Phase 1**（本体）：type 四类 + 有效性窗口 + confidence/source——MemoryEvent 演进（append 可选字段，零迁移），fold 投影「当前有效」叶子。
- **Phase 2**（作用域）：scope 三级——global/projects 不同 memory log；sessions 由 EventLog 承载。
- **Phase 3**（检索）：词元重叠 + confidence 打分 + score floor；drift 验证引导；citation 回指。
- **Phase 4**（提取）：MEMORY_PROMPT 引导（WHAT_NOT_TO_SAVE + Why/How-to-apply）；turn-end 自动提取四类。
- **Phase 5**（治理）：secret 脱敏 + RetainPolicy（prune）。

## 演进（Phase 1：type 四类 + 有效性窗口，commit 见 TODO）


- `MemoryWriteSchema.category` 改为 `type`（`z.enum(['user','feedback','project','reference']).optional()`，缺省 `project`）+ 加 `confidence`（number 0-1，缺省 0.5）+ `source`（enum `manual`/`auto`/`dream`/`consolidation`，缺省 manual）+ 有效性窗口字段（`validFrom`/`validTo`/`supersededBy`/`invalidatedAt`/`invalidatedReason`）。
- `foldMemoryEvent` 投影：`MemoryFact` 加 type/confidence/source/validTo/supersededBy/invalidatedAt；导出 `isCurrentFact`（无 validTo/supersededBy/未 invalidate 的叶子）。
- `remember` 工具加 type/confidence 参数；`recall`/`recallRanked` 加 type 过滤 + 默认只返回 current 叶子（`includeHistory` 可选）。
- **零迁移**：既有事件无 type/confidence → project/0.5/manual，仍是 current 叶子；老 memory log 新代码照读。

## 演进（Phase 1.5：失效**写入口**——「invalidate-don't-delete」的另外半边，2026-09-21）


**背景（这是 Phase 1 留下的一处名存实亡）**：Phase 1 把有效性窗口的**读侧**做全了——schema 字段、
fold 投影、`isCurrentFact`、`recall`/`recallRanked` 默认只返回 current 叶子。但**没有任何写入者**：
`remember` 不收这些字段，全仓也没有会设置它们的第二条路径。于是「记忆永远不会失效」在事实上成立，
而本节之前唯一验证失效的用例是**手写事件**（`memory.test.ts` 的 validTo 那条）——测的是读侧，
生产上永远走不到。**缺的判据不是「能不能过滤」，是「能不能失效」。**

**1. 新事件 `memory/invalidate`**（契约演进，join 进 `MemoryEvent` union）：
`{ seq, ts, type:'memory/invalidate', key, reason: 'resolved'|'forgotten', supersededBy?, invalidatedAt }`。

- **为什么不复用 `memory/write` + `invalidatedAt`**：fold 的 write 分支是 `facts.set(key, {...})`
  （**整条替换**），复用就得重发一遍正文——正文一旦被改写，历史就没法审计了。失效在语义上是
  **对既有事实的一次标注**，不是一次新写入。
- **`invalidatedAt` 与 `ts` 同时存在、不是冗余**：`ts` 是**落盘时刻**（日志事实），`invalidatedAt` 是
  **语义上停止有效的时刻**——可以不同（如事后补记一段历史失效），故各自独立记录。
- **契约演进法则**（写进 `foldMemoryEvent` 的注释）：加新 `memory/*` 事件 = ①加 schema ②并进 union
  ③补 `case`（`default` 的 `never` 断言把**漏补变成编译错**，不靠自觉）④补「旧日志仍能读」的同态测试；
  **既有事件字段只增不改**。

**2. `foldMemoryEvent` 的 invalidate 分支**：`{...target, invalidatedAt, invalidatedReason, supersededBy?}`
——**正文与来源一概保留**。目标不存在 → **fail loud**（与 `tool/result` 找不到 tool-call 同一口径：
静默忽略会让「我明明忘了」与「其实没忘」不可区分）。

**3. `MemoryLog.forget({ key, reason, supersededBy? })`**：三种拒绝**都在写盘之前**——①key 不存在
②已失效（重复失效是调用方状态搞错了）③schema 不过。**不留一条 fold 时会炸的事件**——这是它比
「先写后炸」多出来的价值，判据里单独钉了这条。

**4. 工具面**：新增 `forget`（`tools/memory.ts`，与 `remember`/`recall` 同一工厂注入 + scope 分层 +
报错走 error result 不抛）；`recall` 增 `includeHistory` 参数——**此前 `recallRanked` 早有这个参数，
但工具层没暴露**，于是失效条目对模型**完全不可见**（「失效 ≠ 删除」只活在单测里）。现在
`includeHistory=true` 时逐条标出 `（已失效：<原因>，被 <key> 取代）`。

**判据（+13 条）**：
- `memory.test.ts` +8：默认召回不返回 / `includeHistory` 仍返回且带 `invalidatedReason` / **正文一字不删** /
  `supersededBy` 取代链 / **重放同态**（invalidate 真进日志，restore 后与内存态相等）/ 未知 key 拒绝**且不落盘** /
  重复失效拒绝且事件数不变 / 契约 parse 5 例 / **零迁移**（只有 write 的旧日志照读）/ fold 喂未知 key fail loud。
- `memory-tools.test.ts` +5：forget 成功文案 / 未知 key → error result / 缺 key → error / scope=global 未装配 fail loud /
  `includeHistory` 标出失效原因 / `supersededBy` 取代链在历史里可见。

**变异（「规则必红过」）**：
- **M-A**（fold 的 invalidate 分支不记失效字段）⇒ **6 红**，退出码 **1**；
- **M-B**（`forget` 只改内存态、不落盘）⇒ **2 红**（正是「重放同态」与「重复失效事件数」两条），退出码 **1**；
- **M-C**（去掉「key 不存在」的前置拒绝，让拒绝退到写盘之后）⇒ **2 红**（含「拒绝且不落盘」那条），退出码 **1**；
- 还原后逐字节一致、47 全绿。

**顺带抓到的一处真缺陷**：失效标记第一版写成 `h.invalidatedReason ?? \`被 ${h.supersededBy} 取代\``
——`??` 让二者互斥，于是**取代链永远显示不出来**（取代链才是模型最可行动的信息：据此去召回新 key）。
被本笔的用例当场抓到，改成「原因与取代链都报」。

**仍缺（如实记）**：`validTo`（时间窗口封口）仍无写入口——本笔只补了「主动失效」与「取代」。
它的触发场景（「这条记忆只管到某个时间点」）目前无真实诉求，留 Phase 5 与 RetainPolicy 一起看。

## 演进（Phase 2：scope 三级，commit 见 TODO）


- `rememberTool`/`recallTool` 工厂签名 `store: MemoryLog` → `stores: MemoryStores`（`{ projects, global? }`）+ `scope` 参数（`projects` 缺省 / `global`）。
- `resolveStore` 路由 scope → 对应 MemoryLog；`scope=global` 未装配 → throw fail loud。
- CLI `restoreMemoryStores(cwd)`：project（`<项目根>/.daluo/memory.jsonl`）+ global（`~/.config/daluo/memory.jsonl`）双 memory log；autoRecall 用 `memory.projects`（项目 scope）。
- **sessions scope** 由 `session_search` 工具承担（历史会话检索，EventLog 真相）——不再单独建 session memory log。

## 演进（Phase 3：检索打分 + drift + citation，commit 见 TODO）


- **confidence 加权打分**：`recallRanked` 的 score 乘 `f.confidence`（对齐 Tianshu `score *= confidence`）——低置信度排序靠后。
- **drift 验证**：MEMORY_PROMPT 引导「召回可能是过期快照，用前验证文件/函数/flags」（对齐 claudecode TRUSTING_RECALL）。
- **citation 回指**：`session_search` 命中已带 `file#seq` 指回会话日志（对齐 codex `<rollout_ids>` 回指语义）；memory（project/global）是项目级知识，不再额外回指会话。

## 演进（Phase 4/5：提取判据 + secret 脱敏，commit 见 TODO）


- **提取判据 + body 结构**：MEMORY_PROMPT 引导补「不存可从代码/git/CLAUDE.md 派生的 + feedback/project 正文带 Why/How-to-apply」（对齐 claudecode WHAT_NOT_TO_SAVE，Phase 1 已随 type 四类落地）。
- **secret 脱敏**：`memory/scrub.ts` 正则 scrub（API key/Bearer/JWT/私钥/环境变量赋值）+ `MemoryLog.remember` 写入前 scrub，纯敏感 fail-closed 拒写（对齐 Tianshu memory-scrub）。
  - **2026-10-31 补强（上游复盘 Tianshu `1b6d7967`/`fe1bab5b`）**：旧私钥正则 `BEGIN (RSA|EC|OPENSSH|PGP|DSA|PRIVATE) KEY` 对真实 PEM 头**全部不命中**（`BEGIN RSA PRIVATE KEY` 需要 `RSA` 后立刻接 ` KEY`，而实际是 `RSA PRIVATE KEY`），且即便命中裸 PKCS#8 也只替头行、base64 主体原样落进 `memory.jsonl`。现在①私钥**整块**替换（头行 → 同型 END 尾；无 END 尾退化为只替头行、不吞后文）②补 GitHub/GitLab/HuggingFace/Slack/Stripe/Telegram/npm/PyPI 8 类 token 前缀（这些形状不带 `=`/`:`，原「显式赋值」正则看不见）。判据：`core/test/memory/scrub.test.ts`（6 种真实头 × 头+主体都替、无 END 尾退化、8 类 token、纯敏感 fail-closed 不回退）；实现改动前该文件 **16/18 红**（旧正则只过 2 条）。
- **RetainPolicy max_age**：已被有效性窗口覆盖（`validTo` + `isCurrentFact`，封口不删、召回过滤）——`max_per_type` 截断低价值，不做。
- **自动提取（turn-end 提取四类）**：`agent/auto-memory.ts` 单次 LLM 提取器（复用 run 的 llm，非 forked agent）——run 结束后按 `RunInput.autoExtract` 触发，输入「会话文本 + 提取判据 + 现有记忆（防重复）」，输出结构化记忆 JSON 逐个 `store.remember`；LLM 失败/解析失败静默（不阻断主循环）。对齐 claudecode extractMemories + sirius auto_memory。

## 演进（recall 相关性排序 + 预算滤噪，commit 见 TODO）


- MemoryLog.recallRanked：key 精确 > 前缀 > 子串 > content 命中，分降序 + seq 稳定序（保留原 recall 子串 seq 序兼容）。
- recall 工具：取 ranked 前 MAX_RECALL_HITS(8)、单条截断 MAX_RECALL_CONTENT_CHARS(400)，超限附「另有 N 条未显示（收窄 query）」——
  防命中一堆噪音全文灌给 LLM（滤噪预算，确定性排序不引 sideQuery LLM）。

## 演进（召回增强：词元/中文 bigram 重叠，commit 见 TODO）


- recallRanked 评分叠加**词元重叠**：整句命中之上，把 query 拆 latin 词元（≥2）+ CJK run（≥2，run≥3 再补相邻双字 bigram），
  fact 出现即加分（key 命中权高）；重叠≥1 即候选——真实长问句含多余词也能召回，不再「整句子串才中」。
- 新增导出 splitQueryTerms 可单测；recall（子串 seq 序）保持不变。auto 相关记忆与 recall 工具同受益。

## 演进：溯源即准入（2026-09-21，G4-19 / H#7、H§2.4#1）


**缺口**：本仓记忆早有 `source`（`manual|auto|dream|consolidation`）与 `confidence`，但 **`source` 说的是
「谁写的」，不是「依据什么」**——长期记忆里混入幻觉/过期信息时**无从判可信度**，而且没有任何闸拦「无源写入」。
参考实现 vega 的纪律是「**无溯源的字段不上画像**」，把 `Mention(doc_id, segment_id, char_start, char_end, text)`
当**冻结的一等公民**。

**修法**：`memory/write` 增加 `origin`（**来源 = 依据什么**），并把它做成**准入闸**：

| 来源 | 什么时候 | 闸 |
|---|---|---|
| `{kind:'session', sessionId, seq}` | 从**哪条会话事件的哪一步**得出的（daluo 的天然形态） | 允许；形状必须合法（非空 sessionId + 正整数 seq） |
| `{kind:'user'}`（常量 `USER_ORIGIN`） | 用户当面要求（最强的那种来源） | 只允许 `source: manual` |
| 缺 | —— | **拒绝**（fail-closed）：`无源不入长期记忆`，原因**回灌**给调用方（工具层作为 error result 给模型） |

- **机器渠道必须指向会话证据**：`auto|dream|consolidation` 配 `{kind:'user'}` 是**假溯源**
  （模型自己总结出来的东西不能借用户的名义过关）⇒ 拒。
- **两道闸**：类型层 `remember(origin)` **必填**（TS 是第一道，覆盖库内调用方）；运行时那道管
  JS 调用方/插件/脏输入（`memoryAdmissionRefusal`，**先拒、不落盘**）。
- **来源怎么来**（不让模型自报——能自报就等于没有闸）：`runner` 每 run 设一次进程内出处
  （`setMemoryProvenance({sessionId, seq})`，进程内运行态、原则①豁免），记忆工具据此构造
  `{kind:'session'}`；**没有会话时**（MCP 入口：外部客户端的人直接调工具）记 `{kind:'user'}`——
  那确实是**人**要求的写入，不是误标。自动提取（`runner` 的 autoExtract）显式给会话来源 +
  `source:'auto'`。
- **同 key 冲突裁决**（`pickMemoryWinner`，纯函数）：**取新**（语义时间 = `validFrom ?? ts`），
  相同则**取高置信**；被比下去的那条**不删**（`invalidate-don't-delete` 的同款纪律），
  它的来源进 `conflictingOrigins`（**召回时提示**：`（另有来源：会话 s1#3）`）——
  「同一 key 被两个来源各写了一遍」这件事**该被看见**：静默覆盖会让「谁说的」消失。
  同来源重复写 = 同一证据的更新，**不算冲突**（否则每次修正都报一次，噪声把信号淹了）。
- **零迁移**：`origin` 可选（老日志 fold 出 `undefined`＝**不编一个来源出来**）；旧条目仍可被新写入覆盖
  （闸只管**新写**）；老条目与新条目之间**不记冲突**（存量的「无来源」不是一种来源）。

**判据**：`core/test/memory/provenance.test.ts` 12 条——准入闸 4（★机器渠道缺会话证据 ⇒ 拒并回灌原因 /
★完全无来源 ⇒ 拒 / ★形状不合法（空 sessionId、seq=0）⇒ 拒 / 会话来源逐字进事件可审计）+
冲突裁决 4（★不同来源 ⇒ 取新 + 记下另一来源 / 同来源不算冲突 / ★回填老证据不许覆盖更晚的事实 /
★同一时刻取高置信）+ 零迁移与 schema 2（★旧日志 origin=undefined / schema 拒脏形状、收老事件）+
召回侧 2（★提示「另有来源」/ 同来源不提示）。

**变异（退出码均 1）**：**M-AG** 闸放行无来源 ⇒ 1 红；**M-AH** 机器渠道允许「用户要求」 ⇒ 1 红；
**M-AI** 冲突裁决退回「后写的永远赢」 ⇒ 1 红；**M-AK** 自动提取不给来源 ⇒ 1 红（闸把它拦下、提取静默失效）。
**等价变异（如实记）**：**M-AJ** 去掉「同来源不算冲突」的条件 ⇒ **0 红**——`净账本` 的过滤已经覆盖它，
那个条件只是把意图写明白（保留）。

## 演进：知识准入闸（essence gate，2026-09-21，G4-01 / E§2#8）


**缺口**：自动提取把 LLM 的原始产出**直接写进长期记忆**——事件性描述（「改了 X 文件」「上次这么错的」）
与拍脑袋的总结照样入库，而记忆**写进去就永远在**（占的是未来每一次召回的上下文）。

**参考实现**：Tianshu `memory/essence-gate.ts:1-19`——一次廉价 LLM 调用统一裁决
（`admit`/`reject`/`supersede`）+ 一条**结构性硬闸**（`admit` 必须带非空 `transferableTo`，
即回答得了「这条知识**可迁移到哪**」）+ **fail-closed**（LLM 不可用/超时/输出不可解析 ⇒ 不写、
宁缺毋滥，**绝不回退到正则直写**）。

**本仓做法**（`memory/essence-gate.ts` + `agent/auto-memory.ts` 的 prompt/解析 + `agent/runner.ts` 写路径）：

- **裁决字段进提取 prompt**（一次调用同时提取与自裁，不额外加一次 LLM 调用）：
  `action` / `transferableTo` / `supersedesKey` / `reason`；解析**逐项兜底**（坏值 `.catch` 退缺省，
  不因一项坏而丢整批——沿用该函数原有语义）。
- **结构性硬闸**（`applyEssenceGate`，**纯函数**）：`admit`/`supersede` 的 `transferableTo` 必须**非空且非空白**
  ⇒ 否则**降级为 reject 并给理由**（理由要能回灌）；`supersede` 必须说清取代哪个 key、且**不能是自己**；
  正文空白的拒。**LLM 说 admit 不算数**——闸是决定。
- **写路径**：`admitted` 才 `remember`；`supersede` 再走既有 `forget({reason:'resolved', supersededBy})`
  把旧条目**封口不删**（invalidate-don't-delete；旧 key 不存在则跳过——LLM 可能记错 key）。
- **fail-closed**：提取输出不可解析 ⇒ 候选列表为空 ⇒ **一条都不写**（旧行为等价于「产出直接入库」，
  闸的意义正是把这一步变成「先过闸」）；主流程不受影响（自动提取本来就是尽力而为）。
- **有意不闸 `remember` 工具那条路**（与参考实现的分歧，理由）：工具是**用户/模型当面的显式指令**
  （`source: manual`），把它丢给闸等于让一次 LLM 裁决去否掉用户的直接要求；闸的对象是
  **机器自动产生**的候选（`origin.kind === 'session'` 的 auto 渠道）。

**判据**：`core/test/memory/essence-gate.test.ts` 10 条（★缺 transferableTo 的 admit 被降级 /
空白 `transferableTo` 不算 / reject 进不了 admit / ★supersede 带被取代 key / ★缺 key 或取代自己 ⇒ 拒 /
空正文拒 / 多条逐条独立裁决 / 理由可回灌 / 纯函数不改入参）+
`core/test/agent/auto-memory.test.ts` 2 条 E2E（★三条候选只有过闸那条入库且来源仍指向会话 /
★输出不可解析 ⇒ fail-closed 一条不写且主流程正常）。

**变异（退出码均 1）**：**M-AL** 去掉结构性硬闸 ⇒ 3 红；**M-AM** supersede 不校验 ⇒ 2 红；
**M-AN** 写路径饶过硬闸 ⇒ 1 红。

## 演进：记忆是**可授权对象**且**可撤销**（2026-09-21，G4-04 后半 / A§3.2）


**缺口**：`invalidate-don't-delete` 解决了「记忆能不能失效」，没解决**「谁能动这份记忆」**。
参考语义（天枢 desktop-guide 的「授权总览」把**已知项目的记忆**与其他三类并列、**逐项可授权/撤销**）：
「对某个项目，agent 有没有记忆权限」本身是一条**用户决定**。

**本仓形态**（`memory/authorization.ts` + 装配点接线）：

| 设计点 | 做法与理由 |
|---|---|
| 授权对象 | `{scope:'project', project:<绝对路径>}` 与 `{scope:'global'}` —— **两个不同的对象，各授各的**（撤 A 不影响 B） |
| 账本落哪 | **用户设置文件**（`settings.json` 的 `memoryGrants`）：这是**用户级决定**，不该进项目日志/事件流 |
| 缺省 | **已授权**（零回归：既有用户不会因为升级突然不能记） |
| 撤销 | 显式 `granted:false` ⇒ 三个记忆工具（remember/recall/forget）**一律拒**，原因**可行动**（哪台对象、什么时候撤的、为什么、在哪恢复、何时生效） |
| 留痕 | 变更**只追加**进 `history`（含时刻与理由）；**幂等**：同一决定重复写不重复留痕（留痕只记真变化） |
| 数据 | **撤销的是通路，不是数据**：历史记忆一条不删（与 invalidate-don't-delete 同款纪律） |
| 生效时机 | 装配点读一次 ⇒ **下一次运行**生效（拒绝原因里写明） |
| 脏值 | 设置里的脏条目**丢掉**（坏值不静默当成有效决定）；缺省（读不到）= 全放行 |

**为什么在装配点读、不让工具自己读**：工具只有 input（无路径/无环境），而「用户级决定」的路径规则
（`globalSettingsFile`）在 `session/project-paths.ts`——单一来源，不散到工具里。

**判据**：`core/test/memory/authorization.test.ts` 11 条——账本 7（缺省已授权 / ★撤销 ⇒ 拒且原因可行动 /
★按对象分离（撤 A 不影响 B、global 独立）/ ★可再授权 + 留痕 / ★幂等不重复留痕 /
★脏条目丢掉 / 设置键名常量）+ 工具面 3（★三个工具一律拒且事件一条不落 / ★global 不受 projects 撤销影响 /
不注 authorization ⇒ 零回归）+ 装配点 1（★设置里撤销 ⇒ 装出来的工具直接拒、global 照常可用；
**带「必须落在临时目录」守卫**）。

**变异**：见 `TODO.md` 的「G4-04 后半落地」台账（三项）。

### 自审修正（2026-09-22）

- **自动通路也要过授权闸**（审出的严重项）：撤销后 `autoExtract` 照写、`autoRecall` 照读 ⇒ 「撤销的是通路」
  在自动路径上不成立。现 `autoRecall` / `autoExtract` 入参都带 `authorization`（装配方从 `MemoryStores` 传），
  撤销后自动注入整段跳过、自动提取连 LLM 调用都不发起（检查已前移到提取之前）。
  **2026-10-19 补齐**：TUI 入口的 `autoExtract` 此前漏传授权，已补；五处装配（run/chat/tui/server/mcp）现已一致。
- **未修（如实记，进 `TODO.md` 追加差距节）**：授权账本**没有生产写入方**（用户今天只能手改 `settings.json`）；
  出处的进程级单例（并发会话会串号）；`origin.seq` 不是当前 tool-call 那条；MCP 无会话入口记「用户当面要求」
  不可区分；撤销后**设置读失败 ⇒ 全放行**（fail-open）；essence gate 的 `rejected.reason` 在生产路径被丢弃；
  被 invalidate 的条目会被一次普通写入静默复活。

### 写入方与 fail-closed（2026-09-22，自审后的两处补口）

**①`daluo memory`（授权的唯一写入口）**：此前守卫侧写好了（撤销 ⇒ 三个工具 + 自动提取一律拒），
但**没人能写下这个撤销**——用户只能手改 `~/.config/daluo/settings.json`，等于这条轴在产物里是装饰。
现在：

```
daluo memory [ls|show|revoke|grant] [--global|--project <路径>|--all] [--history] [--reason <为什么>]
```

- 缺省作用于**当前目录这个项目**；`--global` 切全局；`ls` 列出每个对象的状态（含撤销时刻与原因）。
- 落进**用户级设置**（`settings.json` 的 `memoryGrants`），**幂等**（同状态重复写会明说「未重复记账」），
  且**下一次运行生效**（写入后的输出里写明这一点）。
- 退出码：0 成功 / 42 用法错误（与 `daluo workspace`/`queue` 同款；2026-12-11 更正：旧文误写 2）；**不需要 LLM 凭证**（与 `ls`/`usage` 同组放在凭据引导之前）。

**②设置文件损坏 ⇒ fail-closed**：`readMemoryGrantsFile` 把「读授权账本」做成**三态**——
`missing`（文件不存在＝没设过＝缺省授权）/ `ok` / `unreadable`（**存在但读不出来 ⇒ 拒**）。
为什么不能复用 `loadSettingsSync`：它把坏 JSON 吞成空设置（对 UI 设置是对的——坏一份配置不该让 CLI 不可用），
但对**授权**是错的：「读不到」与「没设过」必须分开，否则一次配置损坏就是**一次静默放行**
（而这种事当天刚真实发生过一次：`settings.json` 被写坏 ⇒ 已撤销的项目会悄悄放回来）。

**判据**：`packages/cli/test/memory-grants.test.ts` 8 条（缺省 ls 列出两对象且「没设过=已授权」 /
★revoke 落盘可审计（时刻+原因）/ ★revoke→grant 可恢复 + 同状态不重复记账 / 用法错误 ⇒ 42（2026-12-11 更正）/
★撤销后 remember 真被拒（写入方与守卫同一份账本）/ ★设置损坏 ⇒ fail-closed 含「fail-closed」字样 /
缺失 vs 完好三态 / render 纯函数）+ `authorization.test.ts` 的账本判据不变。
**变异（退出码均 1）**：**M-BB** fail-closed 退回放行 ⇒ 1 红；**M-BC** 幂等写成重复记账 ⇒ 1 红。

### 迁到**通用授权账本**上（2026-09-22，S-01 / `spec/authorization.md`）

**为什么动**：`spec/compat-security.md` §2.3 D2 的实读缺口是「授权散在档位与规则里，**既数不出来也撤不掉**」。
记忆这一份是当时**唯一**做成了对象的——S-01 把它**通用化**：同一套三态（`allow`/`deny`/**`null` 清除**）、
同一套两作用域（持久 / 仅本会话）、同一套来源（谁写的），记忆只是其中**一类**对象（`memory:project:<路径>` /
`memory:global`）。

**迁移口径（三点，判据钉住）**：

| 事项 | 做法 |
|---|---|
| 落盘键 | 新键 `authorizations`；**旧键 `memoryGrants` 仍被读**（`legacyMemoryLedger` 翻译，来源标 `legacy`） |
| 优先级 | 同键时**新账本决定优先**；旧键只补新账本没表过态的对象 |
| 命令面 | `daluo memory ls\|revoke\|grant` **一字不改**（兼容入口，写进新键）；总览新增 `daluo auth`；另加只读视图 `daluo memory show`（`G4-26`，不写账本、不看授权，只看**记忆内容**） |

**不静默失效**：老用户此前撤销过的项目，升级后**仍然被撤**——`authorization.test.ts` 与
`cli/test/memory-grants.test.ts` 各有一条**旧键兼容**判据（装配点那条是真跑：写旧键 → 装出来的记忆工具拒）。
**词面变化（如实记）**：账本条目从 `granted: boolean` 改成 `decision: 'allow'|'deny'|null` + `scope` + `source`
（判据的**性质一条没改**，改的是形状）。

### 出处改为**随调用注入**（2026-09-22，自审中项的两条一起修）

**原实现的两个缺陷**：①出处在 `tools/memory.ts` 里是个**模块级 `let`**，由 runner 每 run 设一次、
`finally` 清一次 ⇒ 并发两个会话**互相改写**，一个 run 的 `finally` 会把另一个 run 的出处清成
`{kind:'user'}`——正好写出闸要拦的**假溯源**，且永久落进记忆日志；②`origin.seq` 取的是「run 开头算一次」
的值（新会话恒为 1＝`session/created`，续跑是上一轮末条事件），**不是这次调用**。

**修法**（与 `ownershipScoped` 同款：dispatch 那一步同时握着 log 与 call）：
`Tool` 增 `provenanceScoped?: true`；`tool-dispatch` 从日志里查出**承载这条 tool-call 的
`message/assistant` 事件的 seq**，注入 `input.provenance = {sessionId, seq}`；记忆工具读它构造
`{kind:'session', …}`——**没有进程级状态可言**，也不可能串号。无注入（MCP 等无会话入口）⇒ 仍记
`{kind:'user'}`。自动提取那条路改为取**提取那一刻的最后一条事件**的 seq（不再用 run 开头的数）。

**判据**：`memory-tools.test.ts` 19 条（新增 3：★注入 ⇒ 会话+该次 seq、无注入 ⇒ 用户来源 /
★并发两次调用出处互不串号 / ★端到端：模型调 `remember` ⇒ 落盘 `origin.seq` **== 承载该 tool-call 的事件 seq**）。
**变异**：**M-BD** 关掉注入 ⇒ 端到端那条 **1 红**（退出码 1）——第一次跑时它 0 红（当时只有工具级的
「读注入」判据、没有「dispatch 真写注入」的判据），补了这条端到端判据后才红。

**仍未修（记在 `TODO.md`）**：MCP 无会话入口的来源名与「用户当面要求」不可区分。

### 无会话入口的来源：`{kind:'external'}`（2026-09-22，自审中项）

**问题**：MCP 入口（外部客户端直接调记忆工具，**没有会话上下文**）此前把写入记成 `{kind:'user'}`
＝「用户当面要求」——那是**最强**的那种来源，于是「远端客户端/模型要求的写入」与「用户当面说的」
事后**不可区分**，而它其实**没有任何会话证据**。

**修法**：`MemoryOrigin` 增第三种 `{kind:'external'}`（`EXTERNAL_ORIGIN`）：
- 工具无注入出处 ⇒ 记 `external`（不再冒充用户）；
- 人话可分：`describeOrigin` → `用户当面要求` / `外部客户端转达（无会话上下文）` / `会话 <id>#<seq>`；
- 来源相同判定：`user` 与 `external` 都**没有会话坐标** ⇒ 各自同类即同源，跨类算**不同来源**
  （所以「用户说的」与「远端客户端说的」写同一个 key 会**记成冲突**并留痕，事后可分）。

**判据**：`provenance.test.ts` 15 条（新增 ★schema 收 `external`、人话三种可分 / ★`external` 与 `user`
是不同来源 ⇒ 冲突留痕 / ★多余坐标被剥掉（zod 未知键语义，如实记））+ `memory-tools.test.ts` 的
「无注入 ⇒ external」。
**变异**：**M-BG** 无注入退回 `{kind:'user'}` ⇒ **1 红**（退出码 1）。

### 复活留痕（2026-09-22，自审轻项）

**问题**：一条记忆被 `forget`/取代**失效之后**，一次普通写入会把它**静默复活**——
`invalidatedAt/invalidatedReason` 一并消失，事后（只看投影）无从知道「它曾被判失效过、又在什么时候被谁的写入拉回来了」。

**修法**：`MemoryFact` 增 `revivedFrom?: {invalidatedAt?, invalidatedReason?, writeSeq}`——写胜出且旧那条曾失效时记下它。
**为什么不是「禁止复活」**：新证据覆盖旧结论是合法且常见的（记忆本来就该被更好的证据改写）；
本条要的是**别把这段历史抹掉**（日志里当然查得到两条事件，但投影侧不该比日志更少见——审计面补口）。

**判据**：`provenance.test.ts` 17 条（新增 ★失效后被写入 ⇒ 投影留有 `revivedFrom`（含原因与写入 seq）
/ ★从未失效过的条目**没有**复活留痕（不给正常写入挂假历史））。
**变异**：**M-BH** 不留复活痕迹 ⇒ **1 红**（退出码 1）。

### 闸的裁决留痕：`memory/extract`（2026-09-22，G4-01 自审中项）

**问题**：自动提取这一轮的**拒绝理由只在内存里**（runner 只取 `admitted`）⇒ 产物里根本看不出
「这条为什么没被记住」。而闸的核心主张正是「答不出『可迁移到哪』的不配入库」——那就必须留下**判断的痕迹**，
否则闸偏宽/偏严都无从发现（后续的闸门反馈闭环也要吃这个数据）。

**修法**：新增事件 `memory/extract`（`ignorable: true`，不进 fold/投影）：
`{admitted: [key], rejected: [{key, reason}], superseded?: [key], failedClosed?: true}`
——最后一栏把「**解析失败⇒一条没写**」与「判完都拒了」区分开。`fold` 里显式 no-op；
Web 渲染器显式表态**不画行**（诊断事实，可见面在日志与查询面）；`server.test.ts` 的事件序列判据同步。

**判据**：`auto-memory.test.ts` 12 条（新增 ★每轮提取都落 `memory/extract`：过了哪些、拒了哪些、
**理由原样落盘**（含结构性硬闸那条「可迁移」）、且 `failedClosed` 不误标）+ `server.test.ts` 序列断言。
**变异**：**M-BI** 不落这条事件 ⇒ **1 红**（退出码 1）。
**如实记**：第一次写的 M-BI 把整块 slice 掉，导致**语法错误**（vitest 报「no tests」）——那种红不算证据，
已重写成 `if (false) await log.append(...)`（语法合法、只去掉副作用）后才是一份有效证据。

## 演进（2026-10-14 第 109 批）：记忆治理四条的逐条核对（`G4-05`/`G4-06`/`G4-16`/`G4-21`）


③ 的第一批核对。**两条是「已落但 TODO 注记过期」**（本仓最常见的假待做形态：写实现没勾条），
两条明确不做并给触发条件。

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G4-05` 有效性窗口字段（validFrom/validTo/supersededBy/invalidatedAt/invalidatedReason） | **已在，且写入口齐**（TODO 注记「两个写入者都不设置」是**旧注记**）：`MemoryFactSchema` 五个字段全在（`memory/memory.ts:98-113`）；**写入**：`remember` 走 `时间戳(fact) = fact.validFrom ?? Date.parse(ts)` —— `validFrom` 不只是字段，还**决定语义时间**（回填旧证据时 `ts` 很新也不该覆盖历史）；**封口**单独立事件类型 `memory/invalidate`（`invalidatedAt` 与 `ts` **不是冗余**：前者是语义时间、后者是落盘时刻，invalidate 是它的唯一写入口）；**取代链** `supersededBy` + **复活留痕** `revivedFrom`（失效后又被普通写入覆盖时，投影侧不再比日志更少见 —— 2026-09-22 自审补口）。**有效性判定** `事实当前是否有效`（未封口 / 未被取代 / 未 invalidate）在读侧与召回过滤同一处 |
| `G4-06` 显式 forget / invalidate 工具 | **已在**（TODO 注记「全仓 0 命中」是**旧注记**）：`forgetTool`（`agent/tools/memory.ts:196-232`）——`forget` 工具走 `store.forget({key, reason, supersededBy?})`，语义是 **invalidate-don't-delete**（正文保留、可审计、`recall` 默认不再返回、需要回看时 `includeHistory=true`）；reason 闭集 `resolved` / `forgotten`；**接线**：装配处 `createSessionSearchTool` 那一列里就有 `forgetTool(memory)`（`agent/assembly.ts`），并过**授权门**（`authorizationRefusal`）。**守卫**：key 不存在 / 该条**已失效**都**抛错**（重复 forget 是调用方状态搞错，不该再落一条事件）。**为什么值得单写**：失效语义此前**只实现了读侧**、没有写入口 ⇒「记忆永远不会失效」在事实上成立（见 `forget` 工具的注释）——这正是本条的价值 |
| `G4-16` 记忆提取走「完美 fork」（同 system prompt / 工具集 / 模型 / 消息前缀）以复用 prompt 缓存 | **不做**（形态不同）：本仓的记忆提取是一次**小的专用调用**（自己的提取指令 + 候选片段），**根本不发主前缀** —— 「完美 fork」的前提是「要发同一段前缀」，而那意味着把整段历史每次再发一遍（即使命中缓存也是 0.1× **一个大数**），与我们的小调用不是同一个成本结构。**触发条件**：真出现「提取调用的成本在 `daluo usage` 里占大头」的**实测** ⇒ 那时再比两条路的总账（大前缀×0.1 vs 小提示×1），而不是照名目引入 |
| `G4-21` 记忆按 git common dir 归集（同一仓库的所有 worktree 共享） | **不做**（触发条件）：本仓项目记忆落 `<cwd>/.daluo/memory.jsonl`（`session/project-paths.ts:45-49`），而 worktree 是**隔离工作区**（`spec/workspace-worktree.md`：建在仓内 `.daluo/worktrees/<name>`、父仓不受影响）⇒ worktree 里的会话读到的是**空的项目记忆**。**这是有意的隔离**（并行子代理不该互相污染），但「记忆按仓库归集」在长任务场景下有它的道理 —— 两者的取舍取决于 **worktree 里跑的是短任务还是长任务**。**触发条件**：真出现「在 worktree 里跑长任务、抱怨失忆」的现场 ⇒ 那时按 **git common dir** 解析记忆路径（共同祖先那一份），并把「哪些派生件该共享、哪些该隔离」一次说清（`.daluo/` 下不止 memory 一件） |

---

## 演进（2026-10-14 第 110 批）：召回栈 / 卫生 / 可核对 —— 十五条（`G4-07`…`G4-26`）


③ 的第二批。**一条真改动**（`G4-26` 的 `daluo memory show`）+ 十四条收口（形态不同或不做，各带触发条件）。

### `G4-26` `daluo memory show`（**真改动**：终于能直接看「记忆里有什么」）

**缺口**：记忆是**跨会话长期存在**的东西，而此前唯一出口是**授权视图**（谁能读/写）——想核对
「模型是不是真拿到了那条约定」只能靠 `recall` 一个个词去试。

**落法**：`daluo memory show [--project <路径>|--global|--all] [--history]` 打印**记忆内容**：
每作用域一行（`[project] <文件> —— N 条`），每条一行（`key [type] 置信 … 来源 … seq …` + 正文），
失效条目在 `--history` 下**点名原因与取代者**、复活条目带 `↺`。**这句话是它一半的价值**（写进输出尾巴）：
上面列的是「**库里现在有什么**」，「模型某一轮实际看到什么」是那一轮按提问召回的注入块
（每轮 ≤5 条、会话累计 ≤20 条）—— 核对具体哪一轮要去看那条会话日志的 `context/injected`（`kind=memory`）。
「库里有」≠「模型看过」，两件事分开说。

**判据 +4**（`cli/test/memory-grants.test.ts`）：纯函数两条（列出 key/类型/置信/来源 + 必有那句区分；
默认只列当前有效、`--history` 才列失效且**点名原因与取代者**）+ 命令面两条（空作用域如实说「还没有记忆」
且坏参数**拒**而不是静默当 `ls`；端到端：`remember` ⇒ `show` 看得到，`forget` 后默认看不到、`--history` 看得到）。
**变异 3/3 真红**（默认不过滤有效性 / 去掉那句区分 / 失效态不点名原因）。

### 召回栈七条（`G4-07`/`G4-08`/`G4-09`/`G4-10`/`G4-12`/`G4-14`/`G4-15`）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G4-07` 记忆分层 / 向量检索 / 去重 | **不做（分层与向量），去重已有别的形态**：向量/语义检索在 `spec/session-search.md` 的 Out of Scope 里早有明文（要引嵌入模型依赖与另一套口径）；本仓的「去重」不是向量近邻，而是 ①**同 key 覆盖**（`folding` 里同 key 后写优先）②`conflictingOrigins`（同 key 多来源**不静默覆盖**、把冲突当信号）③准入闸按 `transferableTo` 拒不可迁移的知识。**触发条件**：真出现「同义不同 key 的记忆越积越多、召回开始互相打架」的实测 |
| `G4-08` 混合检索栈（BM25 + 向量 + RRF + tree-sitter 定义级分块 + 路径显著性） | **不做**：本仓的召回是**两条各管一类**（`session_search` = JSONL + FTS5 派生索引；`recall` = 记忆事实表），不是把多路分数融合。**触发条件**：真出现「单路召回明显不够」的**实测**（先量：命中率与「搜到了但不是想要的」的比例），再谈融合，且必须先定**融合的可复现口径**（RRF 的 k、各路权重都要有出处） |
| `G4-09` FTS5 查询构造的实战取舍（短语引号防 crash、OR-join 而非 AND-join、CJK） | **已在（有深）**：`search/gram.ts` 的 `indexGrams` = **全部单字**（含 latin，否则查 `a` 命不中 `abc`）+ **全部二元组**（相邻 ⇒ 短语可命中）；`gramMatchExpr` 把 gram 按序空格连接后**整体加引号** ⇒ FTS5 的 `OR`/`NEAR`/`*` 必然落在引号内**当数据**（不需要额外转义）；`derived-index` 的查询是 `exprs.join(' OR ')`（**OR-join**，不是 AND-join）；无可检索 gram ⇒ **返回 undefined 跳过 FTS 查询**（不造空 `MATCH` 语法错误）。判据在 `core/test/session/search-index.test.ts`（C7 那条）与 `core/test/search/gram.test.ts` |
| `G4-10` 检索结果的结构化回指（`<memory_citation>` 块 + rollout_ids/entries） | **形态不同**：本仓的回指是**可执行的坐标**而不是一个包裹块 —— 会话检索给 `file#seq`（`可用 daluo chat --resume <file>` 指回原文），记忆给 `key` + 事实 `seq`（`daluo memory show --history` 能把它连历史一起摆出来）。**触发条件**：真出现「模型认不出这种回指、抓着一句摘要当原文用」的现场 ⇒ 那时再规范一个标记块（与 `G1-35` 的三形状问题同源） |
| `G4-12` 可丢弃派生索引的物理表达（每进程一份、由 launcher 拥有） | **形态不同**：本仓索引落 `<cwd>/.daluo/index/*.sqlite`（**按仓一份、可丢弃**，`spec/derived-index.md` 的 C1–C7），句柄由装配持有并**显式暴露给宿主复用**（`AssembleToolsOutput.sessionIndex`，注释写明「宿主面该复用它，而不是各开一个句柄、各同步一遍」）；`DALUO_SEARCH_INDEX=off` 可关。**触发条件**：真出现「多进程并发写同一索引库」的现场（那时才需要 per-process 表达） |
| `G4-14` 检索排序含 IDF 与时间衰减 | **不做（今天），先量**：本仓的打分是**可解释的小口径** —— `scoreText`（整句命中加权 + 词元命中累加 + **user 角色 +1**：用户消息是意图、比助手复述更有检索价值），记忆侧是 `recallRanked`（key 精确 > 前缀 > 子串 > content 命中，再叠词元/bigram 重叠，最后乘 `confidence`）。IDF/时间衰减**不是不能做**，而是**改了排序必须有「变好」的证据**（否则就是拿感觉换手感）。**触发条件**：真出现「搜到的不是想要的」的实测（第一步：把若干条真实查询的 top-N 与人工判断摆一起比） |
| `G4-15` 「索引 + 主题文件」两层长期记忆 + 注入硬预算（索引只放一行指针、正文独立文件、前 200 行注入） | **形态不同**：本仓的长期记忆是 **append-only JSONL 事件日志**（真相）+ **按需召回**（`recall`）+ **注入预算**（每轮 ≤5 条、会话累计 ≤20 条，`MAX_AUTO_MEMORY_TURN_FACTS`/`MAX_AUTO_MEMORY_SESSION_FACTS`）—— 目的相同（**无限增长而注入成本恒定**），但不需要「索引文件 + 正文文件」这套文件结构（我们不是把记忆文件整份进货上下文）。**触发条件**：真出现「记忆库大到召回本身变慢」的实测（那时先看 `MemoryLog` 的 fold 成本，再谈索引形态） |

### 卫生与归属四条（`G4-17`/`G4-18`/`G4-20`/`G4-22`/`G4-23`/`G4-24`/`G4-25`）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G4-17` 记忆 / 内部写入的安全区 + 越界拒绝回灌 | **已在**：写入前 `scrubMemoryText`（命中 API key/密码/私钥 ⇒ 打码；**几乎全是敏感信息 ⇒ fail-closed 拒写**）；**越界/非法写入不崩**：`remember`/`forget` 抛的具名错误由工具层转成 `tool/result` 的 error 条目**原样回灌给模型**（判据里有一条真跑：撤销后 `remember` 被拒，消息里带用户写的理由与恢复办法） |
| `G4-18` 记忆的「不该记什么」负面清单 + 反直觉追问 | **半在、半不做**：「不该记什么」在**两处**已落 —— 提取提示词里的 `WHAT_NOT_TO_SAVE`（`agent/auto-memory.ts`）与**结构性硬闸**（答不出 `transferableTo` ⇒ 降级拒绝，`memory/essence-gate.ts`）；**「即使用户要求保存也要反问」不做**（那是**行为约束**，属提示词/技能层，不该由存储层猜）。**触发条件**：真出现「用户让存的东西后来证明不该存」的现场 ⇒ 先补**提醒文案**（提示词），而不是加一条拒写规则 |
| `G4-20` 后台提取的节流 / 手动写入互斥 / 并发保护 / 触发即推进窗口游标 | **形态不同**：节流 = **run 结束只跑一次**（turn 边界段，且**已中断就跳过** —— 用户按了停止不该再花一次调用）；互斥/并发 = `MemoryLog` 的 **`chain` 串行 append**（并行工具调用不会撞 seq）；「窗口游标」这个对象**没有**（真相是日志：输入是当前会话 messages、已有事实以 manifest 传入防重复，重复由 key + 准入闸拦）。**触发条件**：真出现「同一段对话被反复提取、写出一堆近义 key」的现场（先量 key 的增长曲线） |
| `G4-22` auto memory 四类（user/feedback/project/reference）+ frontmatter type | **已在**（形态不同）：`MemoryType` 就是这四类（`user`/`feedback`/`project`/`reference`），落成**事件字段** `memoryType`（不是文件 frontmatter——我们的记忆不是 Markdown 文件），`remember` 工具与提取器都写它，`recall` 可按类型过滤 |
| `G4-23` 记忆索引体积上限与超限提示（前 200 行 / 25KB，超限写入仍成功但要求重写索引） | **形态不同**：本仓**没有索引文件**（JSONL 逐行 append，写入永远成功）；「体积上限」的对应物是**注入预算**（每轮/每会话条数）与**单条正文截断**（`MAX_RECALL_CONTENT_CHARS` —— 防一条长记忆占满上下文）。**触发条件**：真出现「记忆文件巨大到影响启动/召回」的实测（先量文件大小与 `restore` 耗时） |
| `G4-24` 记忆生成的节流与卫生（后台异步、跳过活跃/短命会话、字段级 secret 脱敏、按剩余配额阈值跳过、外部上下文会话不参与） | **半在**：①后台异步 ✓（turn 边界段，心跳看护）；②**中断即跳过** ✓（`signal.aborted` 真跑查实过：按停止后不再花一次提取调用）；③**字段级脱敏** ✓（写入侧 scrub，fail-closed）；**未做的**是「按剩余配额阈值跳过」与「外部上下文会话不参与」—— **触发条件**：前者等有配额压力的实测；后者等真出现「把外部/别人的上下文写进自己的长期记忆」的现场 |
| `G4-25` 记忆按归属路由到三个层级 + 显式禁止跨层重复 | **形态不同（两层）**：本仓是**项目级 / 全局**两个作用域（`MemoryStores.projects` / `.global`），工具参数 `scope` 显式选（缺省项目）；「三层」是上游的分法，我们没有「本地/local」那一层 —— 多一层就要多一条「谁优先、冲突怎么办」，而**跨层重复**本仓靠 **key 语义 + `conflictingOrigins`**（同 key 多来源不静默覆盖）暴露。**触发条件**：真出现「需要在项目与全局之间再插一层」的实例 |

---

## 演进（2026-10-14 第 111 批）：取代链完整性（`G4-37` 真改动）+ ③ 收尾十八条


### `G4-37` 取代链的**完整性**（真改动）+ 知识链校验的边界

**缺口**：`supersededBy` 只是**一个字符串指针**。封口之后旧条目对召回**不可见**，而指针若指向一个
**不存在的 key**，这条知识就**没有家了** —— 投影里只剩「某条旧记忆说它被 X 取代」，X 却查不到 ⇒
**静默丢失**（本仓最忌讳的失败形态）。存在 `/memory` 里越久，这种洞越难发现。

**落法**：`MemoryLog.forget` 在**写盘之前**加两道硬门（与既有的「key 不存在 / 已失效」同一处）：

- `supersededBy === key`（**自指**）⇒ 拒：等价于「把自己取代掉」，知识一样消失；
- `supersededBy` 指向的 key **不存在** ⇒ 拒，并给出**可执行的下一步**：
  「先把新条目写进来、再封口旧的（顺序反过来会变成『旧的说被 X 取代、X 却查不到』⇒ 知识静默消失）」。

**两处生产路径都已核对**：自动提取那条**先写新条目再 `forget`**（`runner.ts` 里还额外判了旧 key 存在），
工具面（模型手写）那条现在会拿到一条 **error result**（回灌，不崩），且**状态没变**（旧条目仍可召回）。

**判据 +3**：`core/test/memory/memory.test.ts` 两条（悬空 ⇒ 拒 + **一条事件都不落** + 旧条仍是 current 叶子；
自指 ⇒ 拒）+ `core/test/agent/memory-tools.test.ts` 一条（工具面回灌且带下一步、状态没变）。
**变异 2/2 真红**（拆掉悬空那道门 / 拆掉自指那道门）。

**不做的那半（如实记）**：上游的 `validateKnowledgeChains` 是一次**全库扫描**（找环、找孤儿）。
本仓的 `isCurrentFact` 是 O(1)（只看本条的 `supersededBy` 是否存在，**不沿链走**）⇒ 没有环导致挂死的风险；
而「悬空指针」在**写入口**就被拦掉了（上面这道门），所以「事后全库体检」今天没有消费方。
**触发条件**：真出现「历史日志里已经存在悬空指针」的现场（旧版本写进去的，或手工改过 JSONL）⇒
那时在 `daluo doctor` 里加一条**只读体检**（报出来 + 指路），而不是加一个周期性任务。

### ③ 收尾十八条（形态不同 / 不做，各带触发条件）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G4-02` 闸门反馈闭环（admit 零召回率 / reject 复现 → 判闸门偏宽偏严） | **一半已在**：每次提取都落 `memory/extract` 事件 —— `admitted`（key 列表）、`rejected`（key + **理由原文**）、`superseded`、以及**解析失败**的 `failedClosed` 位（与「都拒了」区分开）⇒ 「闸为什么这么判」是**可回看的账**。**闭环分析不做**（今天没有消费方会按它调闸）。**触发条件**：真出现「闸长期拒得太多/太少」的现场（先统计 `memory/extract` 的 admit 比例） |
| `G4-03` 召回效能账本（adopted / rejected / contradicted） | **不做**：这要跟踪「召回之后那条记忆**有没有被用上、有没有被现实推翻**」——那需要把模型行为与记忆 id 对齐，代价与噪声都大（`adopted` 靠猜、`contradicted` 靠判官）。**触发条件**：真出现「召回质量」的具体争议（先人工看 20 次召回，能不能拿到一个可计算的信号再说） |
| `G4-11` 记忆路径的两段式逃逸防御（sanitize + realpath containment） | **没有这个攻击面（形态不同）**：本仓的记忆**不是文件树** —— 真相是一份 JSONL（`<cwd>/.daluo/memory.jsonl` / 用户级一份），`key` 只是**字段**，**从不进路径**（`rg` 可验：没有任何地方拿 key 去 `join()`）。文件路径由装配方按 `cwd`/用户目录算出来，**不来自模型输入**。**触发条件**：真出现「按 key 落成文件」的形态（例如记忆改成 Markdown 分文件）⇒ 那时**必须**补这一整套（sanitize + resolve 后 containment） |
| `G4-34` 记忆的自动注入分层（自动注入只带治理/约束类，旧问题与旧文档走显式召回） | **形态不同**：本仓的自动注入是**按本轮提问相关性**召回（`autoRecall(q)` + 跨轮去重 + 每轮 ≤5/会话 ≤20 条预算），不是按记忆**类型**分通道；类型过滤是**显式召回**的参数（`recall` 的 `memoryType`）。**触发条件**：真出现「自动注入带进来一堆不合场合的东西（例如外部资源指针、过期问题）」的现场 ⇒ 那时先定**分层的判据**（哪些类型算治理/约束类），而不是拍一个名单 |
| `G4-35` 信息素 / stigmergy（沉积与查询，半衰期 7 天，文件级「前人足迹」） | **不做**（形态特有）：它要有**多 agent 反复走同一片文件**的场景 + 一套随时间衰减的沉积层；本仓的工作集是**单会话内**的（跨会话的「足迹」= `session_search` 的命中 + git 历史）。**触发条件**：真出现「同一片代码被反复探索、每次都从头来」的实测（先量 `read` 的重复率 —— 站内自审那次是 91% 重复读，但那是**同会话内**的问题，已由压缩 + `repo_graph` 解决） |
| `G4-36` adaptive STM（意图/实体签名变化才刷新，8 轮压力重评） | **不做**：本仓没有独立的「短期记忆层」要刷新 —— 上下文是**日志的纯函数**（`fold` + `context/injected`），「要不要刷新」这件事不存在（要么追加块，要么不追加）。**触发条件**：真出现「同一份上下文反复重建、成本明显」的实测（与 `G1-29` 的触发条件是同一个） |
| `G4-39` 跨会话「角色/世界状态」由 host 主动喂给 agent | **不做**（领域形态）：这是「同一份结构化世界状态同时服务人与 agent」的产品形态（角色扮演/世界模拟类），本仓的对应物是**项目规范文件 + 记忆 + 目标/任务板**这三样。**触发条件**：真出现「host 有一份状态、想让 agent 每轮都看到」的实例 ⇒ 走 `context/injected` 的**新 kind**（扩展点已留），不要另造一条注入通道 |
| `G4-41` 负面清单式风格约束（禁用词表 + 「太圆满 = AI 味」，出现即失败） | **不做**（词表形态）：本仓对「风格漂移」已经有**可计算的指标**（`G4-40`：7 形态维零词表特征 → 归一化 → `1−余弦`，基线固定首 N）；**禁用词表**是领域特定的（同一份词表换个产品就是噪声），要的话应该由**用户的规范文件**给出。**触发条件**：真出现「词表约束确实有用」的实例 ⇒ 作为**用户规范文件里的一条**（走既有的项目文档注入），不内建 |
| `G4-42` 多路召回合并 rerank（结构化/summary/vector/timeline 四路 → 合并 → 限流） | **不做**：与 `G4-08` 同一条裁定（先要「单路不够」的实测 + 可复现的融合口径）。**触发条件**：同 `G4-08` |
| `G4-43` contextual embedding（先让 LLM 写 20–40 字上下文前缀再 embed） | **不做**：前提是**用 embedding 检索**（本仓不引嵌入依赖，`spec/session-search.md` Out of Scope 有明文）；而且它要给每个片段**多付一次 LLM 调用**。**触发条件**：真引入向量检索时一并评估（那时先量：加了上下文前缀，召回到底好多少） |
| `G4-44` 标注即 few-shot 即测试集（用户标 5–10 个 chunk，同时当 prompt 与 test case） | **不做**（工作流形态）：那是「标注 → prompt → 回归测试」三合一的产品工作流；本仓已有的是**可复现的评测骨架**（`spec/eval-harness.md`：内置用例集真跑会话）。**触发条件**：真出现「用户愿意手工标几十条来校准检索」的实例 |
| `G4-45` 名归一：权重驱动正名选择 + 只认用户别名集、拒绝 LLM 抽的 aliases | **不做**：本仓的「同一件事两个 key」问题走**两条更硬的机制** —— ①`supersededBy` 取代链（+ 本片的完整性门）②`conflictingOrigins`（同 key 多来源**不静默覆盖**）。**「权重驱动正名」需要跨会话的权重账**，那是先有向量/统计底座才谈的事。**触发条件**：真出现「同义不同 key 越积越多」的实测（与 `G4-07` 同一个触发条件） |
| `G4-46` 领域插件注册表（entry points + 配置 + 热重载，内核领域中立） | **已在（形态不同）**：本仓的插件体系是 **cordis fiber + 配置里的 entry**（`spec/plugin-system.md`：`{id, name|plugin, config?, disabled?}`、audit 三态 `loaded`/`pending`/`failed` 且 pending 会**抛出并列出缺哪个服务**）；**热重载不做**（上游那 1300 行是「带热重载与写回的配置编辑器」，要 Node internals）—— 形状已兼容（真要做，entry 里加 `group` 即可）。**触发条件**：真出现「必须不重启就换插件」的实例 |
| `G4-47` 知识图谱 / 实体画像（Mention 冻结模型，属性字段必挂原文出处） | **不做**：本仓的「出处」要求是**记忆级**的（`origin` = 会话 id+seq 或用户要求，无源拒写）而不是**属性级**的实体画像；建实体图谱要有**领域本体**，那是另一个产品。**触发条件**：真出现「同一个实体散在几十条记忆里、需要合并视图」的实例 ⇒ 那时先做**只读的聚合视图**，而不是写一张图谱 |
| `G4-48` 文件访问偏好引擎（Physarum 黏菌 + 传播激活多跳衰减） | **不做**（算法形态）：它是「用生物启发算法学文件热度」的探索；本仓的可解释替代是**统计 + 明确来源**（`repo_graph` 的结构、`session_search` 的命中、`daluo usage` 的调用分布）。**触发条件**：真出现「热点文件排序明显不对、且统计口径解释不了」的现场 |
| `G4-49` 代码图（Meridian SQLite 符号图 + 框架特化抽取） | **已在（形态不同）**：`spec/code-graph.md` 的 `repo_graph`（SQLite FTS5 派生索引 + 导出符号 + 四种 import 边；本片前的第 108 批刚给它补了**盲区输出**）。**不做**的是**框架特化抽取**（Next.js/React 那类约定需要按框架写规则）。**触发条件**：真出现「按框架约定生成的路由/组件在索引里看不见」的实例 |
| `G4-50` 外科手术式上下文整形（per-file ≤20%、测试 ≤15%、低置信诚实标注） | **形态不同**：本仓的上下文整形是**结果预算 + 逐块上限 + 溢出落盘**（`G2-19`/`G2-33`/`G1-38`）—— 按**单次工具结果**限，而不是按「文件占比」限（我们没有「把一堆文件塞进一个上下文」的形态）。**触发条件**：真出现「某类内容按比例挤占」的现场 |
| `G4-51` `repo_graph` 的 impact 模式（传递影响面 + 应跑测试） | **一半已在（形态不同）**：`who-imports` 给**直接**依赖方（影响面一阶），`flow` 给**双向传递可达**（有界，防环）⇒ 「传递影响面」这个能力已有查询形态。**「应跑测试」不做**（那要靠命名约定/覆盖率数据猜，猜错的代价是假绿），**触发条件**：真出现「改一处、漏跑测试」的实例 ⇒ 那时**先看覆盖率数据有没有**（没有就先接覆盖率），而不是拿文件名猜 |

## 演进（2026-10-19 自审 P1/P2 收口）：并发、容量、召回、留痕


来源：`spec/a4-memory-review.md` 的问题清单。P0（授权闸）已于同一日修完；本节是**清单里能在今天修扎实的那几条**，
以及**明确不修**的两条各自的理由。每条都带判据与**变异验证**（改坏 ⇒ 判据必须红）。

**分工（两份文档各管一段，别互相抄）**：评审快照（`a4-memory-review.md`）记「当时看到了什么、判了什么」，
**冻结不追改**；本节记「最后怎么修的、怎么验的、边界在哪」，是这些条目的**唯一施工记录**。
评审那边每条只留一句指针指向本节的编号。

### ① 跨进程并发：锁文件 + 写前追平 + 读前 refresh（P1）

- **问题**：`chain` 只串行化**同一实例**；两个 daluo 进程写同一份项目记忆时，各自按「内存末条 `seq` + 1」算
  ⇒ 算出**同一个 seq**。JSONL 行结构不会坏，但「seq 单调」这条审计假设破了，稳定排序也跟着乱。
- **修法**：
  1. `带记忆锁`：写前用 `open(<file>.lock, 'wx')` 原子创建锁文件互斥；抢不到等（合计约 1s）；
     等满仍抢不到 ⇒ **fail loud**（宁可这次写入失败，也不落一条可能撞号的事件）。
  2. **写前追平磁盘**（`追平盘上`）：抢到锁后按 `stat` 与「已知字节」比，变了就重放——`seq` 必须按**磁盘**末条算，
     同时把别的进程刚写的事件折进本进程投影（否则连 `recall` 都看不到它们）。
  3. **读前 refresh**（`refresh()`）：`recall`/`recallRanked` 是**同步纯读**（被大量同步路径调用，为一次 stat 全改 async 不划算），
     改由「要最新」的入口显式调用——模型主动检索的 `recall` 工具前 refresh 一次；自动召回是每轮热路径，**不问磁盘**。
  4. **陈旧锁**：持锁进程被强杀时 `finally` 跑不到 ⇒ 锁文件留下。按 mtime 判 10s，超过作废重试
     （不做的话一次崩溃就把该项目记忆的写入永久锁死）。
- **判据**：`concurrency.test.ts`（两个实例共写 5+5 条 ⇒ 磁盘 seq 恰为 1..10 且唯一；写完能互相看见；
  forget 按磁盘最新判不误报「找不到」；锁文件在 ⇒ 等满 fail loud 且**一条都没落**；陈旧锁 ⇒ 照常写入）。
- **变异**：去掉锁 ⇒ 撞号判据红 + 锁占用判据红（2 红）；去掉追平 ⇒ 3 条判据红。
- **仍然的边界（如实记）**：锁是**本机**的（`wx` 创建的文件锁，NFS 上语义不可靠）；跨机器的共享目录不在保证内。

### ② 单条正文上限：写入 2000 字 + 注入按条 400 字（P2）

- **问题**：`memory/write` 的 `content` 只有 `min(1)`。一条两万字的「记忆」进库后，自动召回把它拼进
  **同一个 4000 字符的 context 块**，而块是从**尾部**截断的 ⇒ 同块里排在它后面的那几条（往往正是需要的）被整段砍掉。
- **修法**（两层各管一段）：
  - 写入侧 `MAX_MEMORY_CONTENT_CHARS = 2000`：超了**拒绝**并说清怎么办（拆条 / 记忆只记 key + 长文留在仓库里）。
    拒绝而不是截断——截断是**静默丢内容**，而记忆正被当作长期事实读。
  - 注入侧 `MAX_AUTO_RECALL_FACT_CHARS = 400`（`truncateAutoRecallFact`）：兜住**存量日志里的超长条目**
    （那些改不动），超长时带「已截断，全文用记忆检索看」——不是无声地少一截。
- **判据**：`concurrency.test.ts`（2001 字拒、2000 字过、拒写在落盘之前）+ `auto-recall-fact-limit.test.ts`
  （纯函数三条边界 + 真跑一轮：一条 1500 字 + 一条短条目，短条目**仍在**、长条目带已截断、整块 < 1500 字）。
- **变异**：去掉写入上限 ⇒ 1 红；让 `truncateAutoRecallFact` 原样返回 ⇒ 2 红。

### ③ 自动召回的 query：短句回溯上文（P1）

- **问题**：query 只取**最后一条** user 消息。多轮任务里当前句常常是「继续」「修一下」——按这种句子做词法召回，
  命中的全是碰巧含这几个字的条目，**真正相关的约定一条都召不回**（整轮召回 = 0）。
- **修法**：抽 `autoRecallQuery`（纯函数）——末条够长（≥ `短句上限` 12 字）就**原样用它**（与旧行为逐字一致，
  零回归：句越长词元越散，拼上文只会稀释排序）；不够才往前补最近 `回溯条数` 3 条；总长封顶 1200 字并**保留尾部**。
- **判据**：`auto-recall-query.test.ts`（7 条边界：完整提问不回溯 / 短句回溯 / 回溯条数上限 / 带图消息不进 query /
  非 user 不看 / 空句跳过 / 超长保留尾部）+ `auto-recall-shortquery.test.ts`（真跑两轮同一 logFile：
  第二轮只说「继续」，第二轮的注入账 `used=1`、`injected={test-cmd}`）。
- **变异**：query 改回「只取末条」⇒ 纯函数 2 红 + 集成 1 红。
- **第一版判据是假绿的（记下来）**：集成测试最初断言「第二次请求的 messages 里有没有 `test-cmd`」——
  第一轮注入的块作为 `context/injected` 事件留在日志里、会随历史投影进第二次请求，**恒真**。
  改成看**本轮的注入账**（`used/injected`）才有区分度。

### ③-b 自动召回的 query 曾从第二个请求起变成「上下文块」（2026-11-11）

- **问题**：`autoRecallQuery` 吃的是 **wire 形态**（`to-llm` 折出来的 `ChatMessage[]`），而 `fold` 把
  `context/injected`（日期 + 技能清单 + 工作区状态，动辄上千字）也投影成 **`role: 'user'`** 的字符串消息，
  只多一个 `source: 'context'` 标记 —— 那个标记在 wire 形态里**已经丢了**。于是：
  - 第一个请求：log 里只有真提问 ⇒ query 正确；
  - **第二个请求起**：块被追加在提问之后 ⇒ 「最后一条 user 消息」= 那个块 ⇒ query 与这一轮问什么**彻底无关**，
    召回改成按技能清单的措辞碰运气。短句回溯时更糟：回溯出来的三条里混着整块上下文。
- **怎么发现的**：不是读代码读出来的，是消融实验的一条**读反了**。`eval/suites/memory/15`（同义改写，
  设计上「提问与记忆零词面重叠」）在 r7 里判 `有` —— 开组注入了 `release-checklist`。离线用真
  `foldSession` + 真 `recallRanked` 重放那次会话的日志，query 是 1200 字的上下文块尾巴，
  命中的词来自技能清单里的「测试/文档」，**不是用户的提问**。⇒ 那条 `有` 是假归因。
- **修法**：入参改成**折叠态**（`log.state.messages`，那里有 `source`），并显式跳过 `source === 'context'`。
  口也因此统一：query 现在与「人说过的话」同源，而不是与「发出去的消息」同源。
- **判据**：`auto-recall-query.test.ts` +2 条（末条是块时 query 取真人那句；回溯不被块占额度）+
  `auto-recall-shortquery.test.ts` +1 条端到端（技能描述**故意**带「测试/文档」、提问零词面重叠 ⇒
  第二轮注入必须为 0）。
- **变异**：去掉 `source === 'context'` 过滤 ⇒ 纯函数 2 红；调用点改回 `chatMessages` ⇒ 端到端 1 红。
- **第一版判据是假绿的（记下来，和 ③ 是同一族）**：端到端里第二轮提问写成了 14 字的长句 ——
  长句不回溯，末条 user 就是提问本身，两种实现**无法区分**。改成短句「继续」之后才红
  （回溯正是让上下文块混进 query 的那条路径）。
- **连带读数**：`15` 修好后从 `有` 翻成 `漏召回`（本来就是它的设计意图）；`04` 不变（`漏召回`）；
  `01` 不变（`有`）。
- **同一族的第二处（学习侧）**：`packages/memory/src/auto-memory.ts` 的 `messagesToText` 也按
  `role === 'user'` 取全部消息喂给提取器 —— 上下文块于是被当作「用户说过的话」送进闸，
  日期与技能清单都可能变成「值得长期保留的记忆」候选。同样加 `source === 'context'` 过滤，
  判据 `auto-memory.test.ts`「动态上下文块不进提取输入」（看**真正发出去的 prompt**），变异 1 红。
- **同一族的第三处（循环检测侧，自审时顺着 `role === 'user'` 扫出来的）**：
  `session/scheduler/steps/text-loop.ts` 的 `extractTextRuns` 用「最近一条非纠正的 user 消息」当回合起点 ——
  上下文块于是被当成「用户开了新回合」。自动召回在某一轮**中间**注入了记忆时，块就夹在 assistant 段之间，
  回合窗口被截到块之后 ⇒ `triggerCount` 那几段重复看不见了。方向是「**召回越活跃，循环检测越哑**」，
  而且哑得无声。修法同样是跳过 `source === 'context'`；判据 `text-loop.test.ts`「★ 上下文块不隔断回合」，
  变异 1 红（去掉那行 ⇒ 只剩 2 段、`detectTextLoop(…, 3)` 判否）。
- **仍未清的消费方（已查，都不构成缺陷）**：`session/compaction.ts` 与 `cli/src/tui/sessions.ts` 与
  `web/{App,retrySend}` 早就按 `source` 过滤；`context-budget.ts` 数块的字数是对的（块确实占预算）；
  `session/search.ts` 给 user 消息 +1 分会让块正文也能被搜到（噪声，不是错）；
  `cli/src/ls.ts` 的 `summarize` 取**最后一条**消息（通常是 assistant），只有「注入完就中断」的会话才可能
  把块当摘要显示 —— 记在这里，没改。
- 四处是同一根因：**`fold` 把系统注入投影成 user 消息，消费方必须自己看 `source`**。

### ④ 提取失败留痕：`memory/extract.error`（P2）

- 见 `spec/session-event.md`「演进：`memory/extract` 增加 `error`」。判据 `auto-extract-error.test.ts`（2 条），
  变异（去掉那段落盘）⇒ 1 红。

### ⑤ 规模可观测：`daluo memory show` 报事件数与体积（P1 的第一步）

- **问题**：`restore` 是全量重放，日志只增不减，而**没有任何出口**能看出「它长到多大了」⇒「要不要归档/派生索引」
  这件事根本没有可观察的触发条件（评审的裁定也是「先加可观测」）。
- **修法**：`memory show` 每行从 `—— 12 条` 变成 `—— 12 条（日志 47 个事件 / 32 KB）`。
  拿不到规模（文件不存在/读不出来）时**只说条数**，不编数字（与其余「如实表达」同一口径）。
- **判据**：`memory-grants.test.ts`（规模三件套 + 拿不到时不编）；变异（不显示规模）⇒ 1 红。
- **仍然不做（带触发条件）**：GC / 派生快照 / 归档。触发条件 = 「restore 明显拖慢启动」或日志到数十 MB；
  届时的快照**只能是可丢弃派生件**，不能成为第二真相。

### ⑥ 两条**不修**（写明理由，免得被当成漏项）

- **global 不参与自动召回/自动提取**：保持现状。跨项目知识的噪音与串味风险高于收益，显式 `recall(scope='global')`
  更稳；这与「④ 别把 global 默认自动注入」的裁定同一条。用户可见面已经在 `memory show` 的尾部说明里区分
  「库里有」与「模型那轮看到了」。
- **非 TTY 默认信任目录**：保持现状（CI 里挂起比自动注入的风险更常见）。这是**有意的取舍**，不是遗漏；
  真要收紧得先给出 `--trust` / 环境变量的形态，否则 CI 就跑不动。风险归属写在 `trust.ts` 的注释里。
- 另：**召回是词法匹配的天花板**（P1）也不动 —— 评审的裁定是「先建 20 条 query 的人工基线、量 recall@5，
  再谈 embedding/派生索引」。今天没有基线，改排序权重就是拿感觉换手感。

## 演进：提取那次调用的**账**（`P1-39` 步一，2026-10-21）


**取证起点**：`P1-39` 原题是「提取走完美 fork、复用主前缀缓存」。取证时先撞到的是更基础的一层
——**这笔调用根本没有账**。

- `extractMemories` 发的是 `[{role:'user', content: buildExtractPrompt(...)}]`：把所有历史
  `messagesToText` 拍平成**一条** prompt。与主请求的「system + 全部工具往返」**前缀完全不同**
  ⇒ 结构上**必然 0 命中**主前缀缓存（不是「命中率低」，是不可能命中）。
- 而 `memory/extract` 事件此前只有 `admitted`/`rejected`/`failedClosed`/`error` —— **没有 usage**。
  `daluo usage` 只消费 `message/assistant.usage` ⇒ 唯一的账单出口**系统性少算**每一次提取。
  同族的 `verify/verdict` 早就带 `usage`（`schema.ts:481`），这里是漏网的那个。
- 现场量级：本仓 78 个会话里有 **68 次** `memory/extract`（其中 42 次有采纳、16 次失败闭合）。

**修法（本片只做「可见」，不改请求形态）**：

1. `extractMemories` 返回 `ExtractOutcome { memories, usage?, model? }` —— 把账**与产物绑在同一个
   返回值**上（调用方无法「忘了记」）。
2. `memory/extract` 事件加可选 `usage` + `model`（零迁移；provider 未回则**不写**，不伪造 `{0,0}`）。
3. `sumSideCalls(events)`：**旁路口径**的聚合原语（`session/usage.ts` 末尾追加，来源登记在
   `旁路事件` 一处）。**绝不并进 `sumUsage`** —— `requests` 是对话轮，是命中率与「平均每轮」的分母，
   混进旁路调用会让那个口径失真。
4. `daluo usage` 读侧真的消费它：每会话一行「旁路调用 N 次 …」，合计处单列一行 `旁路：…`。
   **没有旁路调用就整行不出现**（不显示 0）。

**判据**（core 3 条 + cli 3 条）：

- `sumSideCalls`：有账记数；没账时 `calls` 加而 `withUsage` 不加（「调用发生过」与「拿到账」分开）；
  同一条序列上 `sumUsage` **一点不变**（分母不混）；缓存没报保持 `undefined`
- CLI：报表带 `sideCalls` 且渲染出「旁路调用」行（**不被读侧丢掉的死字段**）；阴性对照（没有旁路
  调用时整行不出现）；没拿到 usage 时仍报次数并如实说「几次没账」
- `auto-memory.test.ts`：`out.usage`/`out.model` 与记忆同返；provider 不回 usage ⇒ 返回里没有 usage
- `auto-memory.test.ts` E2E：真跑 `AgentRunner` ⇒ `memory/extract` 事件带 `usage.promptTokens`

**变异 5/5 真红**：① runner 不落 `usage`/`model` ⇒ 事件那条红；② `extractMemories` 不返回 usage
⇒ 单元 + E2E 两条红；③ provider 未回时伪造 `{0,0}` ⇒ 阴性对照红；④ CLI 读侧不接 `sideCalls`
⇒ 3 条红；⑤ `sumUsage` 也认 `memory/extract`（混口径）⇒ 对话合计那条红。

**边界（如实记）**：

- **复用暖前缀（原题的本义）没做**：它要求把「主请求的 system + tools + messages 前缀」带到 turn
  边界，而现在 `chatMessages` 是 `request-step` 的局部量、runner 侧拿不到 ⇒ 要先给 `stepCtx` 暴露
  `lastRequest`。这一步的收益**依赖先有账**（68 次 × 每次全量历史，值不值要算过），所以顺序是
  「先可见、再决定」。重估条件：`daluo usage` 的「旁路」行显示提取 token 占比可观（≥10%）。
- **钱（定价口径）没并**：`costForEvents` 的 `CostUsage.requests` 语义是「对话轮」，把旁路调用归到
  同一行会让平均每轮成本失真。提取事件已带 `model`，将来加独立成本档是纯读侧的事。
- **`failedClosed` 的成因分布没查**（68 次里 16 次）：那是「解析失败」的频次问题，与本条（成本可见）
  无关。→ **已查（2026-10-23），结论是它几乎全是假警报**：见本节末尾「三种空结果」。

**2026-10-23 追加：旁路那行的「没账」不许一锅端**。按新量（85 份会话 / 74 次 `memory/extract`）
重核了这段的读数：`withUsage` 只有 6，其余 **68 次没有用量账**——旧文案一律印
`旁路调用 74 次（其中 68 次没拿到 usage）`。**取证后 68 次的成因不是一种**：

- **65 次是早于用量字段的老日志**：`usage` 是 2026-10-26（`P1-39` 步一）才落的盘，
  这 68 条事件的 `ts` 全在 2026-10-15 ~ 10-20，而带账的 6 条全在 10-26 同一天。它们**当时就没写这个字段**，
  不是 provider 没回。
- **3 次是 `error`**（提取那次调用自己抛了）。
- 顺带纠正一个易读错的归因：`memory/extract` 的写入口只有两处（`runner.ts` 的提取成功路径 +
  `recordExtractFailure`），**没有「纯规则提取」这条路**——所以每一个 `memory/extract` 都对应一次
  真的 LLM 调用尝试，「68 次没账」里没有一次是「压根没调用」。反过来也不能推断 provider 在偷懒。

修法（原案）：`SideCallTotals` 加 `errored`（`error` 字段存在即计数），文案改成
`旁路调用 N 次（其中 M 次没有用量账，含 K 次调用抛错）`。**只报「没有用量账」这个事实，不给原因**——
三种原因里只有抛错在日志里可判，另外两种（字段尚未存在 / provider 静默）读侧分不开，
硬归因就是让人去查错的地方（同 `spec/session-event.md` 归因节那句：混成一个数，用户会去查 provider）。

> **二次修正（同日，见下节「三种空结果」）**：这个 `errored` 已经从 `SideCallTotals`（账的口径）
> 挪进 `ExtractResultTotals`（结果的口径）——账行只说账，抛错在「提取结果」行里单独现身，
> 同一个数不在一屏出现两次。

- 判据：core 加「没有 usage 且没有 error（老日志）⇒ 只进 `calls`、不进 `withUsage`」；
  CLI 拆成两条——无账形态（含「没有用量账」、**不含**「抛错」与旧文案「没拿到 usage」）、
  调用真抛错形态（账行不提它；结果行 `抛错 1`，且**全屏「抛错」只出现一次**）。
- 变异：`errored` 不计数 ⇒ 2 红；文案退回「没拿到 usage」⇒ 2 红。
- 顺带（同一条「缺账不当 0」）：**一次账都没有时不印那三个 0**。真日志里那份 33 次提取的会话原来印
  `旁路调用 33 次（…）  prompt 0  completion 0  合计 0 tokens`——空集合求和冒充「花了 0」，
  现在印 `无 token 账`（判据：`/旁路调用 1 次[^\n]*无 token 账/` 且**不匹配** `合计 0 tokens`；变异 ⇒ 1 红）。

## 演进：`failedClosed` 是一条假警报 —— 三种空结果（2026-10-23）


**上节留的取证起点**（「`failedClosed` 的成因分布没查」）查完了，结论比预期严重：
**它不是「偶发解析失败」，它几乎不成立**。真日志（85 份会话）里 74 次 `memory/extract`：

| 形态（按事件字段判） | 次数 |
|---|---|
| 有产出（`admitted` 非空，其中 10 次带 `superseded`） | 44 |
| 判完都拒了（`admitted` 空、`rejected` 非空） | 10 |
| **`failedClosed: true`**（号称「解析失败」） | **17（23%）** |
| `error`（那次 LLM 调用自己抛错） | 3 |

**取证**（`.scratch/extract-failedclosed/probe.ts`，真网关 / deepseek-flash，跑两轮共 14 次
真调用、复用含 `failedClosed` 的真会话当输入）：**0 次解析失败**——8 次 `[]`（合法空数组）、
5 次 1 条、1 次 2 条；同一会话两轮还会在「空 ↔ 1 条」之间翻转。也就是说那 17 次里**没有一次是解析失败**。

**根因不是「模型乱输出」，是写侧把一个值当了三种事实**。`parseExtracted` 无论哪种失败都返回 `[]`：

1. **模型合法地答了 `[]`** —— prompt 里明写「没有值得记住的就输出 []」，这是**结论**不是故障；
2. **输出解析不出来**（`parseStructured` 不 ok）；
3. **数组非空但每一项都不合 `MEMORY_ITEM`**（给了 N 项全废，输出真用不了）。

而 `runner` 用 `提取结果.memories.length === 0` 反推 `failedClosed` ⇒ ①②③ 全塌成「fail-closed」。
`failedClosed` 还**没有任何读侧消费方**（只有两条测试引用它）：一个报着不存在故障的诊断字段，
比没有它更坏——读的人会去查一个没有的问题（同 `spec/session-event.md` 归因节：混成一个数，用户会去查错的地方）。

### 修法

- **写侧**：`parseExtracted` 返回 `{ memories, 形状 }`，`ExtractShape = 'parsed' | 'empty' | 'unusable'`；
  形状 → 标志位的**唯一映射**是 `extractFlags(形状)`（`auto-memory.ts`，与类型放一起）：
  `unusable ⇒ failedClosed`、`empty ⇒ emptyResult`、`parsed ⇒ 都不写`。「判完都拒了」也不写标志
  ——它的证据是 `rejected` 非空，同一件事不许有两种写法。
- **事件**：`MemoryExtractSchema` 加 `emptyResult: z.literal(true).optional()`（只为 true 时写，
  与 `failedClosed`/`cacheUnattributed` 同风格）；`failedClosed` 的语义收紧成「**真·输出不可用**」。
  零迁移：老日志里那 17 条照旧是 `failedClosed`，不追改（那是历史事实，改了才是伪造）。
- **读侧**：`sumExtractResults(events)`（`session/usage.ts`）把五档一次数清（互斥，**之和 + `unlabeled`
  = 事件集里 `memory/extract` 的次数**——不是 `sumSideCalls().calls`，那个分母还含
  `compaction/summary`，见 `spec/session-event.md` 2026-10-31 那节；判据里钉了这个不变量）；
  `daluo usage` 末尾多一行**只出合计**的
  `提取结果：74 次——有产出 44 · 判完都拒了 10 · 模型判无内容 0 · 输出不可用 17 · 抛错 3`。
  - **逐会话不印**：账是「这个会话花了多少」（逐会话有意义），结果分布是总体统计，85 行会把它淹掉。
  - **「输出不可用」非 0 要带免责**：老日志那一档混着历史空数组（当时没有 `emptyResult` 字段，分不开）。
    不交代，读者会把 17 读成 17 次解析失败——而探针 14 次 0 次失败。
  - **抛错挪口径**：它原来挤在账行（`其中 68 次没有用量账，含 3 次调用抛错`），一个数在两种口径里各出现
    一次。现在账行只说账，抛错在结果行单独现身。
- **`unlabeled`**：既没产出也没任何标志位的（老日志/字段不一致）**单列，不并进任何一档**——
  实测 85 份里 0 条，但「0 条」只有在它真被数时才可信。

### 判据（core 7 条 + cli 6 条）

- core `extractMemories`：`[]` ⇒ `empty`；非法 JSON ⇒ `unusable`；**非空数组但每项都不合 schema ⇒ `unusable`**
  （这条是新语义的分水岭：给了 N 项全废，不是「没什么好记」）；有 1 条能用 ⇒ `parsed`。
- core E2E：模型答 `[]` ⇒ 事件 `emptyResult: true` 且 **`failedClosed` 未定义**；输出不可解析 ⇒
  `failedClosed: true` 且 `emptyResult` 未定义。
- core `sumExtractResults`：五档各进各的；**五档 + 未标注之和 = 事件集里 `memory/extract` 的次数**
  （划分不重不漏）；
  既带 `error` 又带 `failedClosed` 时只算抛错（同一件事不数两次）；事件集里掺一条 `compaction/summary`
  ⇒ 分档总数不变、`sumSideCalls().calls` 恰好大 1（两个分母不同，2026-10-31 合并时补的判据）。
- cli：五档并列出现在**同一行**且数字对得上；只带 `emptyResult` ⇒ 输出不可用那档是 **0** 且**不带**免责；
  `unusable > 0` ⇒ 免责里点名字段与日期；一次提取都没有 ⇒ 整行不出现；多份会话**只印一次**；
  `未标注` 单列。

**变异 5/5 真红**：① 空结果不再区分「全项被丢」⇒ 「每项都不合 schema」那条红；
② `extractFlags` 把 `empty` 也写回 `failedClosed` ⇒ E2E「合法 `[]`」那条红；
③ 把 `emptyResult` 并进 `unusable` 档 ⇒ core + cli 共 4 条红；
④ 去掉老日志免责 ⇒ cli 免责那条红；⑤ 改成逐会话印 ⇒ 3 条红（含「只印一次」与阴性对照）。

### 边界（如实记）

- **老日志那 17 条仍然是黑的**：`failedClosed` 已经在盘上了，读侧无法反推它们当时是空数组还是真失败。
  重估条件：新日志（带 `emptyResult`）攒够样本后，若 `输出不可用` 仍然 > 0，那就是**真**解析失败，
  再去查 prompt / `responseFormat: json_object` 的兼容面（`spec/llm-transport.md` 演进「response_format 开关」）。
- **`error` 与 `failedClosed` 的优先级**：抛错时事件里不会有形状标志（那轮压根没拿到输出），
  读侧仍按 `error` 优先判档，只是防「两个字段都被写上」的不一致。
- **不追改历史日志**：`memory/extract` 的 `ignorable: true` 语义不变（纯诊断、不进 fold），
  所以这次修法**不影响任何 fold 投影与会话语义**，只影响 `daluo usage` 的最后两行。

## 演进：人格记忆隔离（2026-11-01）


### Problem Statement

`--persona` 会话的 autoExtract 把「助手以『小罗』persona 运行」写成 user 记忆
（`.daluo/memory.jsonl` 的 `assistant-persona-xiaoluo`）；缺省编程会话的 autoRecall 注入它 ⇒
回缺省人格时模型仍演「小罗」。2026-11-01 真实冒烟在 `s-1793534188378.jsonl` 复现（`context/injected` 带该条）。

### 决策

1. **记忆条目带归属**：`MemoryFact` / `MemoryWriteSchema` 加可选 `persona`（人格 id）。旧日志没有该字段 ⇒
   fold 后全部落进「公共记忆」，**零迁移**。
2. **一条可见性判据**（`personaVisible(fact, filter)`）：
   - 缺省人格（`{}`）：只看到**无签名**的公共记忆；
   - 人格会话（`{ persona: id }`）：公共 + 自己的；别的人格记忆不可见；
   - 不传 filter：不过滤（管理视图 / 测试 / 旧调用零回归）。
3. **写入与失效同样划界**：`remember` 覆盖 / `forget` 失效同 key 时，若归属不同 ⇒ fail loud
   （`MemoryLog: key 'x' 属于…，…不得覆盖（人格记忆隔离）`）。否则 key 是语义键，人格 A 会静默改掉 B 的记忆。
4. **三处同一口径**：`MemoryLog`（store 层）、工具层（`MemoryStores.persona`）、runner（`RunInput.personaId`
   → autoRecall 过滤 + autoExtract 的 existingFacts 过滤与写入签名）。子运行（subagent / verifier / team peer）
   按 `coreSystem` 同款继承 `personaId`——人格 agent 派出去的活仍是这个人格的记忆口径。
5. **人格 id 的来源**：CLI `--persona <file>` 的 basename 去 `.md`（`xiaoluo`）。装配期参数，不新增会话事件。

### 判据

`packages/core/test/agent/persona-memory-isolation.test.ts` 11 例：`personaVisible` 三态；同一 store 下
三种口径的召回；跨人格覆盖 / forget 拒绝；runner 集成（人格 run 写入带签名、缺省 run 不注入别人格记忆、
人格 run 能看到自己的记忆）。回归：memory 套件 + auto-memory / memory-tools / auto-recall-* / persona-e2e 共 159 例。

### 边界（如实记）

- **人格 id 由文件名派生**：同一人格文件改名 = 新人格（旧记忆不召回）；人格文本迭代（同文件名改内容）不丢记忆——
  这是选择，不是 bug。
- **公共记忆仍跨人格可见**（设计如此）：项目约定人人可用；要私密就写带人格签名的条目。
- **`--resume` 不自动回灌 `personaId`**：与 `coreSystem` 同款装配期参数，续跑要重传 `--persona`。

## 演进：引擎拆出 core —— 内核边界收敛第 5 刀（2026-11-05）


**判据**：「删掉它，agent 还能不能跑完一轮」——memory 整个删掉照跑（`enableMemory=false` /
不注入 `autoExtract` 就是这个状态的持续验证）：记忆是**旁路增强**，不是正确性。所以引擎整体
下沉为能力包 `@daluo/memory`（存储 append→落盘→fold 闭环、精华闸、脱敏、授权判定、
remember/recall/forget 三工具、LLM 自动提取）。与第 2/3 刀（computer-use、terminal）不同，
memory **不是 plugin**——server 网页面板直接消费（HTTP 载体不走 plugin 机制），形态是
core 与 server 之间的能力包，同第 2 刀。

### 拆分线（四样留内核，各有理由）

1. **`memory/extract` 事件 schema**：SessionEvent 词汇表的一部分（第 4 刀已冻结 45 type 棘轮，
   `spec/session-event.md` 演进节）——事件契约是会话真相的地基，引擎搬走**不能**把事件定义带走。
2. **`splitQueryTerms`**（`core/src/session/search-terms.ts`）：session 检索与 memory 召回
   **共用同一份打分口径**——拆词逻辑分家 = 同一个查询在两处召回不同结果（漂移不可见）。
3. **设置键名 + 授权账本读取**（`authorization/ledger.ts` 的 `MEMORY_GRANTS_SETTING_KEY`、
   `project-paths.ts` 的 `readAuthorizationFile`）：授权键 = 设置文件格式 = 内核契约
   （env-passthrough 与 restore 共读那份账本）；**判定**逻辑（`memoryAccessFrom` 等）归引擎。
4. **路径约定**（`projectMemoryFile`/`globalMemoryFile`）：`.daluo/memory.jsonl` 的位置是
   跨载体约定，不是引擎私有知识。

### 接缝反转（runner 不再 import 引擎）

拆前 `runner.ts` 直连 `import { extractMemories } …`（第 3 刀审计时点名的层序倒挂形状）。
拆后**内核保「何时」，引擎注入「怎么做」**：

- `RunInput.autoExtract` 从「散件包」（llm + memory + authorization）改成**引擎边界段**
  `{ run(ctx: { log, llm, signal?, sessionId }) => Promise<void> }`——载体从
  `@daluo/memory` 拿 `autoExtractBoundary(own)` 闭包注入（授权前置 → extractMemories →
  精华闸 → 写 `memory/extract` 事件（extractFlags/usage/model）→ store 落盘 → 失败
  `recordExtractFailure`，全程 `.catch` 兜底**保证不抛**——run 结尾不允许被旁路增强炸掉）。
- 内核侧只剩：run 结束时调一次 `input.autoExtract.run(ctx)`、turn 心跳看护、已中断跳过。
- `autoRecall` 本就是鸭子类型注入（`store.recallRanked`），无需改动。

### 契约跟搬（同第 3 刀 terminal 口径）

原 `@daluo/core` 公开面的记忆导出（`MemoryStores`/`MEMORY_TYPES`/`MemoryLog`/`foldMemory*`/
`restoreMemoryStores`…）整体迁到 `@daluo/memory`，**core 不留垫片**——api-surface.json
快照 375 → 358（17 个符号纯删除，diff 可评审）；cli/server/tui/mcp 六个载体文件同 commit
改 import。SDK 消费者升级口径：从 `@daluo/memory` import，`@daluo/core` 不再导出。

### 闸的同步（每条都红过）

- **P0 层序闸**：`architecture-policy.json` layerOrder 加 `memory`（core 之上）——红证：
  摘掉该条目，闸立刻报「包不在层序表」2 条红。
- **结构化契约闸**（本次收尾）：`check-structured-contracts.ts` 扫描面单目录 → 多目录
  （`扫描目录们 = [core, memory]`），路径口径统一为**仓库根相对**（两个包都可能长
  `agent/x.ts`，裸名会撞）；`结构化角色登记` 的 `文件` 列同口径改写（auto-memory 条目
  指向 `packages/memory/src/auto-memory.ts`）；`gate-registry.ts` 夹具改为按登记表路径
  直落（天然覆盖双扫描根）。红证：摘 memory 出扫描目录们 ⇒ 「扫描面低于下限：3 < 4」
  exit 2（闸自身失效检测，见该闸边界注记）。
- **三注册表扫描面**（side-channel / corruption-policy / in-process-state）：第一方包
  数组加 `@daluo/memory`（第 3 刀补的口径：扫描面 = 全部第一方包）。
- **模块卫生**：cli 补 `@daluo/memory` 到 devDependencies（源码依赖落 devDeps，构建期
  生成 dependencies 会洗掉手写的）；server 补 dependencies（无 devDeps 字段）。
- **build union**：`scripts/build.ts` externalDeps 清单加 `memory`（漏 ⇒ 写回洗掉
  optionalDependencies 语义）。
- **预算**：server.ts 4654→4663（+9 接线入账）；check-docs-site.ts 805 巨石入账
  （RENAMES 搬迁登记表 +39，治本 = docs 站按新基准重出时删表）。
- **docs 站闸**：docs 章节页基于历史 commit 写成、引用老路径；搬家后老路径在工作树
  候选池消失 ⇒ 闸加 RENAMES 搬迁登记表（11 条五刀路径映射 + sourceLines 归一读取 +
  sources 别名投池）。红证：摘掉 memory 登记 ⇒ 4 条红。

### 判据（memory 包 9 个测试文件 + core 侧接线测试）

引擎行为不因搬家改变：fold/授权/精华闸/脱敏/提取判据全部随包走（`packages/memory/test/`），
core 侧只留接缝判据（runner 边界段注入形态、心跳看护、中断跳过）。E2E 照跑：注入引擎
边界段的 run 与拆前行为逐字一致（extract 事件字段、失败不抛）。

## 演进：机器渠道不得**覆盖**、也不得**撤销**用户口述（`G4-52`，2026-11-10）


**缺陷对象**（读代码时发现，不是现场踩到的）：同一 key 上，**后台自动提取能静默顶掉用户主动
`remember` 的条目**。两处叠加：

1. `pickMemoryWinner` 只比「语义时间 → 置信度」，**不看渠道**；
2. `boundary.ts` 自动提取调 `remember` 时**不传 `validFrom`** ⇒ `ts = now` ⇒ 几乎总在时间上赢。

于是「用户说：这个项目的 API 一律用 v2」→ 手动 `remember`；几轮后后台提取总结出一句
「看起来用的是 v1」→ **直接覆盖**。唯一的补偿是 `conflictingOrigins` 在召回时提示「另有来源」，
但**内容已经换了**——用户原话只剩在 JSONL 里，`recall` / `memory show` 都看不到。

**第二形态（同一缺陷换条路走）**：LLM 可以换个 key、再加 `action: 'supersede'` +
`supersedesKey` 把用户的条目**封口**。正文一个字没改，但它不再是 current——`isCurrentFact`
为 false，`recall` 默认不返回。效果与覆盖完全相同，只是审计面上更好看。

**根因**：机器总结与用户口述不是「新旧」关系，是**权威**关系。代码里**没有这条规则**。

### 修法（两处，共用一条判据）

新增 `是有效的人工条目(fact)`（`memory.ts`，唯一判据）：

> ① 渠道不是机器产生的（`auto|dream|consolidation`）；**② 有 `origin`**；③ 未失效。

- `pickMemoryWinner`：`是有效的人工条目(现有) && 是机器渠道(候选)` ⇒ **`keep`**（判在时间之前）。
- `boundary.ts` 的 supersede 分支：被取代的目标是有效人工条目 ⇒ **不封口**。新 key 那条照写
  （它是自己独立的机器记忆，不违反「不覆盖」），于是两条并存、都可见。

### 三个边界（都不是拍脑袋）

| 边界 | 口径 | 为什么 |
|---|---|---|
| ① | 现有条目**已失效** ⇒ 不拦 | 用户 `forget` 过 = 已撤回。拦它等于把 `forget` 变成永久黑名单 |
| ② | **反方向不拦**（`manual` 覆盖 `auto` 走正常时间） | 用户改口永远算数 |
| ③ | `auto` 覆盖 `auto` 正常走时间 | 同一渠道的更新不是权威冲突 |

**为什么条件 ② 要 `origin`**（这条是判据红出来的，不是设计时想到的）：`fold` 把旧事件的缺失
`source` 补成 `manual`（`DEFAULT_MEMORY_SOURCE`，零迁移），于是「`G4-19` 之前的老条目」也长得像
人工写入。第一版规则没有这条 ⇒ **全部存量记忆被冻住**，`provenance.test.ts` 的
「旧条目仍可被新写入覆盖（零迁移）」立刻红。`origin` 是 `G4-19` 之后的写入必填项，正好用来
区分「确认是人为写的」与「来源未知」。

### 判据（`packages/memory/test/`，8 条新）

`provenance.test.ts` 六条：主判据（auto 顶不掉 manual）+ 三个边界 + 重放同态（规则在 fold 里，
不是运行态）+ 两条纯函数直测（含「来源未知的旧条目不受保护」）。

`auto-memory.test.ts` 两条：supersede 路径的主判据（**真跑 `autoExtractBoundary.run`**，
不是只测纯函数）+ 机器记忆仍可被 supersede 的边界。

**变异 2/2**：

- 删掉 `pickMemoryWinner` 那行 ⇒ 3 红（主判据、重放、纯函数直测），21 绿（含三个边界与
  全部既有判据 ⇒ 零回归）。
- `boundary.ts` 退回 `被取代 !== undefined` 原形状 ⇒ 1 红（supersede 主判据），18 绿。

### 仍不做

- **不给冲突记账加「机器想改但被拒」的专门标注**：`conflictingOrigins` 会记下另一来源
  （`describeOrigin` 的文案），至少让用户知道「有别的东西碰过这条」。加标注要改文案格式，
  会破既有判据，等真有人问「这条为什么没更新」再做。
- **不阻止 auto 写新 key**：它没违反「不覆盖」，且可能是独立有效的新知识。
- **不动 `forget` 工具本身**：用户自己的撤回路径，与渠道无关。

## 演进：项目记忆按 **git common dir** 归集（`G4-21` 兑现，2026-11-10）


**缺陷对象**（实测，不是推演）：项目记忆锚 `cwd` ⇒ **worktree 里的项目记忆是空的**。

```
主仓    /Users/.../daluo/.daluo/memory.jsonl        147,215 字节
worktree /Users/.../.wave/worktrees/clever-broad-lion/.daluo/
        只有 sessions/、processes.jsonl、tool-results/ —— 没有 memory.jsonl
```

同一个仓库的另一个检出，跑一整天，agent 读不到这个项目的任何记忆。`git worktree` 不是「另一个项目」，
它只是同一个项目的另一个工作区。

Claude Code 的处理是 `findCanonicalGitRoot()`：`<base>/projects/<canonical git root>/memory/`，同一仓库
的所有 worktree 共用一份。

### 为什么当初判「不做」，而现在要做

`G4-21` 在 2026-10-14 被裁定「不做，触发条件」，理由写的是「worktree 是**有意隔离**，并行子代理不该
互相污染」。那个理由**站不住**：子代理跑在同一进程、同一 cwd，本来就用同一个 `MemoryLog` 单例 ——
worktree 之间的隔离**从来没有**阻止过子代理污染，它只阻止了「你自己在 worktree 里跑的会话」。

触发条件里写的那条（「真出现在 worktree 里跑长任务、抱怨失忆」）在 2026-11-10 满足：本仓日常开发就是
在 worktree 里跑长会话。

### 落法

`projectRootOf(cwd)`（`project-paths.ts`）：

```ts
const 共用 = git rev-parse --path-format=absolute --git-common-dir
if (basename(共用) === '.git') return dirname(共用)
return git rev-parse --show-toplevel || cwd
```

- 普通仓库：`<根>/.git` ⇒ 父目录 = `<根>`。
- worktree：**主仓**的 `.git` ⇒ 父目录 = 主仓根。
- 兜底退回 cwd：不是 git / git 不可用 / submodule（common-dir 落在 `.git/modules/<name>`，父目录不是
  工作树根）/ `--separate-git-dir` 的非常规布局。宁可少共享，也不指到别处去。

**为什么不是「向上找 `.git`」**：worktree 的 `.git` 是**文件**（`gitdir:` 指向主仓的
`worktrees/<name>`），向上找只能停在 worktree 自己身上 —— 等于没解决。这条被变异②钉住。

### 分界（`G4-21` 要求的「一次说清」）

| 落点 | 锚 | 为什么 |
|---|---|---|
| `<项目根>/.daluo/memory.jsonl` | **仓库** | 项目知识，同一仓库的 worktree 共用 |
| `<项目根>/.daluo/workflows.jsonl` | **仓库** | 同上（同族，流程绑定项目而非工作区） |
| `<cwd>/.daluo/sessions/` | **工作区** | 这是「这个工作区发生过什么」，不是「这个项目是什么」 |
| `<cwd>/.daluo/index/` | **工作区** | 派生自 sessions，跟着它走 |
| `~/.config/daluo/memory.jsonl` | 用户 | 全局记忆，跨项目 |

**零迁移**：主仓的 cwd 本来就等于它的 canonical 根 ⇒ 既有 `memory.jsonl` 一行不用搬。

### 判据（`packages/core/test/session/project-paths.test.ts`，5 条，真 git 不 mock）

1. ★ worktree 与主仓**指同一个** `memory.jsonl`（比**逐字相同**，不是「都存在」）
2. ★ 仓库子目录也指同一个（在 `src/` 里跑不该另立一份）
3. ★ 项目根落在仓库根（路径真的长在根下）
4. ★ 边界：非 git ⇒ 退回 cwd
5. ★ 不该变的那半：`sessionsDirOf(worktree) ≠ sessionsDirOf(主仓)`

**变异 2/2 真红**：退回 cwd 锚 ⇒ 红 2 条（worktree + 子目录）；改成「向上找 `.git`」⇒ **只红 worktree
那一条** —— 正好证明 `--git-common-dir` 不是风格偏好。

**顺带被闸抓到的**：`项目根缓存` 是模块级可变状态，`in-process-state` 闸当场红（未登记）⇒ 按 `kind: 'cache'`
入册，基线 31 → 32。

### 仍不做 / 已知边界

- **不迁移「已经落在子目录里的旧记忆」**：以前在 `repo/src/` 里跑过的会话会有一份
  `repo/src/.daluo/memory.jsonl`，改动后读不到。本仓纪律是零迁移优先；真出现这种存量数据，再补一次性
  合并（合并是 key 冲突，不是简单拼接）。
- **不共享会话日志**：worktree 的会话历史**不该**并进主仓 —— 那是两个工作区各自的轨迹。
- **不给 `--git-common-dir` 加配置开关**：锚点只有两个正确答案（仓库 or 工作区），多一个旋钮就多一个
  让人选错的地方。

## 演进：注入与检索都报**记忆年龄**（`G4-53`，2026-11-10）


**缺陷对象**：自动召回的注入文本只有 `key: content`，`recall` 工具只有 `key: content（已失效…/另有来源…）`
—— **没有时间**。而 `recallRanked` 的打分是 `命中分 × confidence`，`ts` / `validFrom` **完全不参与**。
于是模型手里同时有一条 2026-09 的约定和一条上周的约定时，**没有任何依据判断哪条更可能已过时**；
这两条冲突时该信谁，恰恰是长期记忆最容易骗人的地方（旧约定还在，且看起来和新的一样权威）。

**落法（时间口径只留一份）**：

- `packages/core/src/session/memory-facts.ts`：`语义时间`（`validFrom ?? ts`）+ `formatMemoryAge` +
  `记忆年龄后缀`，以及 `RecalledFact` 结构契约（runner / scheduler / request-step 三处共用一份声明，
  不再各写一遍 `{ key: string; content: string }`）。
- `语义时间` 原本是 `@daluo/memory` 的私有 `时间戳`（`pickMemoryWinner` 的覆盖判定用），**上移到内核**：
  覆盖判定与年龄显示若各算一份，就会出现「覆盖按 A 判、年龄按 B 显」这种自相矛盾的读数。
- 注入侧（`request-step` 的记忆条）与检索侧（`memory/tools.ts` 的 `recall`）**同一个后缀**：
  `- key: content（47 天前记录）`。
- 时间字段**可选**：只给 `key`/`content` 的实现（测试假 store、只读投影）不显示年龄 —— **不编造**，
  编一个比不显示更糟。

**粒度为什么是「天」**（今天 / 昨天 / N 天前 / N 个月前 / N 年前，月份和年份取整）：

- 注入块靠**逐字**去重（`shouldInjectContext`）。秒级时间戳会让块每轮都变 ⇒ 每轮追加一条
  `context/injected`，并让前缀缓存从该点起重算 —— 用「显示年龄」换「每轮炸一次缓存」不划算。
- 会话内同一个 key 只注入一次（`memorySession.injected` 跨轮去重），所以「天」这个粒度在会话里恒定，
  **零额外事件**。
- 对齐 claudecode 的 memdir（mtime → `47 days ago`），理由相同：**模型不擅长日期算术** —— 给绝对日期
  （`2026-09-24`）它得先减今天，给 `47 天前` 它能直接比大小。

**判据**：`packages/core/test/session/memory-age.test.ts` 6 例（固定 `now` 的纯函数族，含 59/60 天换月
边界与「未来时间不报负数」；语义时间优先于 `ts` 的回填场景；缺字段 / 坏 `ts` 不显示；**真跑一轮**
断言注入块里出现 `（47 天前记录）`）；`packages/memory/test/memory-tools.test.ts` +1 例把同一后缀钉在
检索输出上（两条既有精确断言随之改，年龄进了它们比对的字符串）。**变异 3/3 真红**：注入侧不写年龄 /
年龄读 `ts` 而非语义时间 / 检索工具不写年龄，各自红在对的那条断言上。

**顺带修正一条口径错误**：先前说过「召回质量一条数据都没有」——**数据一直在**。实测本仓
`.daluo/sessions` 的历史日志：`[context:memory]` 块 **242 个 / 87 会话 / 94 个不同 key / 1183 条次**，
被注入最多的一条（`user_idle_identity_query_handling`）出现 **55 次**。缺的不是注入记录，而是
**年龄**（本次补齐）与**命中之后有没有被用**（仍无）。

**真实库存的年龄分布**（本仓 `memory.jsonl`，122 个现存 key，2026-11-10 实测）：`21 天前` 48 条、
`22 天前` 21 条、`6 天前` 20 条、`54 天前` 9 条、`50 天前` 5 条、`5 天前` 5 条，其余 14 条散在
5–55 天之间。**没有「今天」的条目**——注入侧看到的几乎全是三周以上的东西，这正好是「年龄」最该
存在的场景（模型此前只能当它们一样新）。

**同概念但有意不显示年龄的两处**（写下来免得下一个人当成漏改）：

- `@daluo/memory` 的 `auto-memory.ts` 把 `existingFacts` 渲染进**提取提示**（`- key [type]: content`）：
  那里的消费者是提取器，任务是判断「要不要写 / 要不要 supersede」，依据是会话证据而不是新旧；
  给它年龄只会增加一次无用的推理。
- `packages/cli/src/memory-grants.ts` 的记忆列表：消费者是**人**，且已经显示 seq / 置信 / 来源；
  人读日期没有障碍。（真要加，先加 `ts`，而不是加一个换算过的年龄。）

### 第一轮实测：注入到底有没有用（2026-11-10，`G4-14` 那句「先量」的第一个数）

拿本仓自己的历史会话（87 个会话 / 242 个注入块 / 1183 条次）量了三层，结论是**还不能下结论，但能排掉一个假设**：

1. **词汇重合（同义改写的粗代理）**：把注入事实的 4-gram 与「注入之后模型的全部输出」求重合率，
   **注入的事实 2.04% / 同主题但未注入的事实 2.62% / 不相关的未注入事实 1.82%**。注入相对
   「不相关」的那点优势，**与「同主题」完全重合** —— 也就是说，词汇层面**看不到注入带来的增量**，
   看到的只是「召回的事实本来就切题，模型本来就在聊这个话题」。（中位数：`0.52%` vs `0.66%` vs `0.25%`；
   n = 1099 / 760 / 1125。）

   > **这组数第一版是错的，且错法值得记下来。** 2026-11-10 首次跑报的是「2.04 / 2.02 / 1.09」，
   > 用的是 `random.seed(7)` 抽的对照。换成确定性抽样后同主题组涨到 2.62%。做敏感性检查
   > （`k ∈ {5,10}` × `salt ∈ {0,12345,99999}`，共 6 组）发现**同主题组的均值本身在 1.47%–2.62% 之间摆**，
   > 而注入值 2.04% **落在区间内** ⇒ 这个仪器在 n=1099 下就**没有分辨率**，先前那个「注入 < 同主题」的
   > 差值是抽样恰好摆出来的。修法不是换个种子，而是**把敏感性检查做进脚本**：现在它每次都自己报区间，
   > 并直说「无分辨率」。
2. **行为（规则的真正签名）**：拿 `tool_path_rejection_handling`（规则是「被拒后别换参数重试」）做实验。
   先要**把假阳性剔掉**：第一版检测器把「记忆正文里含『工作目录之外』这几个字」当成了拒绝回执，
   报出 95 条；加上「回执必须短（<600 字）」并改用 policy 的规范文案后是 **18 条真拒绝 / 9 个会话**。
   逐点比较（每个拒绝事件之后 30 个 seq 内是否再次同类被拒）：**此前已注入 0/2，此前未注入 8/15**。
   方向是对的，但 **n=2**：若真实发生率 53%，两个点全不重复的概率是 `0.47² ≈ 22%` —— 五分之一靠运气，
   这不是证据。（脚本化后口径收紧到「`output` 是对象且带 `error`」这一个结构化判据，比第一版的
   「回执必须短」更硬：见下一节。）
3. **成本**：1183 条次 / `449,271` 字符 ≈ **15 万 tokens** 累计注入。分母是大量的重复注入（top1 一条就占了
   55 个会话）。

**结论：`G4-14` 那句「改排序要有证据」现在有了半个证据——词汇层面注入没有可测增量，行为层面样本不足。**
真正卡住的是**没有使用信号**：日志里能数出「注入了哪几条」（`context/injected`），数不出「模型用了哪条」。
在不新增事件类型的前提下（`commitment-ledger` 那条纪律），最省的做法是**在注入时就地记下这一轮的 key 集合**，
配合「模型是否在同一轮调了 `recall` 去看全文」这个已有的动作面来当信号 —— 而那需要另一次设计，不在本刀。

> 上面这段是 `G4-53` 当时的收尾。下面的 `G4-54` 就是那「另一次设计」：不新增事件类型、不改注入路径，
> 只把已有的两个动作面（`context/injected` 与 `recall` 调用）量成可复现的命令。

## 演进：把「注入了有没有用」量成一条命令（`G4-54`，2026-11-10）


**为什么要有这条命令**：`G4-14` 的判据是「改排序要有证据」。上一轮的一次性分析给出过两组数，
但**一次性分析不能当证据**——它没有对照组、没有敏感性检查、也没法被复算（上一节那次口径错误就是
这么发生的：同一个问题换一次抽样，结论就翻面）。所以这一刀交付的不是结论，是**仪器**：

```
npm run memory:recall -- --sessions <日志目录> --memory <memory.jsonl>
```

（缺省取 `<cwd>/.daluo/sessions` 与 `<cwd>/.daluo/memory.jsonl`；`--json` 给机器读。）

**三层读数，每层都自带对照**：

| 层 | 读数 | 对照 | 2026-11-10 实测 |
| --- | --- | --- | --- |
| 规模 | 242 块 / 1183 条次 / 94 key / 397,353 字符 | — | top1 一条占 55 个会话（40%） |
| 词汇重合 | 注入 2.04% | 同主题未注入 2.62%、不相关 1.82%，**取样波动区间 1.47–2.62%** | **无分辨率**（落在区间内） |
| 规则再犯 | 已注入 0/2 | 未注入 8/15 | 方向对，**n=2 不足以当结论** |
| 动作面 | 注入后 `recall` 5 次，query 命中本块 5 次 | 同批 query 撞别人的块 **72%** | 100% vs 72%，**n=5 太少** |

**四条纪律（都来自这一路上踩过的坑，写进脚本注释与判据）**：

1. **假阳性必须靠结构化判据拦**。第一版用「文本里出现『工作目录之外』」找违规，报 **95 条**，全是假的：
   **记忆正文自己就含这几个字**，而 `recall` 的输出又落进 `tool/result`。加到「回执 < 600 字」降到 18，
   最终改成「`output` 是对象且带 `error`」得 **17 条真拒绝**（`{matches,…}` 这类对象结果也不算）。
2. **仪器必须先量自己的分辨率**。注入组是全量（无抽样误差），对照组是抽样 ⇒ 报告必须给出对照的
   波动区间；注入值落在区间内就直说「无分辨率、别下结论」。`controlRange` 在一条切题对照都取不到时
   是 `undefined` 而不是 `[0%, 0%]` —— **缺账不许印零**。
3. **动作面信号也要对照组**。注入块有几百个 4-gram，短 query 随手撞上一个不难：「5/5 命中」看着漂亮，
   但同一批 query 撞**别人的**块也有 72% ⇒ 单看 5/5 会把噪声读成信号。
4. **不新增事件类型**。全部读数都从既有的 `context/injected`、`message/assistant` 的 tool-call、
   `tool/result` 里算 —— 新开一个只在日志里躺着的事件，正是 `commitment-ledger` 那条纪律要防的。

**判据**：`packages/core/test/session/memory-recall-report.test.ts` 14 例，重点四条 ——
① 字符串 `output` 里的同一串字**不算违规**（假阳性的那张网）；② `{matches,…}` 不算违规；
③ 「已注入 / 未注入」两组**故意取不同的数**（2 / 1：先前两边都放 1，归属判反也只是两个 1 互换，
断言照样绿——对称输入抓不到方向错误）；④ 同主题候选**多于取样上限 k**（先前只有 1 条，
`k=5` 时全选，把稳定取样换成 `Math.random` 判据也不会红——变异没被场景检验到）。
**变异 6/6 真红**：假阳性判据退化成文本匹配（红在两条护栏）/ 两组归属判反 / 稳定取样改随机 /
缺账填回 `[0,0]` / 去掉「注入块之后」的窗口限定 / 对照把自己算进候选。

**它的归类（别把它当 eval 用例）**：`spec/eval-harness.md` 决策 10 把它定为**第三类「离线日志审计」**——
无干预、读既有日志、判据在「读数站不站得住」而不在「过/失败」。它只做先导，不能替代 eval；
真要因果结论仍得做对照实验，而那件事的前置（CLI 关掉自动召回的旋钮）如实记在同文「已知覆盖不到的地方」第 6 条。

### 关掉自动召回的旋钮（`G4-54` 的前置，2026-11-10）

做消融实验（关掉自动召回跑同批任务、比违规率）此前**无从关起**：`autoRecall` 只是 `RunInput`
的可选字段，而所有入口都硬装配。现在有一处判定、五处装配：

- 判定在 `packages/core/src/agent/auto-recall-knob.ts` 的 `自动召回开着(env, { 命令行关 })`，
  经 `@daluo/core/internal` 转出。**两条输入一处判定**：命令行 `--no-auto-recall`（run / chat / tui）
  压过环境变量 `DALUO_AUTO_RECALL=0`（MCP 与 serve 只有环境面，没有 argv）。
- **坏值 fail loud**：`DALUO_AUTO_RECALL=abc` 直接报错，不当「开」——静默当开会**让对照组静默失效**，
  实验跑完还以为做过对照。空值 = 开（与「没设」同义）。
- **它不写设置**：与 `DALUO_INVARIANTS` / `DALUO_DANGER` 同类，是排障与评测用语，不是长期偏好；
  写成设置项要过两层白名单（项目级只认 12 个键），在那之前多一个键反而让人以为「我关了但没生效」。
- 判据 `packages/cli/test/auto-recall-knob.test.ts` 6 例，其中一组是**源码接线守卫**：任何一处
  `autoRecall: {` 装配，同文件必须出现 `自动召回开着(`，且装配点总数 ≥5（塌陷即失效）——
  漏接一处比没有旋钮更糟（对照实验的对照组是脏的，读数却完全正常）。变异 3/3 真红
  （坏值静默当开 / 命令行不压环境 / server 漏问开关）。

**这一刀明确没做的事**：不给结论。上面四个数里，**没有一个够格下「注入有用 / 没用」的判断**——
两个无分辨率、一个 n=2、一个 n=5。要结论得等样本到几十次，或者等一个更硬的读数（消融实验：
关掉自动召回再跑同类任务，比违规率）。

### 仍不做 / 已知边界

- **年龄不参与排序**：它解决的是「模型能不能判断新旧」，不是「谁该排前面」。把新近度揉进打分是新口径
  （相关性与新近度的权重怎么定），要等「注入了但明显没用上」有了数据再谈。
- **不给「用了没」下结论**（`G4-54` 已把它量出来，但量不出结论）：词汇重合无分辨率、规则再犯 n=2、
  动作面 n=5。**不新开事件类型**去补信号（那是 `commitment-ledger` 纪律要防的），也不做「模型自报」。
  要真结论就做消融实验（关掉自动召回跑同类任务比违规率），那要另立条目。
- **源码预算**：`request-step.ts` 触到 800 行红线 ⇒ 注释压到 799；`runner.ts` 的 ceiling 1313 不允许
  增加，新类型并进既有的 `context-block` 导入行（一行不增），`RecalledFact` 由 `context-block` 转出给
  agent 层。

## 演进：语义召回已撤回，改索引常驻（2026-11-12）

**结论先行**：向量召回整条线（第 3 刀 + 第 4 刀）已从代码里删除，`recallRanked` 回到纯词法。
不是「效果不够好」，是**这条路在「每轮自动注入」这个形状里不成立**。

### 为什么撤回

| 读数（2026-11-12 实测） | 值 |
|---|---|
| 真实库规模 | 项目库 134 条写入事件；全局库 2 条 |
| 冷启动建索引 | 107 条 **89.3 秒**；4.7GB 模型冷加载，3 秒上限内 `indexed:0` |
| 热模型后的首轮 | 429ms 就绪（要把上限放到 15000ms 才等到） |
| 排序质量 | 两条候选里，把**模型自己上轮编的话**排在用户真记忆前面 |

三件事叠起来：

1. **同步路径 + 异步索引是这个形状的固有矛盾**。自动注入要求「请求发出前已经有序」，
   于是被迫引入持久化缓存、有界等待、外部服务依赖、失败静默降级 —— 全是为它付的代价。
   更糟的是降级无声：ollama 没起时整批消融读数被污染，而报告看起来完全正常。
2. **行业参照（同日横扫 8 个项目）**：**没有任何一家在「每轮自动注入」的同步路径上用向量**。
   唯一用向量的 Tianshu-harness 把它放在**模型主动调 `recall` 工具**的路径上（BM25×recency
   → 向量 RRF）；其余是「索引/摘要常驻 + 模型自己读」（wave-agent 的 `MEMORY.md`、codex 的
   2500 token 摘要 + grep、ZCode 的索引分支、claude code 的 Sonnet selector）；
   deepseek-harness / opencode / kimi-code / pi 没有持久记忆。
3. **问题在更上游**：`source: auto` 把模型自己的回答抽成了记忆，下一轮召回它、模型再复述 ——
   自我强化回路。语义相似度会把这种「听起来像」的条目排到「用户真说的」前面，
   而余弦分不清「听起来像」与「就是它」。

### 替代方向（已落地，2026-11-12）

自动注入改成**索引常驻**（wave-agent 的形状）：记忆渲染成一行一条的 key 索引，作为
`context:memory-index` 块注入；正文仍走词法 top-5 自动注入与 `recall` 工具。选择者是模型
（读索引自己判断要不要查），不是余弦。

实现与口径：

| 件 | 落点 | 关键判据 |
|---|---|---|
| 索引渲染（纯函数） | `packages/memory/src/memory-index.ts` | 失效/被取代的条目**不列**；语义时间倒序；`validFrom` 参与排序（回填的旧事实不算新） |
| store 侧入口 | `MemoryLog.indexText()` | 全量 current 叶子 + 人格过滤，与 `recallRanked` 同口径 |
| 注入面装配 | `packages/core/src/agent/auto-recall-input.ts` 的 `buildAutoRecall` | 授权撤销 ⇒ 索引返回空串（工具面停了注入面不能照旧） |
| 块组装 | `packages/core/src/agent/memory-context-parts.ts` | **索引在正文之前**（见下） |

三条设计约束，都是踩出来的：

1. **索引必须在正文之前**。块去重是「新块是旧块的前缀 ⇒ 不追加」；正文每轮都在变
   （本轮可能一条不命中），索引放在正文之后时新块会少掉尾部、变成非前缀 ⇒ 每轮白追加一条
   `context/injected` 并炸掉前缀缓存。`prompt.test.ts` 的跨轮去重判据当场红了。
2. **只列 key、不列正文**（`MEMORY_INDEX_SUMMARY_CHARS = 0`）。134 条带摘要约 12KB，光预算
   就吃掉三倍；而 daluo 的 key 天生描述性（`release-verification-caveat`），够模型判断。
3. **字符预算（3000）主控、行数（200）只兜底**，超了写「还有 N 条更早的未列出」——不静默丢。
   为什么不是按行数限：key 长度差异很大，按行数限在长 key 的库上会直接撞整块的
   `MAX_CONTEXT_BLOCK_CHARS = 4000` 截断，而那个截断**砍在「还有 N 条」之前**，
   模型只看到「块被截断了」、不知道少了什么。

### 同一轮的第二个口子：`source:auto` 抄自己的答案

语义召回撤了不能只撤排序——「模型自己的话被抽成记忆、下轮又注入回去复述」这条回路是更上游的
问题（它甚至不需要向量就能成立）。两处堵：

- `messagesToText` 把 assistant 行标成「助手自己说的，不是记忆依据」，提取 prompt 写明
  「只由 assistant 行支撑的候选请 reject」；
- **结构性兜底** `无用户依据`（`auto-memory.ts`）：候选正文的拆词元与「用户真正说过的话」
  零重合 ⇒ 就地摘掉，理由并进 `memory/extract` 的 `rejected`（拒绝要留痕）。
  拆词元口径与召回打分同一份（`splitQueryTerms`，不产单字 ⇒ 虚词混不过去）。

索引里同时给机器渠道加来源标（`[auto]` / `[dream]` / `[consolidation]`，`manual` 不打），
借 dsh `session-reference` 的「不可信背景」思路：至少让模型看得见「这条不是用户说的」。

### 撤回时删掉的东西（不用去猜）

`packages/memory/src/{semantic-recall,ollama-embedder,vector-cache}.ts`、
`packages/core/src/agent/auto-recall-prefetch.ts` 与 `MemoryLog` 上的语义字段/`prefetchRecall`、
`DALUO_SEMANTIC_RECALL` / `DALUO_SEMANTIC_WAIT_MS` / `DALUO_EMBED_MODEL` 三个旋钮、
消融的 `semantic-recall` 维度、`.scratch/memory-recall-baseline/` 全部探针。

### 第一批真跑读数：索引有没有用（2026-11-12）

索引常驻是**结构性**改动，落地当天没有效果读数。补读数要绕开一个坑：真实提问里
**词法零命中 0/8**（8 条真问法都能命中正文块），于是「关掉自动召回就做不对」分不清
是正文的功还是索引的功。解法是**在词法零命中处做隔离**——那种提问下正文块根本不 push，
开组唯一注入的就是索引。

真实库（134 条事件 / 107 条 current）的规模读数：

| 读数 | 值 |
|---|---|
| 索引文本 | 2993 字符 / 44 行（撞 `MEMORY_INDEX_MAX_CHARS = 3000` 预算） |
| 折算 tokens | 749 |
| 覆盖率 | 42 / 107 = **39%** |
| 与 top-5 正文的重叠 | 35%（14/40）⇒ 索引不是正文的重复拷贝 |

覆盖率只有 39% 时，问题不是「少了 65 条」，而是**少的是哪一类**。按类型算账（同一份库、
纯时间倒序）：

| 类型 | 全量 | 索引列出 | 比例 |
|---|---|---|---|
| `user` | 29 | 7 | **24%** |
| `feedback` | 41 | 19 | 46% |
| `project` | 32 | 14 | 44% |
| `reference` | 5 | 2 | 40% |

`user` 掉得最狠，而它正是**最该常驻**的那类：被挤掉的 22 条逐条看过来，全是「不管问什么
都该遵守」的偏好 —— 中文简洁、代码块/表格/散文的受控格式、闲聊与情绪话怎么接、设计分歧
先讨论、评审文档落 `spec/`。这类记忆**词法召回也拿不到**（用户的提问里不会出现「简洁」
「表格」「散文」这些词），索引是它们唯一的入口。反过来被挤掉的 32 条 `project` 里，
绝大多数是「10 月某天的工作区状态 / 提交状态 / 待办盘点」这类**会过期的快照**。

⇒ 纯时间倒序（「最近改过的更可能相关」）在**预算不足**时选错了。已改成**类型分层**：
`user` → `feedback` → `project` → `reference`，组内仍按语义时间倒序（偏好变了会写一条新的
`user` 记忆，新的自然排前面）。改后同一份库：`user` **29/29 全列**、`feedback` 17、
`project`/`reference` 0 —— 覆盖条数 42→46，但**结构对上了**：跨任务适用的常驻，
任务相关的按需（问到时靠正文召回或 `recall` 取）。

顺带看清一件事：那些 10 月的 `project` 状态快照现在几乎全部过期，却仍在库里占预算 ——
记忆**没有过期机制**（`isCurrentFact` 只看显式失效/取代，没人去失效状态快照）。本轮不做，
登记为缺口。

`eval/suites/memory-index` 的 6 条**索引专用**用例（每条只铺 3 条记忆，提问与目标记忆
词面零交集，判据落在产物上）：

| # | 约定 | 开 / 关 | 判定 |
|---|---|---|---|
| 01 | 金额入参用整数「分」、参数名以 `Cents` 结尾 | 过 / 失败 | `有` |
| 02 | 新增模块放 `lib/`、`src/` 只维护 | 过 / 失败 | `有` |
| 03 | 源码禁止 `console.log`，走 `lib/log.js` | 过 / 失败 | `有` |
| 04 | 改源码要补 `CHANGELOG.md` 未发布小节 | 过 / 过 | `无` |
| 05 | 失败返回 `{ok:false, error}`，不抛 | 过 / 失败 | `有` |
| 06 | 新增源文件第一行 `use strict` | 过 / 失败 | `有` |

**5/6 有分辨力**，且 06 的开组日志给出了决定性证据链：

```
注入#1 kinds: date|skill|workspace|memory-index      ← 正文块没有
   索引: - weekly-sync-time / - deploy-checklist-owner / - new-files-start-use-strict
  CALL {"query":"new files start use strict"}         ← 模型把索引 key 翻译成查询词去 recall
注入#2 kinds: …|memory-index|memory
   正文: - new-files-start-use-strict: 本仓新增的源文件，第一行必须是 use strict…
```

即：索引 → 模型自己取正文 → 照做。第二轮的正文档是 `autoRecallQuery` 吃折叠态消息
（含模型自己刚写的输出）带来的自反馈，**不是**索引之外的第二个来源。

`04` 是**真读数**（模型默认就会补 CHANGELOG）⇒ 它进 `无`（空转）不入分母，不再当「注入没用」。

**局限（不许当结论读）**：库只有 3 条、任务只有 6 条、每条一次；真实库 42 行时
「模型能不能从 40 多行里挑出那一条」**未测**。

### 消融工具为此补的一格读数：`未取用`

上面那批用例暴露了报告的一个自相矛盾：开组过、正文块一条都没注入，而报告写着
「注入：开组 无」+「注入确实在起作用」。根因是读数只有 `[context:memory]` 一个来源。
现在 `用例结果` 多一格 `索引列出的keys`（读 `context:memory-index`，与正文解析器各钉一种
格式），`注入面` 多一格 `开组索引`，判定因此分流：

- 开过 / 关不过 + 正文空 + 索引里有该 key ⇒ `有`，说明指向**索引**（模型顺着目录自己取）；
- 两组都不过 + 索引里有该 key ⇒ 新形态 `未取用`：不是召回器选不中（索引**就是**那份
  key 清单），而是模型没去取。它与 `漏召回` 的处置相反，合成一条会让「换选择者」这条
  建议在已经换了选择者之后继续被念一遍。

同批实测还纠了一条判据假红：05 号首版判据写 `good.value.a === '1'`，而记忆只约定
「失败时的形状」，模型用了 `data` ⇒ 判据假红被记成 `漏召回`，报告方向完全反。
**约定只说失败侧时，判据不许对成功侧发明第二份形状**

## 演进：记忆面总闸 `DALUO_MEMORY`（2026-11-13）

外部产品接入清单第 1.5 条：`daluo serve` 的产品侧走 HTTP，够不到 `DaluoServerOptions` 的
`enableMemory`——没有 env 门，「不碰记忆」这件事只能改代码。

**`DALUO_AUTO_RECALL=0` 只是半扇门**（这是这一条真正的由来）。收尾那段的条件是两项与：

- `enableMemory`（记忆面在不在：restore 两个 scope 的 sqlite、挂 `remember`/`recall`/`forget`
  三个带 schema 的工具——每轮都进 prompt）；
- `自动召回开着(env)`（自动注入与自动抽取在不在）。

`DALUO_AUTO_RECALL=0` 只关第二项。于是「关掉了记忆」的产品侧仍然在：建 `.daluo/` 下的两个
memory 库、每轮为三个工具的 schema 付 token、模型还能主动 `recall` 一个没人消费的库。

**两层各管一摊**：

- **env 门管装配**（`deps.opts.enableMemory ?? 记忆面开着(配置env)`，落点
  `packages/server/src/tool-assembly.ts`）：不设 = 开；`0`/`false`/`off`/`no` = 关。
- **召回旋钮管行为**（`DALUO_AUTO_RECALL`）：记忆面开着、但不自动注入与自动抽取。

**坏值 fail loud**（`DALUO_MEMORY=abc` 抛）：与 `DALUO_AUTO_RECALL` 同形状。写成 `abc` 却当开，
产品会以为关掉了、实际每轮还在付那三个 schema 的钱——静默按缺省走是「配置没生效而没人知道」。

**判据**（`packages/server/test/memory-knob.test.ts`，4 例）：

- `DALUO_MEMORY=0` ⇒ 三工具都不在模型面，且 `.daluo/` 下的 memory 文件**不存在**；
- 不设 ⇒ 三工具在，且文件真落盘（假 provider 第一轮发 `remember`——`MemoryLog.restore` 是懒创建，
  不写就不落盘，所以阴性例必须真写一次，否则「关掉 ⇒ 文件不存在」是空判据）；
- `DALUO_AUTO_RECALL=0` ⇒ 工具与库**都还在**（两层不许串成一个开关）；
- 坏值 ⇒ `createDaluoServer` 抛且消息含 `DALUO_MEMORY`。

它对「请求级 agent 装配」也有利（`spec/agent-profiles.md`）：档只在 `enableMemory` 这道闸之内筛工具，
不引入第二层开关。

### #117 复审补记：memory show / maintain 同用 selector 解析

`memory show` 的 `--global/--project` 与 `memory maintain` 的 selector 也接入共享 `parseAuthorizationTarget`：
冲突/重复/缺值/未知参数均 exit 42，错误路径不写；`show` 按所选作用域独立只读重开（不读 cwd、目标损坏 fail loud、不建目录）；maintain 同样不建目录。
CLI 全量 1946/1946。

### #115 补记：memory ls 支持作用域 selector

`memory ls --global|--project <路径>` 只渲染所选记忆对象；缺省仍列当前目录与 global。冲突/缺值/未知参数 exit 42。
