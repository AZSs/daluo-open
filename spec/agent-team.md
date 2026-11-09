# Agent Teams：对等多 agent 协作

> 状态：**accepted（实施中）**。参考实读：**claudecode**（`TeamCreateTool` + `SendMessageTool` + `Task*` 四件套）、**dsh 0.1.5**（`experimental/agent-team` 等 5 包，~3,776 src 行）。经实读 **15 个参考项目**确认这是**少数派能力**（详见「上游实证」）。

## Problem Statement

daluo 现有的多 agent 手段是**父子单向**：`subagent`（派一次活拿结果）+ `workflow`（一次性 DAG）。缺的是 **对等协作**——一组**命名成员**，彼此可发消息、共享一块可变的任务板、按需认领工作。

**两类成员，生命周期不同**（2026-09-11 澄清，与 dsh 的关键差异）：

| | 常规 team 成员 | 议会席位 |
|---|---|---|
| 身份 | 用户自定义名（`查bug-1`） | **大罗编制**（元始天尊/灵宝天尊/道德天尊…） |
| 生命周期 | **临时**——干完 `dismiss_member` 释放 | **常驻**——永不释放（重复召集用 `wake_member` 复用） |
| 配额 | `maxMembers`（默认 8，**按未 released 计**） | `councilSeats`（**独立配额**，用户自负成本） |
| 上下文 | 不需要积累 | **需要积累**（记得历次审议） |

**为什么与 dsh 不同**：dsh 的成员**全为常驻**且 `maxMembers` 语义是「历史累计」（`README.md:51` 原文 `Maximum teammates a team may ever create, including failed ones`）——在「QA 拉 3 人查 bug、干完散伙」这个 daluo 的主场景下，**查 10 轮就爆配额**。dsh 没有这个问题是因为它没有「重复组织临时小组」的用法。故 daluo 取「临时成员 + 墓碑释放」，同时**保留常驻能力的载体（议会席位）**。

**配额分两套**（用户定）：常规成员与议会席位**互不挤占**——席位是「长期资源承诺」，临时员工是「按需消耗」，成本性质不同。

dsh 的问题定义原文（`.agents/notes/implemented/feature/2026-08-05-agent-teams.md:9`）：

> The subagent seam supplies fresh/fork providers, durable child Sessions, FIFO follow-ups, and cold-resumable Activations. **Its direct-parent controls do not provide peer communication, a stable named roster, or shared task ownership.** A coordinator can create several workers, but workers cannot address one another, durable follow-up intent lives only in target inboxes, and no common compare-and-set board prevents stale assignment updates.

## 上游实证（15 项目实读，2026-09-11）

| 形态 | 项目 | 关键证据 |
|---|---|---|
| **对等团队**（三件套齐全） | **claudecode / dsh** | claudecode：`TeamFile.members[]` + `inboxes/{name}.json` + `tasks/{team}/`（owner/blockedBy/claim）；dsh：三者**均进 Root Session 日志** |
| **议会审议**（席位 + 辩论 + 裁决） | Tianshu | `council/` 12 文件 1,700 行：`CouncilSeat`（authority+charter+席位专属 provider/model → **异构议事会**）、`runCouncilDebate`（r1 有冲突才扇出 r2 反驳，r2 可见彼此 r1 贡献做**交叉质询**）、三柱对抗（expansion/constraint/balance，**禁同席「又给又砍」**）、`challenges.severity:"blocking"` **可否决计划** |
| 层级委派（父子 + 深度限） | codex / wave-agent / sirius-base | 单向、无 roster、无共享板 |
| 仅对等消息层（无团队） | sirius（`src/inbox/`：任意 session/actor 可投递 + 唤醒） | roster 是**死代码**、task 是 per-session 树 |
| 无 | pi（明文「No sub-agents」）、xiaohu（明文 OOS）、vega、popo-sdk、procode-ide、sandbox-workbench、hicode-sandbox | — |

### 两条警示

1. **sirius 试过「team 成员互发消息」，然后主动删了**——`test/team/migrate-to-inbox.test.ts:97-121` 是墓碑测试，断言 `tool/team.ts`/`team.txt` **必须不存在**、`Team.Interface` 不得再暴露 `sendMessage`/`checkMessages`/`readState`。**警示**：对等消息层若与既有 inbox 重叠，team 层会被判为多余抽象。daluo 的 `subagent_send` 是**父→子单向**且**进程内**，不构成重叠——team 的 mailbox 是**对等 + 落日志**，语义不同。
2. **Tianshu 的 `claim` 不是任务认领**——`work-order.ts:207` 的 claim 是**文件认领**（防写冲突），`workerFindingSchema.claim` 是"主张"。任务由 `task-planner.ts` **下发**，不可 claim。即「planner 派活 + 议会评审」vs「成员主动认领」是两种哲学。**daluo 取后者**（用户决策）。

## 关键决策

### 0. 成员释放（临时 team 用完就散）

**`phase` 四态**（新增 `released` 墓碑）：`provisioning → active | failed | released`，`active → released` 合法，**`released` 是终态**（不可复活）。

**语义差异**（vs `failed`）：

| | `failed` | `released` |
|---|---|---|
| 占名 | ✅（对齐 dsh「failed member permanently consumes its name」——起失败的成员不该被静默顶替） | ❌ **释放名字**（可重用） |
| 占额度 | ✅ | ❌ **释放额度** |
| 唤醒 | ❌ | ❌（终态） |
| 日志 | 保留 | **保留**（append-only 墓碑，可审计谁何时干过什么） |

**为什么需要**：dsh 的成员**全为常驻**、`maxMembers` 语义是「历史累计」——在「QA 拉 3 人查 bug、干完散伙」这个 daluo 主场景下，**查 10 轮就爆配额**。dsh 无此问题是因为它没有「反复组织临时小组」的用法。

**工具**：`dismiss_member(name)`（仅 Lead）——释放不再需要的临时成员。释放后同名可重新 `spawn_teammate`（临时工轮换）。

**议会席位不调用它**——席位是大罗编制、常驻（重复召集走 `wakeMember` 复用）。两套配额互不挤占（决策见「问题陈述」）。

### 1. 三件套进事件日志（原则①的硬要求）

**claudecode 把三件套存独立文件**（`~/.claude/teams/`、`~/.claude/tasks/`）——**daluo 不能抄**：那正是原则①禁止的「日志外另存真相快照」。

**dsh 存 Root Session 日志**（`foldTeam` 投影）——daluo 取这条。附带收益：修掉 daluo 现有已知弱点（`spec/async-subagent.md` 自认「异步结果不保证落日志」）。

新增三个 SessionEvent（**spec + schema + fold + 测试同 commit**，CLAUDE.md 红线）：

| 事件 | 载荷 | 语义 |
|---|---|---|
| `team/member` | `{ teamId, member: { id, name, context, kind, phase } }` | 成员加入（`id` = **身份**，决策 20；`name` = 可重用标签；`context: fresh/fork` = 上下文来源，**非模型供应商**；`phase: provisioning/active/failed/released`） |
| `team/message/queued` | `{ teamId, message: { id, senderId, senderName, targetId, targetName, content } }` | 消息**入队**（对等投递；durable，先于投递尝试；`*Id` 是身份、`*Name` 是投递时标签） |
| `team/message/delivered` | `{ teamId, messageId, targetId }` | **投递确认**（决策 27）：目标真收到才写；pending = queued − delivered |
| `team/task` | `{ teamId, task: {...} }` | 任务板**全量快照**（非 delta），`revision` 作 CAS 版本 |

**TeamId = Root SessionId**（隐式 Team，无创建事件）——对齐 dsh `types.ts:15-17`：

> Every ordinary runtime root is the implicit Lead of a Team identified by that root's `SessionId`. The Team has no creation event.

### 2. 扁平花名册（两家共识）

**只有 Lead 能创建成员**；成员**不能再创建成员**。claudecode 强制这条（`AgentTool.tsx:266-274`）：

> Teammates cannot spawn other teammates — the team roster is flat.

**不做 worktree 隔离**——claudecode 的 `worktreePath` 是**死字段**（全仓无人赋值），dsh 明确列为 limitation。成员共享 cwd。

### 3. 父子的不对称只在控制面

| 面 | 是否对等 |
|---|---|
| **控制面**（spawn / interrupt / reassign） | ❌ 仅 Lead |
| **数据面**（消息 / 任务认领） | ✅ 真对等——任意成员↔任意成员 |

### 4. 与现有能力的分工（三者并存）

| | 语义 | 拓扑 | 调度 |
|---|---|---|---|
| `subagent` | 「派一次活，拿结果」 | 树 | LLM 逐次调用 |
| `workflow` | 「确定性 DAG 一次性执行」 | DAG | 确定性调度器 |
| **`team`** | 「常驻命名成员 + 对等协作」 | 树（创建）+ **对等（数据面）** | LLM + 事件唤醒 |

### 5. 复用（实读确认）

| 设施 | 位置 | 复用方式 |
|---|---|---|
| DAG 环检测 | `agent/workflow/orchestrator.ts:31-66` | 任务板 `blockedBy` 校验同构 |
| 串行 annotator | `runner.ts:145-156` `makeAnnotator` | promise chain 防多 peer 并行撞 seq |
| 单例模式 | `agent/background.ts:109-120` | 三件套（singleton/getter/reset） |
| 工具面收窄 | `agent/tool-registry.ts:87-95` | `child()`/`restrict()` 已实现（注释标「预留接线」）——本期接线 |
| deps 注入缝 | `tools/subagent.ts:24-31` | 解循环依赖 + 可测 |

### 6. 必须新写

- **peer 执行器 `runPeer`**——**不是** `runSubagent`（后者会把 peer 降级成子代理：单向、从属、无自主工具面）
- **防递归新机制 `teamDepth`**——现有靠「子 run 不 enable」硬编码单层（`runner.ts:199`）；peer 需 enable 能力 → 旧防线失效
- **任务板 CAS**（`revision` 版本号，对齐 dsh `TEAM_TASK_STALE_REVISION`）

### 7. peer 执行与防递归（teamDepth）

**为什么不能复用 runSubagent**：subagent 是「派一次活拿结果」的从属执行体，工具面被 `subagentTools` 收窄且**不继承 subagent 能力**——单层防线正是建立在「子 run 不 enable」上。peer 恰恰相反：它是**对等成员**，必须拿到团队工具面（发消息 / 认领任务板），否则 mailbox 与 task board 无消费者，Teams 退化成 subagent。**peer 保留了团队能力，旧防线即失效**——必须换成显式深度控制。

**深度语义**（`teamDepth`，缺省 0 = Root/Lead）：

| 深度 | 角色 | 可否组队 |
|---|---|---|
| 0 | Root（隐式 Lead） | ✅ 可 spawn 成员 |
| 1 | peer（成员） | ❌ 不能再组队（扁平花名册的深度表达） |

判据 `canSpawnTeam(depth) = depth < TEAM_MAX_DEPTH`（`TEAM_MAX_DEPTH = 1`）。

**防线是结构性的，不是运行期拒绝**：超深时 `spawn_teammate` **根本不注册**——模型看不到该工具，而不是调用后被 TeamService 拒。理由：运行期拒绝依赖模型把 caller 传对才触发，而「工具不存在」对模型是硬事实（对齐 `subagent` 的既有做法——子代理无 subagent 工具）。TeamService 的 `TEAM_LEAD_REQUIRED` 是**第二道**防线，两道并存，不互相替代。

**peer 会话按名寻址**：peer 的 logFile 由**成员名**派生（`PEERS_DIR/<项目键>/<name>.jsonl`，非 randomUUID）——同名 = 同一会话，跨 run 续跑回到同态、可被 `send_message` 投递后唤醒。这是与 subagent（`sub-<uuid>`，一次性）的关键差别。目录用 `tmpdir` 且**按项目分桶**（决策 29：同名不跨项目互撞），**进程内可寻址，不宣称跨进程持久**（跨进程 session/mailbox 见 Out of Scope）。

**深度经 run 传递**：`RunInput.teamDepth` 由装配方传入，peer 执行时 `teamDepth + 1` 下传。缺省 0 → 现有调用方（CLI/chat/server）行为不变。

**落 active 前的门禁**（对齐 dsh `checkpointInitialPrompt`，`roster.ts:340-390`）：dsh 必须等到能从子 Session 读回那条 initial user message 才允许提交 `active`，否则宁可判 `failed`。**防的是「谎报可用」**——花名册说成员 active，但它的 prompt 根本没落盘，后续 `send_message` 投递、任务认领都建立在错误前提上。

daluo 的对应做法：`TeamServiceOptions.verifyPromptPersisted`（注入式探针），装配方在 runner 侧**从磁盘重读** peer 会话（`EventLog.restore(peerLogFile(name))`）确认 prompt 在内——不信任内存态。未注入则跳过（既有调用方行为不变）。不变量：**`phase === 'active'` ⟹ 磁盘上确有该 prompt**。

### 8. 装配：共享 Root 日志是硬要求

**`RunInput` 新增**：`enableTeam`（缺省 false）、`teamDepth`（缺省 0）、`teamName`（缺省 `lead`，作工具 caller）、`teamService`（**复用**的团队服务实例）。

**为什么必须复用同一个 `TeamService` 实例**：三件套落 **Root Session 日志**（决策 1），而 peer 跑在**自己独立的 logFile** 里（决策 7，peer 会话按名寻址）。若每个 peer 自建 `TeamService`（绑各自会话 log），则：

- A 建的任务进 A 的日志 → B 在自己的日志里看不到 → **claim 必失败**
- 花名册各记各的 → `list_agents` 看不到别的成员
- 消息投不进同一份真相

「共享任务板 / 对等消息」会名存实亡。故 Root 在 run 内建**一个** `TeamService`（绑 Root log），经 `RunInput.teamService` 传给所有 peer——**同一个实例 = 同一份真相**。

**循环依赖的处理**：`TeamService` 构造需要 `spawnPeer`，而 `spawnPeer`（runPeer）又要引用该 service——互为依赖。用**延迟绑定**解：runPeer 闭包引用 `bound`（`let`），`spawnPeer` 只在工具被真正调用时才执行，那时 service 必已赋值。不变量由闭包内显式 throw 表达（不可达分支，防未来误改顺序后静默用上 undefined）。

**串行器必须共用**：Root 日志有多个写入方（runner 的 request/dispatch、todo/goal 等元数据工具、团队事件）。各自维护 promise chain = 多条链并发读同一 `snapshot()` 算 seq = **撞号**。

真实事故（2026-09-11 组队审查）：`TeamService` 曾自建一条链，并发 spawn 时 `seq=13` 被写两次（`goal/set` 与 `team/member` 各算一次），随后 `EventLog.append` 因「lastSeq=14，收到 16」**崩掉整个 run**。

修法：`TeamServiceOptions.appendEvent` 注入式——runner 传**同一个** `makeAnnotator` 实例（该函数升格为「主会话单一写入串行器」）。对齐 dsh `TeamJournal.transact`（每 rootId 单一串行事务）。

> 残留：`request-step` / `tool-dispatch` 仍直接 `log.append` 自算 seq，目前靠「阶段串行」的约定而非结构保证；彻底做法是 `EventLog` 收口 seq 分配（改契约，单独立项）。

### 9. 成员独立模型（异构议事会）

**`spawn_teammate` 可传 `model`**——该成员跑在与会话不同的模型上（缺省 = 会话模型）。

**为什么**：**同模型自审等于没审**。审查/约束类成员若与提案方共享同一个模型，也就共享同一个盲区——它能发现的正是提案方能发现的。让约束席位换模型才能真正扩大覆盖面。对齐 Tianshu `CouncilSeat.provider/model`（`council-routing.ts:19-24`：「席位专属 provider/model…实现异构议事会（如天权用 DeepSeek Pro、天府用 GLM）」）。

**实现**：`LlmClient.withModel(model)` 派生同连接、不同模型的客户端（复用 baseUrl/apiKey/fetch/超时/重试，仅换 model）。daluo 的 `LlmConfig` 是单一 endpoint，故不引入多 provider 注册表——需要跨端点时由装配方传完整新 client。

**链**：`spawn_teammate(model)` → `TeamService.spawnTeammate` → `spawnPeer(..., model)` → `createRunPeer` → runner 的 `input.llm.withModel(model)`。

> **字段改名：`provider` → `context`（2026-09-11）**。原 `provider` 是「上下文继承方式」（fresh/fork），**不是模型供应商**——名字借用上游 subagent 术语，与「模型 provider」撞义（Tianshu council 的 `provider` 才是模型供应商）。一旦引入议会模式，两个相反含义会同时存在，故改名消除歧义：**模型用 `model`，上下文来源用 `context`**。
>
> `context: 'fork'` 当前**等价 `fresh`**（未实现继承 Root 已完成轮次的历史），审计标其为未实现的参数（`r2-audit.md` A5），保留枚举为演进位。
>
> 改名触及事件契约（重命名既有字段），按 `spec/session-event.md` 的演进法则本属破坏性变更——但**该法则以「已有沉淀日志」为前提，项目未上线故不适用**（法则已补该前提）。

### 10. 消息投递语义

**两个缺口**（真实组队审查审计员实测，`r2-audit.md` A3）：

1. **`send_message` 谎报成功**：成员跑完后不在运行，但工具仍回「已发送」——消息**永不被消费**（死信），调用方毫不知情。直接违背本文档「常驻成员 + 可被 `send_message` 投递后唤醒」的承诺。
2. **`getInbox` 无已读游标**：每次返回**全量历史**——成员每轮 `read_messages` 都重读所有旧消息 → context 膨胀 + 可能**重复执行同一指令**。

**修法**：

- **如实报告投递**：`sendMessage` 返回 `SendResult`（`delivered: true` / `false + reason`）。消息**始终入日志**（不丢），但目标不在运行时明确告知「待其下次运行时读到」——不谎报。
- **已读游标落日志**（原方案）：新事件 `team/inbox-read { teamId, member, cursor }`。游标决定「哪些消息已被消费」——若只在内存，进程重启后成员会重读全部历史；落日志则可恢复。fold 取 `max`（单调推进，防乱序事件让游标回退导致重复消费）。
  > **已被决策 27 取代**：游标是「前缀」模型（只能表达「读到第 N 条」），难表达部分消费/乱序；改用 dsh 的 per-message `delivered` 确认（pending = queued − delivered），语义更精确。本决策的**问题诊断**仍然成立，只是解法换了。
- **运行态是进程内豁免**（原则①）：`TeamService.running` 是 `Set<string>`，进程死即灭。丢了只会让 delivered 判定偏保守（当作不在运行），不影响协作真相（消息仍在日志里）。**不参与 fold/snapshot/compaction**。

> **A1「常驻成员」仍未实现**：成员目前只活在一次 `spawn` 内，此后无路径再运行它。本次只修了「谎报」这个**错误行为**，未做后台执行/唤醒（那是独立能力，见 TODO）。

### 11. 成员状态模型与唤醒

**问题的根**：原来只有一套状态 `phase`（provisioning/active/failed），而它**回答不了「现在能不能用它」**——成员跑完后 `phase` 仍是 `active`，但它早就不在运行。于是 `isMember()` 放行 → 消息发给早已跑完的成员（审计 A3 谎报的根因）。且「常驻成员」无载体：成员跑完后再无路径接新活（审计 A1）。

**对齐 dsh 的两套状态**（`types.ts:47-67`）：

| 层 | 字段 | 落盘 | 语义 |
|---|---|---|---|
| durable | `phase` | ✅ | 生命周期落盘记录（provisioning 成功 → active） |
| **派生** | `status` | ❌ | 当前可用性：`running` / `idle` / `provisioning` / `failed` |

派生规则（对齐 dsh `roster.ts:145-157`）：`failed` → failed；有运行态 → **running**；`provisioning` → provisioning；否则 → **idle**。

**为什么 status 不落盘**：它是运行时的瞬时事实，落盘即「日志外另存真相」（原则①）。`running` 来自进程内 `Set`（原则①豁免，进程死即灭）。

> **实现细节**：运行态判定**优先于** `provisioning`——成员正在跑但尚未落 active 时，「在跑」是更具体的事实（`provisioning` 只说它在启动中，`running` 回答「能否给它派活」）。

**`wake_member`（唤醒）**：用成员**已有会话**（按名寻址，上下文保留）续跑，可带新指令；**自动并入收件箱未读消息**（否则消息永远滞留）。拒绝唤醒 `running`（用 `send_message` 投递）与 `failed`（名字已永久占用）成员。

**`list_agents` 显示派生 status + 未读数 + `kind`**——Lead 据此知谁忙、谁可唤醒、谁有未读，以及**这个成员该不该释放**（`临时成员（用完可 dismiss 释放）` vs `议会席位（常驻，勿释放）`）。`MemberView.kind` 是读时派生的展示字段（durable 事实仍来自 `team/member` 事件的身份字段，不可变）。

### 12. 临界区与执行分离

B1–B5 的串行化修复（决策见上文）一度把**成员执行**也串了——两个成员本该并行，退化成 `a:start→a:end→b:start→b:end`（实测）。

**修法**：串行段只包**短临界区**（校验 + 占名 + 标记运行），**成员执行放段外**（`runMember`）。只有「读-校验-写」必须互斥；跑 LLM 几秒到几分钟不该占着锁。

**装配点**：CLI `run` / `chat` / `tui` / server 均 `enableTeam: true`（主会话是隐式 Lead，与 `enableSubagent`/`enableWorkflow` 同惯例）。peer 由 Root 装配时自动带 `enableTeam: true` + `teamDepth+1` + `teamName` + 同一 `teamService`。

### 13. 投影层校验

**问题**（审计 A4）：`fold.ts` 三个 team case 全是「覆盖/追加」，**零校验**——而 spec 的 Testing 判据明写「fold：`team/*` 投影——revision 单调、blockedBy 环拒」，**只落了一半**。校验只存在于 `TeamService`，但 service 不是唯一写入方（另一进程/另一入口/类型断言/并发写坏都能绕过）→ `log.state.team` 不是「可信投影」，只是「最近写过什么」。

**修法**：fold 层独立校验，违规**拒应用 + 记入 `team.failures`**（不 throw）——

| 校验 | 依据 |
|---|---|
| task `revision` 连续（首现 0，其后 +1） | 审计 P6/T1；对齐 dsh `projection.ts:264-270` |
| task `blockedBy` 不成环（含自环） | spec Testing 判据 |
| member 首现必须 `provisioning`；只允许 `provisioning → active\|failed` | 审计 R2；对齐 dsh `projection.ts:243-257` |
| member 身份字段 `context` 不可变 | 审计 R3 |
| message `id` 唯一 | 审计 B1（撞号让收件箱无法区分） |
| `teamId ≠ sessionId` 的事件**直接跳过** | 审计 S4（别队事件不污染本队） |

**为什么是「拒应用 + 记录」而非 throw**：`EventLog` 的不变式是 `current === foldSession(events)` **恒成立**——若 fold 对已落盘事件抛错，该事件已写盘却进不了内存态 → **磁盘/内存分叉**（比 spec/event-log.md 的 H1 更严重）。故 state 保持「最后一个合法状态」，违规显式可见。（对齐 dsh 投影层的 `failure` 概念；dsh 是整体冻结，daluo 是逐条拒绝。）

**不静默**：`list_agents` 会显示「⚠ 协作态有 N 条事件被投影层拒绝」——Lead 需要知道状态可能不完整，而不是把残缺态当真（对齐 `onTruncated` 的「不静默丢」原则）。

> **实证**：该校验上线后，用 2026-09-11 组队审查的**真实日志**验证——直接抓出 2 条违规（三个成员并发建任务撞同一 `task-1`，即审计 B1 的真实形态）。该 bug 已于当天修（`abee336` 串行化），但其历史痕迹被投影层识别——**证明校验不是空转**。

### 14. 成员后台执行

**问题**（审计 A1）：成员执行是**同步阻塞**的——Lead 的 tool 循环要等成员跑完才继续（真实使用中一个成员跑了 24 分钟，Lead 全程等待）。「常驻成员 + 事件唤醒」缺了「不阻塞」这一环。

**修法**：`spawn_teammate` / `wake_member` 加 `run_in_background`（对齐 subagent 的既有惯例），后台执行经 `member_result` 查产出。

- **临界区仍在串行段内**（校验 / 占名 / 标记运行），**执行放段外**——否则后台分支仍被串行段阻塞（实测：`wakeMember` 初版把整个 body 包在 `serialize` 里，`background` 形同虚设）。
- 后台结果存**进程内 Map**（原则①豁免）：丢了只影响「查结果」，不影响协作真相（成员产出仍在其会话日志里、`getMemberView` 的 status 仍由 `running` 集合派生）。

**与 subagent 的 `run_in_background` 的差别**：不复用 `AsyncAgentRegistry`——它的 key 空间与 `SUBAGENTS_DIR` 绑定（subagent 专属 `agent-N`），而成员有**稳定名字**（按名寻址是其设计）。混用会让两套生命周期纠缠。

### 15. 成员装配继承

**成员是「对等协作者」，不是「能力被阉割的下属」**——能力面应与 Lead 一致，否则会出现「同一产品内成员与 Lead 行为不一致」。审计 A6 指出 `runPeer` 只转发了少数几项。

**继承**（缺一项的具体后果）：

| 项 | 缺失后果 |
|---|---|
| `env`（cwd/gitStatus） | 成员 system prompt 缺「工作目录」块 → 对自身环境认知与 Lead 不同 |
| `signal` | Lead 被中断时在飞的成员无法取消 |
| `askUser` | 成员遇 policy ask → fail-safe 拒绝，**永远无法请求确认** |
| `skills` | 成员没有 skill 工具（能力不一致） |
| `askQuestion` | 成员不能向用户提问 |
| `autoRecall` | 成员看不到项目记忆（不知道项目约定） |
| `onToolCall`/`onToolResult`/`onTruncated` | 成员执行对 UI 完全不可见；成员会话的 torn tail 不告知 |
| `tokenEstimator` | 成员不共享 token 估算（压缩阈值不准） |

**刻意不继承**：`autoExtract`（自动记忆提取）。理由：成员是「被派活的执行体」，**不是会话终结点**——若继承，3 个成员 = 3 次额外 LLM 提取，且写入的是半成品上下文提取的记忆（与 Lead 的重复/冲突）。记忆提取由 Lead 在 run 末尾统一做。

> 有测试锁死这条：用 LLM 调用次数判定（4 = 只有 Lead 提取；若成员也提取则 5）。变异验证：加回继承 → 变 5 → 测试红。

### 16. 任务写作用域（重叠告警）

**问题**（审计 T6）：成员**并行**干活但共享同一份 cwd（不做 worktree 隔离是两家共识）。两个成员同时改同一片文件 → 后写者覆盖先写者，且往往只在事后 code review 才发现。dsh 有任务级写作用域，daluo 完全没有。

**对齐 dsh**（`ref-dsh.md` T6）：

| dsh | daluo |
|---|---|
| `writeScope()` 归一化 + 拒绝逃逸（`validation.ts:26-33`） | `session/team-write-scope.ts` 同规则 |
| `scopesOverlap` 按**路径段前缀**判重叠（`task-board.ts:21-23`） | 同 |
| 重叠只产出 `writeScopeWarnings`、**不阻塞**（`task-board.ts:271-296`） | 同（advisory） |

**归一化规则**（对齐 dsh `validation.ts:26-33`）：反斜杠→正斜杠；去**一个**前导 `./`（`././a` 剥后剩 `.` 段 → 拒，不层层宽容）；去尾 `/`；**拒绝**绝对路径 / 盘符 / `.` / `..` / 空段。作用域必须**相对项目根**——否则「重叠」失去意义（绝对路径各写各的，且可能指向项目外）。

**为什么是纯模块且放 `session/` 层**：`TeamService`（写侧）与 `fold`（投影层独立校验）必须用同一套规则，放两份必然分叉；`fold` 在低层，规则若放 `agent/team/` 就成了低层反向依赖高层，故放 `session/team-write-scope.ts`（零 import）。

**契约**：`TeamTaskSchema.writeScopes: string[]`（缺省 `[]`，演进加入——旧事件不带该字段，parse 后视为未声明）。

**工具面**：`team_task_create(writeScopes)` + `team_task_update(action: edit)`（决策 21 起 `edit` 取代最初的 `set_write_scopes`——对齐 dsh）；告警在 create/update 回包与 `team_task_list` 尾部渲染（**模型面可见**，否则 Lead 看不到风险）。

**比对范围**（对齐 dsh `task-board.ts:279`）：只在**至少一方在办**（`in_progress`）的活跃任务之间告警——「两条都还没开工」只是排期重叠，还没到会互相覆盖的时候，喊早了会让告警贬值。completed / deleted 不参与。（`edit` 对已完成任务不额外设限（对齐 dsh）：改 title/作用域无副作用，且每次变更都是可审计的新 revision。）

**非法即拒**：写错的作用域报 `TEAM_INVALID_WRITE_SCOPE`，**不静默丢弃**——静默丢等于告警体系静默失效，Lead 以为声明过就安全。`fold` 层独立再校验一次（service 不是唯一写入方：他方进程/手写日志/类型断言都能绕）。

### 17. 成员等待（`wait_agent`）

**问题**（审计 M11）：决策 14 让成员可后台跑（不阻塞 Lead），但 Lead 拿到产出只能**轮询** `member_result`——「派完活只能空等，或反复查」。dsh 用 `TeamActivity` **one-shot waiter** 解决。

**修法**：`TeamService.waitForMember(name, timeoutMs)` / `waitForAnyMember(timeoutMs)` + 工具 `wait_agent(name?, timeoutMs?)`。

| 情形 | 行为 |
|---|---|
| 已有终态结果（completed/failed） | **立即返回**（`waited:false`），不无谓阻塞 |
| 在飞 | 与超时赛跑；超时返回 `running` + `timedOut`（**不是错误**——活还在干，可再等或先干别的） |
| 未跑过后台活 | `idle`（无待收产出，不阻塞） |
| 不传 `name` | 等**任一**后台成员跑完（one-shot waiter），返回最先完成者；其余结果留给后续调用 |

**实现**：`backgroundRuns: Map<name, Promise<void>>`（进程内运行态——原则①豁免，进程死即灭；成员产出本身在其会话日志里，不受影响）。跑完不删——promise 已 resolve，重复 await 立即返回。超时定时器总是 `clearTimeout`（不吊住事件循环）。

**为什么不无限等**：LLM 不该无限阻塞 tool 循环——缺省 120s、上限 600s（对齐 bash 的既有缺省/上限惯例）。超时被建模为**可继续的状态**而非失败，Lead 据此决定再等还是先干别的。

### 18. 看板过滤 + 分页

**问题**（审计 T14）：`team_task_list` **无参数**、整表返回——`maxTasks` 缺省 256，任务一多就灌爆模型 context；而 Lead 多数时候只关心「谁还没干完」「哪些已就绪可认领」。

**对齐 dsh**：`team_task_list` 支持 `status` / `owner` / `ready` 过滤 + cursor/limit。

**修法**：`TeamService.queryTaskBoard({ status?, ownerName?, ready?, limit?, offset? })` → `{ tasks: TaskView[], total, hasMore }`；工具 `team_task_list` 透传同名参数。

- `ready` 是**读时派生**（`blockedBy` 全 completed），不是落盘字段——与 `MemberView.status` 同理（落盘即「日志外另存真相」）。`TaskView.ready` 只在 `pending` 任务上有意义（已认领/已完成不再「可认领」）。
- **缺省 limit 50**：防整表灌爆；`hasMore` 时提示 `offset` 翻页（cursor = offset）。
- 「过滤后无命中」与「任务板为空」**分开告知**（不把「筛掉了」说成「没有任务」）。
- 过滤在 service（单一真相），工具只传参——不在工具层重写过滤规则。

### 19. 成员中断（`interrupt_agent`）

**问题**（审计 M12）：成员可能跑飞——真实事故：一个成员连续工作 **24 分钟、213 次工具调用**。`wait_agent` 只能「超时返回」不让 Lead 空等，但**拦不住**它。

**对齐 dsh**：`interrupt_agent` 打断正在跑的成员，且**保留 inbox**（已收消息不丢）。

**语义**：

| 项 | 规则 |
|---|---|
| 授权 | **仅 Lead**（控制面 spawn / interrupt / reassign 均 Lead 专属，对齐决策 3） |
| 条件 | 只对**正在运行**的成员有效；未在跑 → `TEAM_MEMBER_NOT_RUNNING`（不静默） |
| **不落 `failed`** | `failed` 永久占名、不可唤醒（对齐 dsh）；中断的是「**当前这次执行**」，成员仍可 `wake_member` 复用 |
| **保留 inbox** | 消息与已读游标一律不动——中断不改变协作状态 |
| 结果状态 | 后台结果为 `interrupted`（与 `failed` 区分）；首轮未跑完则 `phase` 停在 `provisioning`（它确实从未激活——不是谎言记录），仍可唤醒 |

**实现**：`TeamService` 为每次成员执行登记 `AbortController`（进程内运行态——原则①豁免，进程死即灭），经 `spawnPeer(..., signal)` 注入，`peer.ts` → runner 贯穿到成员会话的 `run`。这也是 spec 决策 15 声称的 **`signal` 继承**的落地：此前成员只继承 Lead 的 signal（Lead 被取消才连带），现在有**成员专属**信号可单独叫停。

### 20. 成员身份（id）与「名字只是标签」

**问题**（审计 R1/M4/M5）：daluo 全程用 `senderName`/`targetName` 字符串判定身份，而 `released` 会**释放名字**（同名可重用）。于是同一名字在不同时期指向**不同的人**——历史消息、收件箱、已读游标全靠名字就会**失指/串味**（新成员读到前任的消息、继承前任的已读位置）。dsh 用**精确 live `Agent` 对象**判身份（冒牌对象返回 undefined，有专门测试），并同时存 `senderId`/`targetId`。

**实证的连带 bug（本次修掉）**：`fold` 原先按**名字**建成员索引。`nameTaken` 放行「同名重建」（因为 released 不占名），但投影层看到同名的 `released → provisioning` 就判「墓碑复活」而**整条拒收**——于是 `spawn_teammate` 回报成功、**花名册里却没有这个人**（实测：`roster=[]`、`phase=released`、2 条投影违规）。「释放后同名可重建」在投影层其实是坏的。

**修法**：身份用**单调不回收**的 `mem-<n>`；名字退化为**可复用的显示标签**。

| 层 | 规则 |
|---|---|
| 身份 | `member.id = mem-<n>`（从不重用）；**Lead 的保留 id = `lead`**（`mem-` 前缀保证不撞；Lead 不在花名册里但可收发消息） |
| 名字 | **活跃期唯一**（另有非 released 的 id 占着同名 → 拒）；`released` 后释放，同名可重建为**新 id** |
| 消息 | `senderId`/`targetId` 承担寻址与审计；`*Name` 只是投递当时的标签（便于人读） |
| 收件箱 | `getInbox(name)` 先解析成当前身份 id，再按 `targetId` 过滤——新成员**不继承**前任的消息 |
| 待收与投递 | 收件箱按**身份 id** 过滤（新成员不继承前任的消息）；投递确认（决策 27）也按 `targetId` 记 |
| fold | 成员**按 id 建索引**；`released` 是**该身份**的终态（同名新身份是合法新成员，不是复活） |
| 唤醒 | 复用**同一身份**（同一 peer 会话），不新建 id |

**契约演进**：`member.id`、`message.senderId/targetId` 均为**必填**（破坏性加字段/改名）；`team/message` → `team/message/queued` 改名、`team/inbox-read` 移除（决策 27）。按 `spec/session-event.md` 的演进法则，其适用前提是「该事件已有沉淀日志」——项目未上线，且 peer 会话本就是 tmpdir 临时文件（不宣称跨进程持久），故不适用。**代价**：改动前的旧会话日志无法 restore（fail loud，不静默降级）。

### 21. 任务动作面（对齐 dsh 8 个）

**问题**（审计 T5）：dsh 有 8 个动作，daluo 只有 5 个——缺 `release` / `reopen` / `edit`。

**实读 dsh**（`task-board.ts:126-192`、`types.ts:180-189`）后的对齐：

| 动作 | 语义（dsh） | daluo 实现 |
|---|---|---|
| `claim` | 任意 active 成员，须 `pending` 且 `ready` | 同（`TEAM_TASK_NOT_CLAIMABLE` / `TEAM_TASK_BLOCKED`） |
| `release` | **owner 或 Lead**；须 `in_progress` → `pending` 且**清 owner** | 同（**新增**：此前只有 Lead 专属的 `reassign` 能解除指派，owner 自己退不了活） |
| `reopen` | owner 或 Lead；须 `completed` → `pending` 且清 owner | 同（返工闭环） |
| `edit` | owner 或 Lead；`subject`/`description`/`writeScopes` 至少给一项 | 编辑面 = `subject` + `writeScopes`（daluo 暂无 `description` 字段，见下） |
| `set_dependencies` | owner 或 Lead | 同（环拒） |
| `complete` | owner 或 Lead；须 `in_progress` | 同（daluo 的 T12 前置：pending 无主不可直接完成） |
| `reassign` | **仅 Lead**；空 owner → 解除指派；**指派前须 `ready`** | 仅 Lead + 空 owner 解除（已有）；**新增 `ready` 前置**（指派即开工，不可假开工） |
| `delete` | owner 或 Lead；须无活跃依赖者 | 同（`TEAM_TASK_HAS_DEPENDENTS`） |

**授权三元组**（对齐 dsh）：`claim` 任意成员（且 ready）；其余「owner 或 Lead」；`reassign` 仅 Lead。

**取舍说明**：最初随 writeScopes 一起加的 `set_write_scopes` **删除**——dsh 用 `edit` 覆盖同一件事，两套并存会分叉。`edit` 的 `description` 编辑面**留白**：daluo 的 `TeamTaskSnapshot` 无 `description` 字段（dsh 分 `subject`/`description` 长短两段），补该字段时并入 `edit`，不再新开动作。

### 22. 任务依赖图校验（缺 / 重 / 环）

对齐 dsh `task-graph.ts`：依赖关系分三类违规——**missing**（引用不存在或已删除的任务）、**duplicate**（同一前置写两遍）、**cycle**（自环/多任务成环）。dsh 在命令层与投影层共用同一校验器（`assertTaskGraphCandidate`）。

| 违规 | dsh | daluo |
|---|---|---|
| missing | `TEAM_TASK_NOT_FOUND` | `TEAM_TASK_UNKNOWN_BLOCKER`（自有码名，语义等价） |
| duplicate | `TEAM_INVALID_ARGUMENT` | **本次新增**：`TEAM_INVALID_ARGUMENT`（此前静默接受——不影响环检测，却让 `blockedBy` 失去集合语义） |
| cycle | `TEAM_TASK_DEPENDENCY_CYCLE` | `TEAM_TASK_CYCLE`（语义等价） |

投影层（fold）在 daluo 只校验**环**（另有 revision 连续性校验）；missing/duplicate 在 service 层把关——写入侧拒绝比「落盘后投影层记 failures」更早、更省。

### 23. 任务文本双段（subject + description）与 `team_task_get`

**问题**（审计 T7 的另一半）：dsh 的任务文本分**两段**——`subject`（简短标题，≤200）+ `description`（完整细节与验收标准，≤16384），而 daluo 只有 `subject`；于是「这活到底要什么」没有落脚处。

**对齐**：

| 项 | dsh | daluo |
|---|---|---|
| 契约 | `TeamTaskSnapshot.description: string` | `TeamTaskSchema.description`（缺省 `''` 兼容旧事件） |
| create | `requiredText(subject,200)` + `requiredText(description,16384)`（**都必填**） | `team_task_create` 两者**都必填**（`required: ['subject','description']` + ≤200/≤16384） |
| edit | 可改 subject / description / writeScopes（至少一项） | 同（`edit` 三项至少一项） |
| 读取 | 独立工具 `team_task_get`（读单任务完整值） | **本次新增** `team_task_get`——列表里 description **截断 120 字符**（契约上限 16k，全量渲染会灌爆 context），要全文走 get |

**分层说明**：dsh 在**命令层**用 `requiredText` 强制；daluo 的输入校验统一在**工具层**（与 subject/name/prompt 一致），service 只做业务规则（归一化/环/重复/状态机）。故 service 的 `createTask({description?})` 允许省略，模型面由工具强制。

### 24. 成员失败原因（`error`）

**问题**（审计 R2 的 error 部分）：dsh 的成员快照带 `error?`（`types.ts:47-56`），失败可归因；daluo 只落 `phase: 'failed'`——花名册说「失败了」，却说不出**为什么**（启动抛错？prompt 没落盘？）。

**修法**（对齐 dsh `roster.ts:297,425`）：`TeamMemberSchema.error?: string`——`phase: 'failed'` 时由 service 落失败原因；`MemberView.error` 透出，`list_agents` 渲染 `失败原因：…`（对齐 dsh `roster.ts:156` 的 `diagnostics`）。可选字段，旧事件 parse 不受影响。

### 25. 任务 `revision` 从 1 起

**问题**（审计 T1/P6 的边角）：dsh 的任务 `revision` **从 1 开始**（`task-board.ts:62` 的 `revision: 1`），投影层明确要求「首现必须是 1、其后连续 +1」（`projection.ts:265-270`）；daluo 从 0 起。

**修法**：`TeamTaskSchema.revision` 改 `.int().positive()`；`createTask` 落 `revision: 1`；fold 首现校验期望值由 0 改 1。语义上更准：**0 是「还不存在」的味道**，与「已建」区分。

**契约演进**：`revision: 0` 的旧事件（加此改前的日志）会被 parse 拒（`.positive()`）——与决策 20 同理（项目未上线、无沉淀日志前提）。

### 26. 成员职责简述（`description`）

**问题**（审计 R2 的另一半）：dsh 的成员有 `description`（`roster.ts:258` 的 `requiredText(description, 200)`）——「名字是短标识、description 说明派什么责」；daluo 只有 `name` + `prompt`（后者是初始任务，不是职责）。

**修法**（对齐 dsh）：`TeamMemberSchema.description`（缺省 `''` 兼容旧事件）；`spawn_teammate` **必填**（≤200，工具层强制）；`MemberView.description` 透出，`list_agents` 渲染 `职责：…`；议会席位由 council 以 `${pillar}柱：${charter}` 填充。

**`description` 进身份不可变集**（fold 校验，与 `context`/`kind` 同规则）：daluo 的成员事件是**全量快照**（每次 phase 变更都带全字段），若某次漏带/改带 description，投影会静默丢掉职责说明 —— dsh 不校验是因为它在命令层构造快照、无此风险；daluo 的投影层独立校验必须补上。

### 27. 消息双事件（`queued` + `delivered`）取代已读游标

**问题**（审计 M1/M2/M13）：dsh 的消息是**两事件**——`team/message/queued`（durable 入队，**先于**投递尝试）+ `team/message/delivered`（目标会话**真记录**后才写）；daluo 是单事件 `team/message` + 进程内「已读游标」。差异的实质：**「发出去」与「收到了」必须可区分**。游标还有个表达力缺陷——它是「前缀 N」，表达不了部分消费/乱序。

**对齐**（dsh `mailbox.ts:117-150`、`projection.ts:284-296`）：

| 项 | dsh | daluo |
|---|---|---|
| 入队 | `team/message/queued`（durable，先落盘再投递） | 同（原 `team/message` 改名——语义本就一致） |
| 投递确认 | `team/message/delivered { messageId, targetId }`，触发点 = live steer 成功 / 冷恢复读回确认 | 同事件；触发点 = **目标真消费时**（`read_messages` 或唤醒并入 prompt）——daluo **没有 mid-turn steer**（成员回合不可注入），故没有「当场投递」这条路 |
| pending | `queued − delivered` | 同（取代游标） |
| 待收上限 | `maxPendingMessagesPerMember`（缺省 64）→ `TEAM_MAILBOX_FULL` | 同（缺省 64） |
| 发送返回 | `{ messageId, status: 'accepted' \| 'queued' }` | `{ id, status: 'queued', targetRunning }`——daluo 无常场投递，故**恒 queued**（不谎报 accepted）；`targetRunning` 是进程内观察，非投递凭证 |

**投影层校验**（对齐 dsh）：`delivered` 必须先有对应 `queued` 且 `targetId` 相符，否则拒应用 + 记 failures（dsh 对「delivered before queueing」直接抛错）；重复确认**幂等**。

**诚实性**（审计 A3 的延续）：`delivered` 只写「目标已收到」这一已发生事实；发送方永远得不到 `accepted`——因为 daluo 做不到当场投递。宁可少报，不可谎报。

### 28. 席位会话跨进程持久（seat 落项目 `.daluo/`，temp 留 tmpdir）

**问题**（TODO P3）：席位会话落在 `PEERS_DIR`（`tmpdir()`）——「常驻编制」实际只到**进程级**；OS 重启/清理即忘光，与「席位能积累历次审议上下文」的设计相矛盾。

**上游实读**：

| 来源 | 事实 |
|---|---|
| claudecode `utils/sessionStorage.ts:198-257` | 会话与子代理 transcript 都在**配置目录的项目路径**下（`~/.claude/projects/<proj>/`）；子代理嵌套在 `<sessionId>/subagents/agent-<id>.jsonl`——**不是 tmpdir**；且路径经 realpath+NFC 归一（symlink 不分裂成两个项目目录） |
| dsh `packages/session/session-persistence` | 有独立的持久化模块且 **root 可配**（其测试即 `config: { root: join(root,'sessions') }`）——持久性是显式概念，不是临时目录 |

**修法**：按 daluo 自己的**生命周期**分流（claudecode 无「临时/常驻」之分）：

| 谁 | 落点 | 理由 |
|---|---|---|
| **席位**（`kind='seat'`） | **`<项目>/.daluo/seats/<authority>.jsonl`**（注入式路径，与主会话同处项目 `.daluo/`） | 常设编制：跨场/跨进程唤醒复用，上下文需要积累 |
| **临时成员**（`kind='temp'`） | `PEERS_DIR/<项目键>/<name>.jsonl`（`tmpdir()`，**按项目分桶**——决策 29） | 「用完散伙」（`released`）——持久化只会攒垃圾；但仍须项目隔离 |

**接缝**：`kind` 由 `TeamService` 沿 `spawnPeer` 下传（第 6 参）；会话路径由装配方注入（`RunPeerDeps.seatLogFile`，runner 用 `seatLogFileIn(cwd, authority)`）——**core 不认识项目目录**（与 `daluoDirOf` 在 CLI 层同理）。`verifyPromptPersisted` 探针也带 `kind`（否则会去错的路径读回）。

**跨进程可恢复**：席位会话是普通 JSONL（`EventLog.restore` 读回）——新进程按名拿到同一文件、同一席位上下文。测试用**全新实例读磁盘**验证（非复用内存态）。

**不做**：跨进程 **mailbox** 仍 Out of Scope（dsh 亦 process-local）。

### 29. 临时成员会话按项目分桶（跨项目同名不互撞）

**问题**（TODO P3 顺带发现）：席位已项目化，但**临时成员**会话仍落全局 `PEERS_DIR/<name>.jsonl`。peer 按**名字**寻址（`reviewer` 恒得同一会话，这是「唤醒续跑」的前提），于是两个不同项目里各自的 `reviewer` 会读写**同一份会话文件**——B 项目能看到 A 项目的任务文本，**跨项目上下文泄漏**。subagent 无此问题（会话 id 是一次性 UUID，天然唯一）；peer 按名寻址就必须显式补上「哪个项目」这一维。

**修法**：临时成员会话落点改为 `PEERS_DIR/<项目键>/<name>.jsonl`——仍在 `tmpdir`（用完散伙，不往项目目录攒垃圾），只在 tmpdir 下按项目分桶。

| 项 | 取值 | 理由 |
|---|---|---|
| 项目键 | `sha1(resolve(项目目录))` 前 12 hex（`projectKeyOf`） | 跨进程稳定；用**绝对路径**而非 basename——`/work/api` 与 `/home/me/api` 同名不同项目，不得互撞 |
| 解析入口 | `peerLogFileIn(项目目录, 名)`；装配置为 `RunPeerDeps.tempLogFile`（runner 注入 `peerLogFileIn(cwd, name)`） | 与决策 28 的 `seatLogFile` 同构——**core 不认识项目目录**，由装配方注入 |
| `peerLogFile(name)` | 保留为**无项目上下文回落**（未注入解析器 / 测试） | 显式标注「全局共享，不得用于生产装配」，避免悄悄退回旧行为 |

**边界（刻意不做）**：同一项目内**不同 Lead 会话**仍共用同名临时成员会话（点名寻址跨会话可寻址是设计意图；跨项目才是泄漏）。跨进程 **mailbox** 仍 Out of Scope。

**测试判据**：同项目同名 → 同路径 · 同名不同目录项目 → 不同路径 · `setPeersDir` 覆盖的是**基目录**（分桶仍在其下，测试隔离不失真）· `tempLogFile` 注入生效 · **E2E**：两个项目各跑一次同名成员 → 两份会话互不含对方 prompt（去掉分桶即红——已实测）。

## 工具（核心闭环 13 个）

| 工具 | 语义 | 授权 |
|---|---|---|
| `spawn_teammate` | 创建命名成员（name + **description 职责** + 初始 prompt；名字**活跃期唯一**、released 后可重用；失败永久占名） | **仅 Lead**；深度超限时**不注册** |
| `send_message` | 给任意成员发 durable 消息 | 任意成员 |
| `list_agents` | 列花名册 + 当前状态 | 任意成员 |
| `read_messages` | 读自己的收件箱（发给你的消息，FIFO） | 任意成员 |
| `team_task_create` | 加任务（**subject + description 都必填**；可带 blockedBy + `writeScopes` 写作用域） | 任意成员 |
| `team_task_list` | 列任务（readiness/owner/写作用域/revision；description 截断 120）+ **过滤**（status/owner/ready）+ **分页**（limit/offset）+ 末尾重叠告警 | 任意成员 |
| `team_task_get` | 读**单个任务完整值**（description 全文）——动手前确认细节/revision | 任意成员 |
| `dismiss_member` | **释放**成员（名字与配额回收；记录留日志可审计） | **仅 Lead** |
| `wait_agent` | 等后台成员跑完（传 name 等指定 / 不传等任一）；超时返回「仍在运行」 | 任意成员 |
| `interrupt_agent` | **中断**正在跑的成员（不落 failed、保留 inbox、可再唤醒） | **仅 Lead** |
| `team_task_update` | CAS 变更（**dsh 8 动作**：claim/release/edit/set_dependencies/complete/reopen/reassign/delete） | claim 任意成员（须 ready）；其余 owner 或 Lead；reassign 仅 Lead |

**工具只做三件事**：参数校验 → 调 TeamService → 渲染文本结果。授权 / DAG 环检测 / CAS 全在 service（单一真相）——不在工具层重实现，否则两处规则会分叉。

**错误是结果不是崩溃**：dispatch 不兜底 catch，故工具自捕 `TeamError` 转 `{kind:'error'}`，让模型看到原因后自行修正（如 CAS 冲突后重读 `team_task_list` 拿新 revision 重试）。非 `TeamError` 的真 bug 照抛，不掩盖。

## 约束（对齐 dsh Config）

| 项 | 缺省 | 用途 |
|---|---|---|
| `maxMembers` | 8 | 成员上限（含失败者占位——对齐 dsh「failed member permanently consumes its slot」） |
| `maxTasks` | 256 | 活跃任务上限 |
| `councilSeats` | 8 | **议会席位上限（独立配额）** —— 席位常驻、可积累上下文，是**长期资源承诺**；临时成员按需消耗。两者**互不挤占**（用户定 A 方案） |
| `teamDepth` | 1 | 组队深度（peer 不能再组队） |

## Out of Scope

- **worktree 隔离**（两家共识不做）
- **嵌套 Team**（扁平花名册）
- **跨进程 mailbox**（dsh 明确不做：process-local only + target-side 去重，非跨进程 exactly-once）
- **成员侧协商（不做，2026-09-13 决策）**——参照 claudecode 有 `shutdown_request → approved/rejected`
  （**成员可拒绝解散并给理由**）与 `plan_mode_required`（成员计划需 Lead 批准）。daluo **不做**，理由不是难而是**前提不同**：
  本仓临时成员是「用完散伙」、`dismiss_member` 是**资源回收**而非「请求许可」；而参照里「拒绝解散」的意义是
  「别丢掉成员手上的关键工作」——daluo 已用**运行中不许解散**（`TEAM_MEMBER_RUNNING`，须先 `interrupt_agent`）堵住主风险。
  更根本的是：daluo 的 `TeamMessageSchema` **没有类型子枚举**（只有 `content`），要承载「异议 / 我还差一步」这类
  控制语义必须先改 `SessionEvent` 契约（红线：先改 spec + 测试），量级与收益不匹配。
  **便宜替代（若确有需求，先做这个）**：`dismiss_member` 被 `TEAM_MEMBER_RUNNING` 拒时**顺带返回决策信息**
  （该成员现在在做什么、距上次产出多久、写域是什么），让 Lead 自己决定 interrupt 还是等——**不动事件契约**。
  **触发条件**：出现真实会话记录表明「Lead 在成员产出的关键段把它 interrupt 了，导致工作白做」（可用 `tool:usage`
  那类日志复盘核查，不靠猜）。
- **provisioning 崩溃对账（下一期）**—— `wait_agent`（决策 17）与 `interrupt_agent`（决策 19）均已实现
- ~~**议会审议**（Tianshu 形态；用户决策本期不做）~~ —— **决策变更（2026-09-11）**：原「本期不做」的前提是「team 未实现」；team 已落地并对齐 dsh，故议会审议**独立成篇** → `spec/council.md`（定位：team 之上的**编排策略**，不引入新原语）。

## Testing 判据

- **fold**：`team/*` 投影（成员/消息/任务）——**投影层独立校验**（不只靠 service）：revision 连续、blockedBy 环拒、phase 合法跃迁、身份字段不可变、消息 id 唯一、teamId 路由；违规**拒应用 + 记入 `team.failures`**（不静默污染）
- **对等消息**：A→B、B→A 双向可达；自己发自己拒；目标不存在拒
- **任务 CAS**：stale revision 拒；非 owner 改拒（Lead 例外）；blockedBy 未完成不可 claim
- **写作用域**：归一化（反斜杠/前导 `./`/尾 `/`）· 逃逸拒（绝对路径/盘符/`.`/`..`/空段）· 重叠按路径段前缀（`src` vs `src/a.ts` 重叠、`src` vs `srcx` 不重叠）· 告警**不阻塞**· 只比对活跃任务 · 非法作用域 fail loud（不静默丢弃）· fold 层独立校验
- **成员等待**：后台成员跑完 `wait_agent` 拿到产出（真等待）· 已有终态立即返回（不无谓阻塞）· 超时返回 running（非错误）· 未在跑 → idle · 未知成员拒 · 不传 name 等任一（one-shot waiter）
- **消息双事件**：发送落 `queued`（durable 入队）· 消费才落 `delivered`（逐条）· pending = queued − delivered · 未入队就确认/目标不符 → fold 拒 · 重复确认幂等 · 待收上限 `TEAM_MAILBOX_FULL`
- **成员职责**：`spawn_teammate.description` 必填（≤200）· `list_agents` 显示职责 · description 进身份不可变集（阶段事件改它 → fold 拒）
- **任务 revision**：create = 1 · 首现非 1 拒 · CAS 以 1 为首个合法 expectedRevision（0 过期）
- **成员失败可归因**：`phase: 'failed'` 时快照带 `error` · `list_agents` 显示失败原因
- **任务文本**：create **subject 与 description 都必填**（≤200 / ≤16384）· edit 三项至少一项 · 列表 description 截断 120 · `team_task_get` 返全文
- **依赖图校验**：missing（引用不存在/已删）· **duplicate 拒**（`TEAM_INVALID_ARGUMENT`）· cycle（自环/多环）
- **写作用域**：前导 `./` 只剥一次 · 重叠告警需**至少一方在办**
- **看板查询**：status/ownerName/ready 过滤 · `ready` 读时派生（不改落盘快照）· limit/offset 分页 + total/hasMore · 缺省 limit 50 防灌爆 · 「无命中」与「板为空」区分告知
- **成员中断**：仅 Lead · 未在跑拒 · 中断后结果 `interrupted`（与 failed 区分）· **不落 failed**（名字不被永久占用）· **inbox 与已读游标原样**（消息不丢）· 中断后可 `wake_member` 复用
- **成员身份**：`id` 必填且**单调不回收** · 同名重建（released 后新 id）**进投影不报违规** · 名字活跃期唯一（另一 id 占同名拒）· 同一身份 released 是终态不可复活 · 消息 `senderId/targetId` 在名字重用后仍不失指 · 收件箱与游标按身份隔离（新成员不继承前任）· 唤醒复用同一身份 id · Lead 用保留 id `lead`
- **任务动作面（8 个）**：release 仅 `in_progress` 可退 + 清 owner（owner 自己可退）· reopen 仅 `completed` 可重开 + 清 owner + 可再 claim · edit 至少给一项（`TEAM_INVALID_ARGUMENT`）+ 改作用域走同一归一化 · reassign 指派被阻塞任务拒（`TEAM_TASK_BLOCKED`）· 动作集恰为 dsh 的 8 个
- **防递归**：`canSpawnTeam` 边界（0 可 / 1 不可）；超深时 `spawn_teammate` **不注册**（模型看不到，非运行期拒绝）；peer 在深度上限内仍持有数据面工具（mailbox / task board）
- **peer 可寻址**：peer logFile 由成员名派生（同名 = 同会话，可续写），非随机——跨 run 续跑回到同态
- **深度不漂**：peer 下传 `teamDepth + 1`；缺省 0 时现有调用方行为不变
- **席位持久**：`seatLogFileIn` 路径形如 `<项目>/.daluo/seats/<authority>.jsonl` · 含分隔符/`..` 的名字归一化不逃逸 · `kind='seat'` 走注入路径、`temp`/未传走注入的 `tempLogFile` · 未注入解析器时回落 `peerLogFile`（既有行为不变）· **E2E**：议会跑完 → 席位会话真在**项目目录**下且**全新实例可 restore**（含 prompt）
- **临时成员项目分桶**：同项目同名 → 同路径（唤醒可寻址）· 不同项目同名 → 不同路径 · 同名不同目录的项目不互撞（按绝对路径哈希）· 项目键 12 位 hex 可作目录名 · 名字含分隔符/`..` 不逃逸出桶 · `setPeersDir` 覆盖基目录后分桶仍在其下 · `createRunPeer` 注入 `tempLogFile` 生效 · **E2E**：两项目各跑同名成员 → 两份会话互不含对方 prompt
- **E2E（mock LLM）**：Lead spawn 两 peer → 互相发消息 → 共同认领任务 → Lead 收结果

---

## 演进：团队/委派三条（`G5-33`/`G5-50`/`G5-54`，2026-10-14 第 115 批）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G5-33` Agent Team 的 durable roster + task board + mailbox 事件面 | **已在（形态不同）**：①**roster**：成员登记是**事件**（`team/member` 落到 **Root 日志**，判据里数得出来），且**常设编制（议会席位）的会话落在项目级路径**（`seatLogFileIn(projectDir, …)`，**跨进程持久**——重启不会把编制忘掉），临时成员落 tmpdir 但**按项目分桶**（防同名成员跨项目串上下文）；②**task board**：`team_task_create/list/update` + **CAS（expectedRevision）**——被拒说明有人先改了，重读再试；③**mailbox**：`send_message` / `read_messages` / `wake_member`（唤醒空闲成员并**自动并入未读**；running/failed 不可唤醒，后者名字永久占用）。**触发条件**：真出现「需要跨机器/跨进程共享的花名册」⇒ 那时把事件面当真相、另做同步，而不是把内存表当真相 |
| `G5-50` 审查模型与施工模型分离（避免同一个模型既写又审自己） | **半在**：**机制已在** —— 子代理角色可声明 `model`（`subagentRoles[].model`）、议会**每席位可声明 model**（`seats[].model`），所以「让审查方跑在另一个模型上」是现成能力（判据 `subagent-roles-wiring.test.ts`：角色声明的 model 真的换了）。**未做**：`verify_work` 那条**独立验证**不换模型（它继承会话模型，有 `verifyBudget` 但无 model 旋钮）。**触发条件**：真出现「同一模型自验放过了一个它自己也看不出的错」的实例 ⇒ 给验证者加 model 旋钮（装配面已有「角色 model」的先例，加的是一个参数，不是一套机制） |
| `G5-54` 委派时用 git worktree 做文件系统隔离 | **一半已在（同 `G5-07`，重复记录）**：**子代理委派**那半已落 —— `subagent({ isolation: 'worktree' })`（工具层覆盖 cwd + `env.cwd` 同时成立；干净自动删 / 有改动保留并回传路径；隔离不了 **fail loud**；判据 7、变异 5）。**团队成员**那半没有（`spawn_teammate` 无隔离参数——成员是**长期并行**的执行体，worktree 生命周期要连「谁在什么时候回收」一起设计）。**触发条件**：真出现「两个成员改同一片文件」的实测（今天有 `writeScopes` 重叠告警挡在前面）⇒ 那时把隔离做成成员的一等参数 |


## 演进（2026-11-05）：Web 成员对话（模块 19）

Web 不再只能“看”团队：团队浮层成员行可打开**子会话抽屉**（只读 thread + 发消息）。

- **读**：`GET /team/member` 复用 fold 投影；子会话路径走 core 的 `peerLogFileIn` / `seatLogFileIn`（拆文件不等于拆真相：temp 仍 tmpdir、seat 仍项目 `.daluo/seats/`）。读不到就 `readable:false`，不画假 thread。
- **写**：`POST /team/message` 是 `TeamService.sendMessage` 的薄壳（`team/message/queued`），回执 `queued` + `targetRunning`，**不是送达**；`POST /team/wake` 只有父会话进程内还握着 TeamService 时可用（否则 409 原话），避免在载体里重造一套 peer run 装配。
- **为什么空闲父会话不能唤醒**：`wake_member` 需要的 `TeamService` 由 runner 的 `onTeamService` 在本 run 内注入；父会话空闲 = 没有实例。要在空闲时唤醒，必须由服务端新起一次完整 peer 装配（`tools`/env/skills/权限通道逐项继承，见 `runner.ts:807` 附近，`spec` 决策 15「成员能力面与 Lead 一致」）——那是另一档，本演进不做，UI/服务端都如实降级为投递。
- **工具面**：成员 peer 的工具面与 Lead 一致（同一 `input.tools` + env/skills/ask 通道继承）；刻意差异只有 `spawn_teammate` 深度上限、`requireGoalCompletion:false`、`autoExtract` 不继承。子会话 thread 因此用与主会话同一套工具卡渲染。

## 演进（2026-11-05）：第 7 刀——引擎拆出 core 成 @daluo/team 能力包

**拆分线（用户拍板「schema+fold 留 core」）**——四样留内核：

- `team/*` 事件 schema：词汇表已冻结（第 4 刀），是 fold 投影的输入契约；
- fold 的 `state.team` 投影：会话检索的一部分（`/team` 面板读数来源）；
- `team-write-scope`：fold 的低层依赖（放 `agent/team` 就层序倒挂）；
- 路径约定（`core/src/session/team-paths.ts`）：磁盘布局契约——内核（verifyPromptPersisted）、
  服务端（/team 面板）、引擎包（peer 执行器）三方消费，不跟引擎走（同第 5 刀 memory 先例）。

**接缝反转（同⑤⑥的形状）**：`RunInput.enableTeam` / `teamConfig` / `teamService` /
`onTeamService` → `teamAssembly?: TeamAssembly` 注入面。内核管「工具面何时挂、
taskSources.members 怎么回填、peer 的嵌套 run」——runPeer 闭包（this.run + 装配继承）
留在内核（引擎无法复制 this.run）；包管「TeamService 构造 + 六工具 + 三议会工具」。
`createTeamAssembly({ config?, service?, onService? })` 是装配工厂（对齐旧三入参）；
`onService` 在 createFor 构造处回调（Root 建服务才回调一次，peer 复用注入实例不回调）。

**council 一包**（用户拍板「team+council 一包」）：council 长在 team 之上——席位就是
成员，`council-tools` 直接 import TeamService。

**契约跟搬**：`core/internal` 的团队协作态导出整体迁包（TeamService/LEAD_ID/LEAD_NAME/
TEAM_DEFAULTS/TeamError 与 MemberView/TaskView 等类型面）+ 13 个工具名常量（core 侧
零消费，policy/文件门只认内核工具名）。服务端 `team-panel.ts` 改 `@daluo/team` import；
五载体（chat/run/tui/mcp-agent/server）接线注入面。

**闸同步（全部红证过）**：layerOrder +team（摘掉 ⇒ 「来源包 team 不在 layerOrder」6 条红）；
模块卫生（cli devDeps + server deps + team 包自声明 @daluo/core+zod）；build union +team；
docs 站 RENAMES 20 条**单文件**条目（不用目录映射：`core/test/agent` 是部分搬迁、council
是改名搬迁——目录映射会错改写留守文件/丢改名别名）；结构化契约闸扫描面 +team（council
席位产出/r2 复议的 parseStructured 调用点随包走，登记表两条改址 `packages/team/src/council-tools.ts`）；
corruption-policy 登记改址 + 测试扫描面 +team；in-process-state 的 peersDirOverride 条目
随路径函数改指 `session/team-paths.ts`；预算（service.ts 换址入账 1530、server.ts +2 接线、
check-docs-site.ts 807→831 RENAMES）。

### 判据（team 包 12 个测试文件随包走）

行为不因搬家改变：roster/mailbox/taskboard/CAS/blockedBy 判据全部随包（`packages/team/test/`，
含 e2e 真 AgentRunner 注入面装配）；core 侧留 permission-provenance 的 teammate 来源判据
（注入面形态）与 task-list 的 MemberRunStatus 本地结构声明（结构即契约，两边漂移 ⇒ 赋值点类型红）。
