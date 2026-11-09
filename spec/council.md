# Council：议会审议（team 之上的协作模式）

> 状态：**proposed**。参考实读：**Tianshu-harness** `src/agent/council/`（11 文件 1,700 行，2026-09-11 深读）。经实读 **15 个参考项目**确认这是**少数派能力**（仅 Tianshu 完整实现）。

## Problem Statement

team 解决了「对等协作」——命名成员、对等消息、共享任务板。但它**没有解决「一个方案该不该做」**：

- Lead 派三个成员审查同一个方案 → 三份**各说各话**的意见，没有结构化对抗
- 没有「约束方能否决」的机制——意见只是意见，Lead 可以选择性无视
- 没有**交叉质询**——成员看不到彼此的观点，只是在各自的盲区里重复
- 合成靠 Lead 自己拍脑袋，容易滑向「两边各砍一半」的折中平均

Tianshu 的议会审议给出了这套机制。**council 是 team 的一个协作模式，不是替代**：席位就是成员、辩论经 mailbox、否决落到任务板。

## 关键决策

### 1. 长在 team 之上，不另起炉灶

| council 概念 | 映射到 team 既有能力 |
|---|---|
| 席位（seat） | 成员（`spawn_teammate`，`name` = authority） |
| 席位章程（charter） | `spawn_teammate` 的 `prompt` |
| 席位异构模型 | `spawn_teammate` 的 `model`（决策 9，已实现） |
| r1 扇出 | 多个成员**后台并行**（`run_in_background`，决策 14） |
| r2 交叉质询 | `send_message` 投递彼此摘要 + `read_messages` 读取 |
| 否决（blocking） | 任务板阻塞项（`team_task_create` + `blockedBy`） |
| 议席产出 | 成员回复 + `member_result` |

**不引入新的成员/消息/任务原语**——council 是**编排策略**，不是新基础设施。这是它与「再写一套」的根本区别。

### 2. 席位产出必须是结构化的（可裁决的前提）

自由文本无法裁决。每个席位输出 `SeatContribution`：

```ts
interface SeatContribution {
  authority: string
  summary: string
  additions: PlanItem[]        // 我建议加什么
  risks: SeatRisk[]            // 我看到什么风险（severity + mitigation）
  challenges: SeatChallenge[]  // 我质疑什么（severity: advisory | blocking）
  alternatives: SeatAlternative[] // 我推荐什么替代
}
```

**对齐 Tianshu `council-plan.ts:15-70`**。`daluo` 用 zod 校验解析（解析失败**单席重试一次**，仍失败记为 `contribution_failed`，不静默降级为空意见）。

### 3. 三柱对抗：禁止同席「又给又砍」

| 柱 | 职能 | 默认席位（道教神系——产品名「大罗」的呼应） |
|---|---|---|
| **扩张**（expansion） | 激进方案 + 质疑隐含前提 | **元始天尊**（玉清·开天） |
| **约束**（constraint） | 风险称量 + 边界防守 + 否决 | **灵宝天尊**（上清·经法） |
| **平衡**（balance） | 合成裁决（唯一） | **道德天尊**（太清·守中） |

> **三清配三柱**（用户定）：元始天尊开天 → 扩张；灵宝天尊经法 → 约束；道德天尊守中 → 平衡。
> 一次议会 = **3 个成员会话**（比 5 席省 40% 成本）。

**席位常驻**：席位是**大罗编制内的常设角色**——首次召集 `spawn_teammate` 建立，此后每场 **`wake_member` 唤醒复用同一成员会话**（与 r2 复议同一机制）。于是：

- **配额只按不同席位名消耗一次**（3 席永远占 3 个），开多少场都不涨
- **席位可积累历次审议的上下文**（「常设委员会记得往事」——这正是常驻区别于临时员工的价值）

> 曾用 `<authority>#<seq>` 序号绕开「名字永久占用」，但那建立在**错误假设**上（把席位当一次性招工，实测默认 8 人额度只够开 2 场）。正确的区分是：**常规成员临时（用完 `dismiss_member` 散伙），议会席位常驻**。

**场末压缩**（用户定）：议会结束后对参与席位的会话各做一次折叠（复用 `compactSession`）。**在场末而非自动**——自动压缩被动触发（超 token 才发生），可能在席位**正在审议中途**丢细节；议会是**有明确边界的事件**，场末压缩如同「开完会写纪要」，且让常驻席位上下文**以场为界**收敛。

**扩张与约束必须分属独立席位**（对齐 Tianshu `council-routing.ts:36-38`）——同一个席位既提方案又砍方案，等于自己跟自己妥协。

### 4. 冲突检测是纯结构化比对，零关键词匹配

这是**能做成纯函数**（零 I/O、零 Date、给定输入输出唯一）的前提。三类冲突来源（对齐 Tianshu `council-plan.ts:184-231`）：

1. **addition id 碰撞且 detail 不同**
2. **high 风险 vs 同一 itemId 上的推荐备选**
3. **blocking challenge**（登记为 `severity:'blocking'` 的冲突）

**比较一律精确相等，绝不用 `includes`**（空 id 会让 includes 永真）。冲突按**无序对**去重，key 用排序后拼接再哈希（`(A,B)` 与 `(B,A)` 同 key）。

### 5. 两阶段扇出：r2 只在「有冲突」时发生

```
r1：全员并行盲出（各自看不到彼此）
  ↓
aggregate → 有冲突 且 maxRounds ≥ 2 ?
  ↓ 是
r2：只输出 { conflictKey, stance, argument }，stance ∈ concede|hold|revise
    且**能看到彼此 r1 的摘要**（交叉质询的关键）
  ↓
resolveConflicts → 只**追加**化解注记，不改写原条目
```

**无冲突则零额外扇出**（退化为单轮）。r2 解析失败**不重试**（按 hold 处理——收敛轮不追求满席）。

### 6. 裁决：三值离散，**没有 merged 这个位置**

```ts
type SeatVerdict = 'accepted' | 'rejected' | 'deferred'
```

**「禁止折中平均」靠三层保证**（对齐 Tianshu）：

1. **数据结构层**：verdict 只有三值，**不存在 merged/blended**——A 的 detail 和 B 的 detail 永远不会被拼成中间态
2. **收敛层**：r2 化解后**追加**注记（`detail += "\n[r2 收敛] ..."`），不重写
3. **拓扑层**：合成由第三个算子（平衡柱）承担，它是「产出单一方案」的提案席，不是求平均的 reducer

**不变量**：每条 addition/risk/challenge/alternative **恰好产生 1 条决策（无静默丢弃）**；`deferred ≠ 删除`。

### 7. 否决可被辩论化解，不可被主控绕过

`blocking` challenge 登记为 `open → (concede|revise) → resolved` 的冲突：

- **未 resolved 时拒绝产出可执行计划**（`compileCouncilPlan` 返回 `ok:false, vetoes`）
- 化解的**唯一途径**是 r2 中某席位对这条 conflictKey 显式让步/修订
- `persisted`（坚持）与 `open` 一样是硬拦

**语义是「可被辩论化解的否决」，不是死锁**——但也**不是主控拍板能绕过的**。

### 8. 法定人数 + fail-loud

- 解析失败**单席重试一次**（换后缀做队列去重）
- 有效席位 < `⌈2/3⌉` → **直接抛错，不静默降级**
- 理由：「没意见」和「没解析出来」必须可区分

### 9. 与 team 的关系（三者并存）

| | 语义 | 拓扑 |
|---|---|---|
| `subagent` | 派一次活拿结果 | 树 |
| `workflow` | 确定性 DAG | DAG |
| `team` | 对等协作 | 树 + 对等数据面 |
| **`council`** | **结构化对抗审议** | **team 之上的编排策略** |

### 10. 结构化裁决出口（`rendered` + `verdict`）

**问题**（审计 C8）：`convene_council` 只返回 `renderVerdict(...)` 的**渲染字符串**——程序无法据此消费，「裁决 → 编译为可执行任务」（C6 执行闭环）就无从落地。

**修法**：`output = { rendered, verdict }`——`rendered` 给人/模型读（原文本一字不动），`verdict` 给程序消费：

```ts
interface CouncilVerdict {
  mergedItems: PlanItem[]         // 合并后条目
  decisions: CouncilDecision[]    // 每条产出恰好一条（无静默丢弃）
  conflicts: CouncilConflict[]
  vetoes: { key, description, itemId? }[]  // 未化解 blocking；空 = 通过
  failures: SeatFailure[]         // 含 timeout 类（决策 11）
  seats: { authority, pillar, model? }[]   // 异构可审计
  round2Used: boolean
}
```

**为什么两者同源**：都由同一份 `aggregate` 构造，**不可能**出现「文本说通过、结构说否决」的分叉。`vetoes` 非空即「未通过」——调用方**不必解析文本**（对齐 dsh 工具返回结构化 JSON 的做法）。

### 11. 成本与超时护栏（席位后台 + 限时 + 超时止损）

**问题**（审计 C7）：席位跑的是**完整 LLM 会话**（实测单个成员可连续跑 **24 分钟**、213 次工具调用），而 `convene_council` 同步阻塞 Lead 直到全部席位返回——一个跑飞的席位就能把 Lead 钉死，且 LLM 调用持续烧钱。

**修法**（复用既有机制，不新增原语）：

| 项 | 做法 |
|---|---|
| 席位执行 | 走成员的 **`run_in_background`**（决策 14）+ `waitForMember` 限时收——编排侧不再同步等会话跑完 |
| 等待上限 | 工具参数 `timeoutMs`（缺省 **300s**、上限 **3600s**、下限 100ms）——对齐 bash/wait_agent 惯例，因席位是完整会话故放宽 |
| 超时处置 | **主动 `interruptMember` 止损**（只放开等待而不叫停，LLM 照样在烧）；该席位记 `SeatFailure{kind:'timeout'}` |
| 失败分类 | `seat_error`（席位抛错）/ `malformed_json`（产出不可解析）/ **`timeout`** 三者可区分（决策 8 的粒度延伸） |
| 法定人数 | 照常按**有效产出**判：个别超时不影响裁决（其余席位产出不丢）；全部超时 → 法定人数不足 → error（不静默空裁决） |

**为什么不自动重试超时席位**：超时的含义就是「它已经跑了 budget 还没回来」——再给一轮预算等于没有预算。要复议由调用方显式传 `maxRounds:2`。

### 12. 执行闭环：裁决**显式**编译为任务（`council_compile_plan`）

**问题**（审计 C6）：议会只产出裁决（文本 + 结构化），**没有人把它变成任务**——任务板上一条都没有，成员无从认领。所谓「以队列入账、由任务板消费」此前只是说法。

**为什么不自动**（用户定，A/B 二选一后取 B）：`convene_council` 是**评审**工具，不该偷偷改任务板；且一次议会可能给出多条 accepted，Lead 常只想先做其中几条——自动全建反而要它再删。故编译是**独立动作**，也符合「工具只做一件事」。

**读什么**：裁决从**会话日志**读（它就是 `convene_council` 的 `tool/result` 输出）。**不为已记录的事实再造 `council/*` 事件**——事件日志里已有，重记一份就是重复真相。

| 规则 | 说明 |
|---|---|
| 授权 | **仅 Lead**（它写任务板） |
| 前置 | 有裁决（否则 error「先 convene_council」）；**无未化解否决**（对齐决策 7：否决挡住「可执行产物」） |
| 编译源 | `verdict.mergedItems` 逐条 → 一条任务（`subject` = 标题截断 ≤200、`description` = 标题 + 细节 + `[council:<itemId>]` 标记） |
| 归属 | **pending 无主**——沿「任务是主动认领的，不是派发的」（决策见 agent-team） |
| 幂等 | 任务 description 带 `[council:<itemId>]`；已有该标记的条目**跳过**（重复调用不灌重复任务，判定来自任务板本身，无需额外状态） |
| 子集 | `itemIds` 可选，只编译指定条目 |
| 部分失败 | 中途抛错（如任务数上限）**如实报账**已入账的 taskId，不回滚（日志 append-only） |

**与 `rendered` 的关系**：编译**只信结构化的 `verdict`**（决策 10），绝不解析渲染文本——这正是决策 10 的意义。

### 13. 执行回执与义务核验（`team/task/result` + `task_report` + obligations）

**问题**（C6 的剩余前提）：任务完成只落一个 `status='completed'`——**没有结论、没有证据、没有度量**；而 `reconvene`（执行失败复议）需要「失败原因」，`obligations`（义务核验）需要「跑过的命令与结果」。**没有回执，这两件事都无从挂载。**

**市面参考（实读）**：

| 来源 | 形状 |
|---|---|
| claudecode `agentToolResultSchema`（`agentToolUtils.ts:227`） | `{agentId, content[text], totalToolUseCount, totalDurationMs, totalTokens, usage}`——**结论 + 度量**，不是 transcript |
| claudecode 任务状态 | `running / completed / failed / **killed**`——「被打断」独立于「失败」 |
| claudecode `extractPartialResult`（:488） | 被 kill 也交**部分产出**（最后一条 assistant 文本）——**没干完也要有回执** |
| dsh `TeamTaskSnapshot`（`types.ts:74-83`） | 任务板**无回执字段**——dsh 把执行结果留在别处，本条**没有现成范式可抄** |
| OpenAI Agents SDK `handoffs` | handoff 默认**整段会话接管**；「压成摘要」是可选特性（默认关） |

**修法**：新增**独立事件** `team/task/result`（**不塞进 `team/task`**——后者是状态快照 + revision CAS，回执是**追加事实**，两者性质不同）：

```ts
{ taskId, status: 'completed'|'failed'|'interrupted', summary: string,     // 结论（交付面）
  evidence: [{ command, exitCode, output? }],                              // 义务核验的证据
  metrics?: { toolUses, durationMs, tokens? },                             // 度量
  error?: string, by: string }                                             // 失败原因 / 谁报的（身份 id）
```

| 规则 | 说明 |
|---|---|
| 授权 | owner 或 Lead；任务须 `in_progress` |
| `interrupted` | 与成员中断语义同构（≈ claudecode `killed`）；**reconvene 只认 `failed`**——被叫停不是「干不成」 |
| 紧凑而非全文 | 回执是**交付面**；完整过程在成员会话日志里，回执只留追溯入口 `by`（对齐「handoff 用紧凑状态」的本意；OpenAI 默认全文是反面参照） |
| 完成门（**先交回执再完成**） | `complete` 要求「最近一条回执 `status='completed'`」→ 否则 `TEAM_TASK_RESULT_REQUIRED`。**「完成了」不能只是一句话** |
| 义务核验 | 任务 `obligations: string[]`（create/edit 声明）；`complete` 时逐条比对**回执证据**（命令逐字相等且 `exitCode=0`）→ 未覆盖 `TEAM_TASK_OBLIGATION_UNMET` 并点名 |
| **核验的是「声明 vs 证据」** | 服务**不自己跑命令**：跑命令要走 bash 工具的 policy/沙箱，任务板服务不该偷偷执行 shell；且回执是自报，核验只保证「声明被证据覆盖」，不保证证据未伪造（诚实标注，见下） |
| 投影层 | 悬空回执（引用不存在的任务）→ 拒应用 + 记 failures |

**诚实性边界**：回执由执行者自报。系统能保证的是**结构完整 + 声明被覆盖**（每条 obligation 都有 exitCode=0 的证据），**不能**保证证据没被伪造。要更强保证得让服务自己跑命令（涉及沙箱与权限），本决策不做——宁可说清边界，不假装有而实际没有。

### 14. 执行失败复议（`council_reconvene`）

**问题**（C6 最后一块）：任务失败后，要么原样重试（大概率再失败一次），要么换人做——**没有「把失败当成新证据，让议会重审」这条路**。而复议的前提（机器可读的失败原因）已由决策 13 备好。

**修法**：新工具 `council_reconvene({taskId, seats?, maxRounds?, timeoutMs?})`——把**失败回执**作为既定事实喂回议会：

| 规则 | 说明 |
|---|---|
| 授权 | **仅 Lead**（与召集同——都是借 spawnTeammate 的编排） |
| 前置 | 任务存在；**最近回执 `status='failed'`**。`completed`/`interrupted`/无回执 → error 并说清原因 |
| **只复议 failed**（用户定） | `interrupted` 是「被叫停」不是「干不成」——复议它等于对超时抱怨；`completed` 更无从复议 |
| 待审「草案」 | **该任务本身**（`id` = taskId、title = subject）+ `【失败回执】{error ?? summary}` 附在 detail 里——席位看到的是「它做过、且这样失败了」，不是凭空再议 |
| 轮数缺省 | **2**（复议场景默认允许交叉质询：一次失败往往需要席位互相质询才收敛） |
| 只读编排 | **不改任务板、不改原任务状态**；产出新裁决交回 Lead（随后可用 `council_compile_plan` 立新任务，或 `edit`/`reassign` 原任务） |

**为什么不是「自动重试」**：失败的语义是「这条路没走通」。自动重跑同一条路是赌博；把失败喂回辩论是要**换个方案**。要让工具自己重试就该用 `team`/`workflow` 的重试语义，不该借复议之名。

**复用**：编排抽成 `runCouncil()`（召集与复议共用同一条流水线：并行盲出 → 隔离失败 → 法定人数 → 条件 r2 → 场末压缩），复议只是**换了个草案与轮数缺省**。

## 工具

| 工具 | 语义 |
|---|---|
| `council_reconvene` | 对**执行失败**的任务召集复议（仅 Lead；只认最近回执 `failed`；失败回执作为既定事实进草案；只读编排不改任务板） |
| `task_report` | 交**执行回执**（owner/Lead；任务须在办）：结论 + 证据 + 度量；`complete` 前必须先交成功回执 |
| `council_compile_plan` | 把**最近一次裁决**编译为任务板上的任务（仅 Lead；无未化解否决才可编译；`itemIds` 可只选几条；带幂等标记） |
| `convene_council` | 召集议会：传 `objective` + `draft`（待审方案）+ 可选 `seats` / `maxRounds` / `timeoutMs`；返回 `{ rendered, verdict }`（结构化：条目/决策/冲突/**否决**/失败/席位） |

**席位通过 `spawn_teammate` 创建**（复用既有工具，不新增成员原语）；`convene_council` 负责**编排**（扇出 → 聚合 → 条件 r2 → 裁决）。

## 约束

| 项 | 缺省 | 用途 |
|---|---|---|
| `maxRounds` | 1 | 辩论轮数上限（1 = 只跑 r1；2 = 有冲突时扇 r2） |
| `timeoutMs` | 300000 | 单席位等待上限（ms，上限 3600000）——超时即中断止损并按失败留痕 |
| `quorumRatio` | 2/3 | 法定人数（有效席位低于此比例则抛错） |
| `seats` | 三柱 5 席 | 可覆盖（含每席 `model`） |

## Out of Scope

- **Tianshu 的领域概念**：星域权能、瑶光门、卡巴拉结构、qliphoth 检测——**不照搬**，只提取机制
- **计划编译/执行**（`compileCouncilPlan` → UnifiedPlan → `executePlanWaves`）——daluo 的 council 产出**裁决结果**，执行交回 Lead 用既有 team 工具
- **契约封印（seal）**：Tianshu 的 digest 防改写机制——daluo 的事件日志本身不可变，无此需求
- ~~**reconvene（执行失败复议）**~~ —— **已实现（决策 14）**
- **`obligations` 的机器执行**（由服务自己跑 gate 命令而非只比对自报证据）——**刻意不做**：跑命令要走 bash 的 policy/沙箱，任务板服务不该执行 shell（决策 13 已记边界）
- **obligations 义务账的机器核验**（跑 gate 命令）——本期只列账

## Testing 判据

- **纯函数裁决**：`aggregateCouncil` 给定输入输出唯一；每条产出恰好 1 条决策（无静默丢弃）
- **冲突检测**：三类来源各自可触发；无序对同 key；空 id 显式拦截（不用 includes）
- **两阶段扇出**：无冲突 → 不扇 r2；有冲突 + maxRounds≥2 → 扇；r2 只收 rebuttals
- **blocking 否决**：未化解 → 拒绝产出；r2 concede/revise → 化解；persisted → 仍拦
- **禁止折中平均**：verdict 无 merged 值（类型层）；收敛只追加不改写
- **法定人数**：有效席位 < 2/3 → 抛错（不静默降级）
- **失败复议**：failed 回执 → 复议产出新裁决（草案 = 任务 + 失败回执）· completed/interrupted/无回执 → error（各自说清原因）· 未知任务/非 Lead → error · 复议**不改任务板** · 与召集共用 `runCouncil`（法定人数/隔离/r2 语义一致）
- **回执/义务**：无成功回执 → `complete` 拒（`TEAM_TASK_RESULT_REQUIRED`）· failed/interrupted 回执不解锁完成 · 义务未覆盖或 exitCode≠0 → `TEAM_TASK_OBLIGATION_UNMET` 且点名 · 逐字相等比对（不模糊）· 回执落身份 id · 悬空回执 fold 拒 · 义务规范化去重 · `interrupted` 与 `failed` 可区分
- **显式编译**：无裁决 → error · 有未化解否决 → error 且**一条任务都不建** · 逐条建 pending 无主任务（description 带标记）· 重复编译**跳过**（幂等）· itemIds 子集只编译选中 · 超长标题截断到 200 且全文保留在 description · 非 Lead → error
- **超时护栏**：某席位超时 → `failures.kind='timeout'` 且其余产出不丢 · 超时后席位**被中断**（不再 running）· 全部超时 → 法定人数不足 error · 席位后台执行不阻塞编排
- **结构化出口**：`output.rendered` 与 `output.verdict` 同源 · `verdict.decisions` 无静默丢弃 · blocking 未化解 → `verdict.vetoes` 非空（程序可判未通过）· `seats` 带 model 可审计
- **E2E**：真 AgentRunner + 真 team，Lead 召集 → 席位产出 → 裁决

---

# 演进（2026-10-14 第 103 批）：专有三件（oracle / librarian / painter）的裁定（`G2-54`，只读核对）

条目记「无」，核对后**两件已有对应物、一件改走既有通用面**：

## 一、oracle（第二意见推理）⇒ **议会**，而且比「第二次调用」更完整

本仓的 `convene_council` 家族（`agent/council/tools.ts`：`convene_council` / `council_reconvene` /
`council_compile_plan`，席位就是 team 成员，见 `spec/council.md` 决策 12）就是「第二意见」的形态 ——
而且它把「第二次问谁、结论怎么用」都定死了：

- **多席位**而不是单次重问（争议点由**人**定：谁在场、谁少数派）；
- **裁决是显式事件**（`council/verdict`）并可编译成任务板（`council_compile_plan`）；
- 有超时护栏（某席位超时 ⇒ 计 `failures.kind=timeout`，**其他席位产出不丢**，法定人数照常判）。

⇒ 「再问一个模型一句」这种更薄的形态**不需要单独做一个工具**（现成的 `spawn_teammate` / `subagent`
都能干，且它们的产出进同一条事件日志）。

## 二、librarian（跨库检索）⇒ 三条既有检索面各管一类「库」

| 「库」 | 本仓工具 |
|---|---|
| 代码结构 | `repo_graph`（模块导出符号 / 依赖谁 / 谁依赖它 / 从符号追 import 链，引用带 `文件:行号`） |
| 文本（含本仓以外的工作区文件） | `grep` / `glob` |
| **过去的会话** | `session_search`（+ 派生检索索引） |
| **外部知识库/服务**（文档库、数据库、API） | **MCP**（`spec/mcp-client.md`：本仓唯一的通用外部接入面，工具名 `mcp__<server>__<tool>`） |

⇒ 不再造一个「librarian」当第四套检索 —— 「跨库」这件事在本仓就是**上面四条各管各的**，
再由模型自己拼（我们不在内核里做「先查哪库再查哪库」的路由，那是提示词/技能该管的事）。

## 三、painter（图像生成）⇒ **走 MCP**，不内建

- core 里 `generate_image` / `painter` 这类东西**零命中**（这是真的缺）；
- 但**图像回传的那条管线早就通了**：工具结果的 `images` 字段 → `planToolImages` 攒 data URL →
  请求里作为 image 分片附在整轮工具消息之后（`spec/mcp-client.md` 演进节 + `agent/tool-images.ts`）。
  也就是说：**一个提供图像生成的 MCP server，它的产物本来就能被模型看到** —— 不需要内建工具；
- 内建反而要先绑一个 provider（哪家？谁的 key？计费怎么算？），而本仓对「绑外部服务」一律走
  「用户自己配」（`DALUO_MCP_SERVERS`）。
- **触发条件**：真出现「要让 agent 生成图且用户已经配了图像 provider」的现场 → 第一步是确认
  **MCP 那条路够不够**（大概率够：产物能回传、权限走既有门），不够再谈内建。

**判据**：本条是纯裁定（无代码），四处的判据即它所引用的那些 —— `council` 的 e2e/超时护栏、
`repo_graph`/`session_search` 各自的判据、以及 `tool-images` 那条「图真的进请求」的判据。

---

## 演进：议会簇六条逐条核对（`G5-28`/`29`/`30`/`31`/`32`/`51`，2026-10-14 第 115 批）

上游把「多视角决策」做成一族原语（单轮 Arbiter / 强制工具的结构化输出 / 席位补偿 / 权重投票 / 预算闸 /
多席联合会审）。本仓的对应物是**一个**议会：**席位可配 + 多轮复议 + 显式裁决事件 + 法定人数 + 席位超时**，
逐条对下来**形态不同**或**已在**（唯一真缺的是议会级 token 账）。

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G5-28` 单轮 Arbiter（事实进、结构化决策出、每次落盘、解析失败标 error 不与真 pass 混淆） | **形态不同**：本仓的裁决体是**多席位议会**（`convene_council` / `council_reconvene` / `council_compile_plan`），不是单轮裁断者 —— 而「不与真 pass 混淆」这半**逐字对上**：席位产出**解析失败单独一档**（`SeatFailureKind` 闭集：`seat_error` / `malformed_json` / `timeout`），**法定人数 = ⌈2/3⌉** 不够就**不出裁决**（报「法定人数不足（N/M 席位可解析）」）；裁决本身是**显式事件**（每次落盘）。**触发条件**：真出现「多轮议会太贵、多数场景只需一发裁断」的实测 ⇒ 那时给议会加**单轮档**（席位照配、`maxRounds: 1` 已是现成旋钮），而不是另造一个 Arbiter 工具 |
| `G5-29` 结构化输出用「必须调用工具」而非解析文本（`createStructuredOutputTool` + 反向扫消息兜底） | **形态不同，且有理由**：本仓走 **schema 校验文本**（`llm/structured.ts` 的 `parseStructured`：剥围栏 → JSON → zod 校验；**纯函数、不抛**，吞不吞由调用方定 —— auto-memory 有意吞、guardian fail-closed）。**强制 `tool_choice` 与本仓的「模型自己选工具」打架**（同 `G5-60` 的裁定），而「解析失败怎么处置」这件事我们做得更细：调用方按自己的 fail 语义定，而不是让框架默认吞。**触发条件**：真出现「模型老是不给 JSON、围栏/前后话术把解析带偏」的实测 ⇒ 那时加**一个显式的结构化输出工具**（作为可选通道），而不是把全局 `tool_choice` 改成强制 |
| `G5-30` council 席位失败补偿与裁决闭环（失败席位记档、聚合继续；不保证任务被执行回执） | **已在**：①**失败记档**：每席位失败带 `kind` + 理由进裁决结果（`failures`），**其他席位产出不丢**、聚合继续（判据真跑：某席位超时不影响法定人数判定）；②**裁决闭环**：裁决给**阻塞项硬拦**，通过后由 `council_compile_plan` **显式**编译成任务板任务（不自动建），任务完成要交**回执**（`task_report`：结论 + 证据 + 度量，complete 前必须有成功回执）。**残差如实记**：席位自己「保证任务真被执行」的回执不由议会负责（那是任务板 + 完成门的事）——**与本条上游口径一致** |
| `G5-31` 投票 / 权重 / 人数可配（当前固定 3 柱且缺省席位名硬编码） | **人数与模型已可配**（`seats: [{authority, pillar, model?}]`，缺省三柱只是**缺省**；`maxRounds`、`timeoutMs` 也都是入参）——TODO 注记里的「固定 3 柱」是**旧注记**。**「权重」不做**：本仓的裁断不是票数加权，而是「**阻塞项 = 硬拦** + 法定人数」——加权票会让「谁的话更算数」变成一个需要解释的数字，而阻塞项机制直接说清「哪一条挡住了、下一步调什么工具」。**触发条件**：真出现「同一批席位里确实存在实力差异、需要按权重合票」的实例 ⇒ 那时先定权重的**来源与可审计性** |
| `G5-32` 议会级 token / 时长预算闸 | **时长已在 / token 不做**：单席位 **超时上限**（`timeoutMs` + `SeatTimeoutError`，超时**中断该席位**且不影响其他席位与法定人数）已经在；**议会级 token 总账**没有 —— 每次席位调用的 token 在事件日志与 `daluo usage` 里可查，但没有「这一届议会累计超了就终止」的闸。**触发条件**：与 `G5-59`（turn 级共享预算账本）同源 —— 真出现「一次议会把预算花在哪儿说不清」的现场 |
| `G5-51` 多席联合会审（`/review max` 五席联合，测试绿不算数、复现通过才算） | **已在（形态不同）**：本仓不是「固定五席的 `/review`」，而是**席位可配的议会**（人数/模型/轮数都入参）+ `council_reconvene` 把**失败回执**喂回重审（只认 failed）；而「测试绿不算数、**复现通过**才算」这半**逐字对上**：交付要过**复现门**（主控拿 worker 自报通过的那条命令**亲手再跑一遍**，不可复现 ⇒ node `failed`）——比「测试绿」更严。**触发条件**：真出现「需要固定编制（例如法定五席）的评审仪式」⇒ 用 `seats` 传五席即可，不另造 `/review` |


## 演进：席位数上限 —— 预算闸不许交给被审对象（`P1-50` 的议会半边，2026-10-21）

**缺口**：`seats` 是**模型自填**的入参（`convene_council` / `council_reconvene`），而每个席位
都是一次**完整 LLM 会话**（team 成员的 session）。此前既没有席位数上限、也没有并发闸——
模型一处入参就能扇出 N 席全并发。上游 `H#19`（council 一次 = N 席 × 多轮，无预算上限）点的正是这里。

**动手时先撞到一个「两处各说各话」**：第一版把上限写成常量 9，判据立刻红——
`expected 8 to be 9`：`TeamService` 的 `councilSeats` 缺省配额是 **8**，第 9 席在 `spawnTeammate`
层被拒，于是模型看到的不是「席位过多」而是「法定人数不足（8/9 席位产出可解析）」。
**两个上限各定一个数，必然漂**；而且漂的时候报错落在错误的那一层。

**落法**：
- `TeamService.seatCapacity()`（只读 getter）——议会席位数上限**只认这一个来源**
  （装配方把 `councilSeats` 调小，议会这边跟着变小）；
- `agent/council/limits.ts` 的 `resolveCouncilSeats(input, fallback, capacity)`：超限 **fail loud**
  （`TeamError('COUNCIL_SEATS_EXCEEDED')`，文案例出「几席 > 上限几」），而且**不截断**——
  截断会悄悄削弱评审，而裁决语义（法定人数 ⌈2/3⌉、冲突、否决）全是建立在这张席位表上的；
- 闸在**扇出之前**：超限时一个会话都不起（判据钉 `spawned === []`）——「起了再掐」等于预算已经烧掉。

**并发闸 = 席位数上限本身，不另加池**。r1/r2 是**全并行**扇出，这是有判据钉住的设计
（「5 席议会不该是 5 倍墙钟时间」用**确定性屏障**判执行区间重叠——不是计时断言）。
加池等于拿一个没量过的收益（限流风险）去换一个量得到的代价（墙钟）。上限（缺省 8）已把并发钉住，
与 dispatch 的 10、后台子代理的 20 同档。**重估条件**：真出现「上限档并发打爆端点/本地资源」的
现场，再按那次的实测数字定池的大小。

**顺带修一处文档漂移**：`convene_council` 的 description 写着「默认 5 席」，实际缺省是 **3 席**
（`DEFAULT_COUNCIL_SEATS` 三柱各一）——现在写成 3 席并改成从常量取数，同时把席位数上限告诉模型。

**判据 2 条**（`packages/core/test/agent/council-tools.test.ts`）：超限 ⇒ error + `spawned` 为空；
**恰好上限 ⇒ 每席都真起得来**（上限若比 team 配额大，这条就红——它钉的正是「单一来源」）。
**变异 3/3 真红**：① 去掉上限判定；② 上限另定一个数（999）；③ 判定挪到扇出之后。

**一次自我否决（记下来）**：本来还写了一条「上限档全并行（同时峰值 == 真起的席位数）」的计时判据，
它在 `npm run check` 的满负载下**飘了**（峰值 3 vs 8）——席位 spawn 的临界区是异步串行段，
负载高时进场被打散。同族的既有判据早写明「不用时长断言，用确定性屏障」，我这条正是那个反面教材，
**删掉**：全并行由那一条 5 席屏障判据钉着，上限的「不另加池」写在上面这段里，不需要第二条计时判据。

---

# 演进（2026-10-23）：便宜的单轮裁定点，**今天有没有人需要**

**起因**：`P1-56`（roadmap 的「部分实现」行）主张缺一个「独立、便宜、可预测的单轮裁定点」，最短路径
仍是开一场议会。上面 `G5-28` 已判**形态不同**并给了触发条件（「多轮议会太贵、多数场景只需一发裁断」），
届时路径是**给议会加单轮档**（`maxRounds: 1` 本就是旋钮，`council_compile_plan` 缺省就是 1），不是另造
一个 Arbiter 工具。本次不重复裁定，而是**量一量那个触发条件今天成不成立**。

## 一、实测（本仓 `.daluo/sessions`，86 份会话日志 / 4137 条事件）

| 读数 | 值 |
|---|---|
| 工具调用总数 | **1377** 次 |
| **团队模式**（`prompt/system` 的工具面里出现 `convene_council`，即 `enableTeam` 装配过）的会话 | **44 份** |
| 这 44 份里的工具调用 | **1118** 次 |
| 其中 `convene_council` / `council_reconvene` / `council_compile_plan` | **0** 次 |
| 其中 `subagent` | **1** 次；`workflow` **0** 次 |

也就是说：**议会开着门的时候一次都没开过会**。「多轮议会太贵」这个前提还没有现场——贵的东西没人用过，
再造一个便宜替代品没有可替代的对象。

## 二、裁定：维持「形态不同 / 不做」，但把触发条件写实

- 触发条件（改写后的两档，任一即做）：
  **(a)** 议会真被用起来了、并且被嫌慢/贵（现场形态：一次评审里席位跨多轮 + Lead 被钉住的时间可测）
  ⇒ 走 `maxRounds: 1` 的单轮档，并把「单轮档的裁决为何仍可信」（法定人数、解析失败档）写进裁决文案；
  **(b)** 出现「**没有 team 也要第二意见**」的现场 ⇒ 那时先看 `subagent`（一次调用、独立上下文）够不够，
  不够再谈工具形态。
- **不做**的理由不是「贵不贵」，而是**没有消费方**：本仓既有口径是「没有消费方不铺空壳」。

## 三、一条**未证实**的观察（不据此动手）

44 份团队模式会话里议会 0 次、`subagent` 1 次。这有两种解释：**不需要**，或**模型选不中**（工具描述
没写清「什么时候该开议会」）。今天没有任何证据能把两者分开 —— 要分开得做一次对照实验（拿一个真评审
任务，看模型在有/无提示词引导下会不会选议会）。在拿到那个证据前**不改工具描述**：改描述是产品承诺，
不能靠猜测。

## 演进（2026-11-05）：第 7 刀——随 team 拆出 core 成 @daluo/team

议会与 team 同包（用户拍板「team+council 一包」）：席位就是成员，`council-tools` 直接
import TeamService——拆两包只会造一条假边界。四文件改名搬至 `packages/team/src/`
（`plan.ts→council-plan.ts`、`names.ts→council-names.ts`、`limits.ts→council-limits.ts`、
`tools.ts→council-tools.ts`）。

接线不变式：议会三工具仍只在有团队装配时挂（`createTeamAssembly` 的 createFor 里，
convene/reconvene/compile 与六 team 工具同一批产出）；场末压缩的 `seatLogFile` 仍是
createFor 入参（路径约定在内核 `session/team-paths.ts`，第 7 刀拆分线）；裁决读取
（`lastVerdict` 从会话日志读 tool/result）随包走，**不为已记录的事实再造事件**的口径不变。

结构化出口登记改址：`council 席位产出`（SeatContributionSchema）与 `council r2 复议表态`
（RebuttalsSchema）两条的 `文件` 列指向 `packages/team/src/council-tools.ts`——结构化契约
闸扫描面同步加 `packages/team/src`（摘掉 ⇒ 「扫描面低于下限」红）。corruption-policy 的
`EventLog.restore` 条目同址改写（席会读所在会话日志当上下文，容忍末行残行 + 落修复账）。
