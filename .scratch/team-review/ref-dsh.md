# dsh agent-team 参考实现 vs daluo 对比

> 读码基线：dsh `packages/experimental/agent-team/src/*`（含 `tool-agent-team/src/index.ts` 工具面）+ 其 `tests/*.spec.ts`；
> daluo `packages/core/src/agent/team/{service,peer,tools,names}.ts`、`packages/core/src/session/{event/schema.ts,fold.ts}`、`spec/agent-team.md`。
> 引用格式 `文件:行`，行号取本次阅读版本。dsh 的 `src` 共 5,396 行（含测试），daluo team 实现共 4 个文件。

dsh 侧把「服务」与「工具」拆成两个包：`agent-team`（无工具、纯 runtime）与 `tool-agent-team`（模型面工具）。
本文件以 `agent-team/src` 为主，工具面的关键差异引 `tool-agent-team/src/index.ts`。

---

## 一、花名册（roster / membership）

### dsh 设计要点

1. **Team 身份隐式 = Root SessionId**。`TeamId(id: SessionId | string)` 只是 brand 转换（`types.ts:17-19`）；投影 `emptyTeamState(rootId)` 用 `id: toTeamId(rootId)`（`projection.ts:141-150`），无创建事件。
2. **成员身份靠「运行时精确 Agent」而非名字**。`TeamRoster.membership(agent)` 用 `agent` 对象本身作授权凭据，`tryMembership` 先做 `ctx.agents.get(agent.id) !== agent` 的同一性检查（`roster.ts:92-95`）——传一个 `{...lead}` 的冒牌对象会返回 `undefined`（`tests/team.spec.ts` 对应用例）。
3. **Lead 是伪行**：`list(membership)` 恒在首位插入 `{ id: root.id, name: 'lead', role: 'lead' }`（`roster.ts:129-142`），不落任何事件；成员行由 `phase` 映射 status：`failed` → `'failed'`，`provisioning` → `'provisioning'`，其余取 live agent 的 `status`，无 live → `'inactive'`（`roster.ts:145-157`）。
4. **同一性判定区分三类 child**（`roster.ts:96-117`）：
   - 有 `parentSession` 且该 parent 活着 → 查 root journal 的成员表；命中 `active`/`provisioning` 才是 teammate；
   - 有 `parentSession` 但不在花名册 → 看 `subagentDescriptor(agent)`（fold `subagent/descriptor` 事件，`roster.ts:485-488`）：是 provider-owned subagent 则 `undefined`，否则视为**新的独立 Root Lead**（普通 fork 是独立团队，继承的 Team 记录被投影按 `teamId` 过滤掉）；
   - 无 parent → 同样是新 Root。
5. **spawn 顺序与崩溃对账**：先 `transact` 内 append+flush `team/member` 的 `provisioning` 快照（`roster.ts:270-278`），再 `startContinuable`，最后 `settleProvisioning` 落 `active`（`roster.ts:246-338`）。中途还有 `checkpointInitialPrompt`（`roster.ts:340-390`）——必须等到子 Session 里能读回那条 initial user message（`messageAccepted`，`session-message.ts:25-31`，同时查 `user/message` 与 `agent/inbox/spliced` 的 pending 队列）才允许 Lead 提交 `active`，避免"说 active 了但 prompt 没落盘"。
6. **重启对账 `reconcileProvisioning`**（`roster.ts:392-435`）：对仍是 `provisioning` 的成员，若本地有 live child 则跳过；否则冷读 child 的持久 Session，要求 `parentSession === root.id` + `descriptor.mode === 'continuable'` + `provider` 一致 + 已接受 initial prompt 四条全中才判 `active`，否则 `failed` 并把失败原因写进 `error`。失败原因就是成员行上的 `diagnostics`（`roster.ts:158`）。
7. **名字规则硬编码在 roster**：`MEMBER_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u`，长度 ≤64，禁用 `lead`（`roster.ts:26,453-460`）。重名与上限在事务内检查（`roster.ts:271-276`）。
8. **interrupt 是 Lead 专属**，且检查目标不能是 Lead 自己（`roster.ts:204-219`）；teardown 走 `liveChildrenByRoot()` + `stopTeammates()` → `subagents.drainContinuableChildren`（`roster.ts:221-244`）。

### 与 daluo 的差异点

| # | 差异 | dsh | daluo |
|---|---|---|---|
| R1 | 成员身份判据 | 精确 live `Agent` 对象（`roster.ts:79-95`）；名字只是寻址 | 名字字符串即身份：`sendMessage({caller, target})`（`service.ts:148-166`）、`updateTask({caller})`（`service.ts:248`）皆以 name 传参，无 Agent 同源性校验 |
| R2 | 花名册数据形态 | `TeamMemberSnapshot{id,name,description,provider,context,phase,error?}`（`types.ts:47-56`）——含 SessionId、provider 字符串、error | `Member{name,provider:'fresh'\|'fork',phase}`（`service.ts:50`）——**无 id、无 error**，provider 是建模类型不是 provider 名 |
| R3 | Lead 行 | 运行时合成伪行（`roster.ts:129-142`） | Lead 不投影成行；`list_agents` 直接把 caller 当 Lead 头行渲染（`tools.ts:151-154`） |
| R4 | status 取样 | 五态 `running/idle/inactive/provisioning/failed`，取 live agent 状态（`types.ts:58-68`） | 只有 `phase` 三态（`provisioning/active/failed`），无 live status 概念 |
| R5 | fork/普通 root 判定 | 用 `parentSession` + subagent descriptor 区分三种 child（`roster.ts:96-117`） | peer 是 `AgentRunner.run` 的独立 logFile（`peer.ts:71-76`），无 parent/descriptor 概念，不存在这套区分 |
| R6 | provisioning 崩溃对账 | 完整实现（`reconcileProvisioning`，冷读 child Session 四条件判定，`roster.ts:392-435`） | 无。spec 明确列为 Out of Scope（`spec/agent-team.md`：「provisioning 崩溃对账（下一期）」） |
| R7 | initial prompt 落盘确认 | `checkpointInitialPrompt` 阻塞 active 提交（`roster.ts:340-390`） | 无。spawnPeer 成功即落 `active`（`service.ts:136-138`） |
| R8 | 名字校验 | kebab-case + 长度 + 保留名（`roster.ts:453-460`） | 仅"非空 + 未占用"（`service.ts:119-121`）；`LEAD_NAME='lead'` 只做占用判断（`service.ts:103-105`） |
| R9 | interrupt | 有，Lead 专属，走 continuable interrupt 且保留 inbox（`roster.ts:204-219`） | 无工具、无 service 方法（spec 列为下一期） |
| R10 | failed 占名 | 一致：`state.members.some(name)` 不看 phase（`roster.ts:271`） | 一致：`nameTaken` 不看 phase（`service.ts:103-105`），测试锁死（`team-service.test.ts`「失败成员永久占名」） |
| R11 | 成员上限语义 | 按 immutable 花名册条目数（`roster.ts:274`） | 同（`service.ts:122-124`），缺省同为 8（`index.ts:44` vs `service.ts:23`） |

---

## 二、任务图（task board / DAG）

### dsh 设计要点

1. **任务 id 由投影分配**：`nextTaskNumber` 是投影字段（`projection.ts:133`），创建时取 `task-${state.nextTaskNumber}`（`task-board.ts:54-60`）；投影在每次 `team/task` 事件时用正则 `^task-(\d+)$` 推进 `nextTaskNumber`，并对超安全整数后缀做 schema 拒绝（`projection.ts:31-36,272-282`）。id 空间耗尽报 `TEAM_TASK_LIMIT` 而非复用（`task-board.ts:56-59`）。
2. **revision 连续性由投影强制**：首次必须 `revision === 1`，之后必须 `prior.revision + 1`（`projection.ts:264-270`）。注意 dsh 从 1 起，daluo 从 0 起。
3. **图校验抽成独立纯函数 `assertTaskGraphCandidate(current, candidate)`**（`task-graph.ts:26-69`）：
   - 逐 task 检查 blockedBy：自环 → `cycle`；同列表重复 → `duplicate`；引用缺失或 `deleted` → `missing`；
   - 再用 DFS 三色（`visiting`/`visited`）做全图成环检测（`task-graph.ts:53-67`）。
   返回 `TeamTaskGraphViolation` 联合类型，由调用方映射成错误码（`task-board.ts:25-29`：`missing→TEAM_TASK_NOT_FOUND`、`duplicate→TEAM_INVALID_ARGUMENT`、`cycle→TEAM_TASK_DEPENDENCY_CYCLE`）。
4. **同一个校验器被两处复用**：命令路径 `assertTaskGraph`（`task-board.ts:244-253`）与投影路径（`projection.ts:271`）——即"落盘的事件流若违反图约束，投影直接置 failure"，而不是只信命令层。
5. **动作面 8 个**（`types.ts:180-189`）：`claim/release/edit/set_dependencies/complete/reopen/reassign/delete`。`delete` 前检查是否有活跃依赖者（`task-board.ts:194-200` → `TEAM_TASK_HAS_DEPENDENTS`）。
6. **`writeScopes` 是 dsh 独有概念**：`writeScope()` 归一化（反斜杠转正斜杠、去 `./`、去尾 `/`，拒绝绝对路径/盘符/`.`/`..`/空段，`validation.ts:26-33`）；`scopesOverlap` 按路径段前缀判重叠（`task-board.ts:21-23`）；重叠只产出 `writeScopeWarnings`，不阻塞（`task-board.ts:271-296`）。
7. **CAS 双闸**：`current.revision !== expectedRevision` → `TEAM_TASK_STALE_REVISION`（`task-board.ts:119-123`），Remote 层把它单独映射成 `team-task-conflict` 供 UI 区分（`index.ts:270-285`）。
8. **授权三元组**：`claim` 任意 active 成员（且 ready），其余动作要求 owner 或 Lead，`reassign`/`edit owner` 仅 Lead（`task-board.ts:126-192`）。`taskReady` 只影响可否 claim，不自动启动 owner（`task-board.ts:255-257`）。

### 与 daluo 的差异点

| # | 差异 | dsh | daluo |
|---|---|---|---|
| T1 | revision 起点 | 从 1 起，投影强制连续（`projection.ts:264-270`） | 从 0 起（`service.ts:201` `revision: 0`），且**投影不校验连续性**（`fold.ts:151-156` 只做同 id 覆盖） |
| T2 | 环检测算法 | 全图 DFS 三色 + 每任务 blockedBy 逐项校验（`task-graph.ts:26-69`） | Kahn 拓扑排序（`service.ts:212-247`），只看环；自环/重复/缺失在别处单独判 |
| T3 | 环检测复用面 | 命令路径与投影路径共用同一校验器（`task-board.ts:244` + `projection.ts:271`） | 仅命令路径调用 `assertNoCycle`（`service.ts:200,297`）；**fold 层零校验**——手写/损坏的事件流能被静默投影 |
| T4 | 错误粒度 | 三种 violation 映射三种错误码（`task-board.ts:25-29`） | 环统一 `TEAM_TASK_CYCLE`（`service.ts:240`）；缺引用 `TEAM_TASK_UNKNOWN_BLOCKER`（`service.ts:196,295`）；**无 duplicate 概念** |
| T5 | 动作面 | 8 个（含 `release` / `reopen` / `edit`，`types.ts:180-189`） | 5 个：`claim/complete/reassign/set_dependencies/delete`（`service.ts:251`、`tools.ts:74`） |
| T6 | 写作用域 | `writeScopes` + 归一化 + 重叠告警（`validation.ts:26-33`、`task-board.ts:21-23`） | **完全没有**；任务只有 `{id,subject,status,ownerName,blockedBy,revision}`（`service.ts:51`） |
| T7 | 任务文本 | `subject` ≤200 + `description` ≤16384，均经 `requiredText`（`task-board.ts:62-63`、`validation.ts:12-20`） | 只有 `subject`，无长度校验（`service.ts:187-205`） |
| T8 | 任务字段 | 还有 `status` 四态 + `ownerId?: SessionId`（`types.ts:74-84`） | `ownerName?: string`（`service.ts:51`）——owner 是名字不是 id |
| T9 | reassign 语义 | 支持指派给任意 active 成员；`owner` 为空串 → 解除并回 pending（`task-board.ts:176-191`） | 必须给 `ownerName` 且必须是 member，**无"取消指派"**（`service.ts:280-286`） |
| T10 | reassign 状态流转 | 指派后置 `in_progress`（`task-board.ts:190`） | 只改 `ownerName`，**status 不变**（`service.ts:285`） |
| T11 | claim 前置 | 目标未被他人占 + `status==='pending'` + ready（`task-board.ts:133-140`） | 无"已被他人占"分支（pending 即无主）；`status!=='pending'` → `TEAM_TASK_NOT_CLAIMABLE`（`service.ts:270-276`） |
| T12 | complete 前置 | 必须 `in_progress`（`task-board.ts:166-169`） | **无状态前置**，任何非 deleted 任务都可 complete（`service.ts:314-317`） |
| T13 | 视图 | `TeamTaskView` 带 `ownerName`/`ready`/`writeScopeWarnings`（`types.ts:86-104`） | `getTaskBoard()` 直接返回 raw `Task`（`service.ts:169-171`），无派生字段；`ready` 只在 claim 时内部算 |
| T14 | 检索 | `get`/`list`/分页（`team_task_list` 有 status/owner/ready 过滤 + cursor/limit，`tool-agent-team/src/index.ts`） | 只有整表 `getTaskBoard()`（`service.ts:169`），`team_task_list` 无参数（`tools.ts:182-196`） |
| T15 | 错误码命名 | `TEAM_TASK_NOT_FOUND` / `TEAM_TASK_INVALID_TRANSITION` / `TEAM_TASK_ALREADY_CLAIMED` | `TEAM_UNKNOWN_TASK` / 无 transition 码（部分靠 `TEAM_TASK_NOT_CLAIMABLE` 表达） |

---

## 三、投影（projection / fold）

### dsh 设计要点

1. **投影是独立注册的 `ProjectionDefinition`**，key `agentTeam`，`stateVersion: 3`，带 zod `stateSchema` 用于 checkpoint 校验（`projection.ts:307-316`）。读状态统一走 `journal.state(root)` → `ctx.sessionProjections.stateOf(root.session, 'agentTeam')`，缺失或 `failure` 立刻 throw（`journal.ts:29-35`）。
2. **事件四种，全部 version:2 带 `teamId` 选择器**（`types.ts:219-232`）：`team/member`、`team/task`、`team/message/queued`、`team/message/delivered`。注意 `queued`/`delivered` 是**两条**事件（daluo 只有一条 `team/message`）。
3. **双层解析 + 严格 schema**：先用宽松 `teamEventSelectorSchema` 读 `{version, teamId}` 做路由（`projection.ts:96-99,225-227`），再按 type 用 `.strict()` 的完整 payload schema 解析（`projection.ts:101-124`）；`team/member` 的 schema 甚至用 `z.literal(2)` 卡版本。
4. **`teamId` 不等于本 Team 的事件直接被忽略**（`projection.ts:226`）——这是"普通 fork 继承父日志但团队态隔离"的实现点；但**版本不匹配且 teamId 相同**会记 `failure`（`projection.ts:227-229`）。
5. **failure 是粘滞的**：`applyProjectionEvent` 开头 `if (state.failure !== undefined) return`（`projection.ts:222`），一旦毒化后续事件全部不生效（`tests/projection-events.spec.ts`「records unsupported event versions without applying them」断言后续合法事件也不再投影）。
6. **状态机校验在投影层**（`applyCurrentTeamEvent`，`projection.ts:237-303`）：
   - member：首现必须 `provisioning`；已存在则 `name/provider/context` 不可变；`prior.phase !== 'provisioning' \|\| member.phase === 'provisioning'` 即非法（即只允许 `provisioning → active\|failed` 一步）；同 id 不同 name 之外的**重名互斥**单独判（`projection.ts:243-257`）。
   - task：revision 连续 + 图校验 + 推进 `nextTaskNumber`（`projection.ts:264-282`）。
   - queued：同 id 二次入队拒（`projection.ts:286-289`）。
   - delivered：必须先 queued、targetId 不可变、不可重复（`projection.ts:292-298`）。
7. **content block 校验区分核心与扩展**：核心五类（text/reasoning/image/tool-call/tool-result）逐个 strict 校验，插件扩展类型以 `{type: string}.loose()` 兜住（`projection.ts:38-65`）。
8. **invariant companion**（`invariant.ts:20-35`）监听 `internal/dispatch` 的 `session/event`，在**事件发布前**把候选事件 clone 进投影跑一遍，`failure` 非空则 `fail(...)` 阻断 append。这是"投影层校验"的第二道落地：`tests/invariant.spec.ts` 断言非法 `team/task` 被拒后 `session.snapshotEvents()` 仍为空。

### 与 daluo 的差异点

| # | 差异 | dsh | daluo |
|---|---|---|---|
| P1 | 投影载体 | 独立 `ProjectionDefinition` 注册进 `sessionProjections`，支持 checkpoint/`stateVersion`/`stateSchema`（`projection.ts:307-316`） | fold 内联 case（`fold.ts:140-156`），`FoldedSession.team` 字段（`fold.ts:31-38`），无版本号、无 state schema |
| P2 | 事件数 | 4 条（queued/delivered 分离，`types.ts:219-232`） | 3 条（`team/member`、`team/message`、`team/task`，`schema.ts:184-226`） |
| P3 | 版本字段 | 每条事件带 `version: 2`（`types.ts:221-231`），投影校验版本（`projection.ts:227`） | **无 version**（`schema.ts:184-226` 只有 `teamId`）；无演进位 |
| P4 | teamId 路由 | `selector.teamId !== state.id` 直接跳过（`projection.ts:226`），并测了"继承自别队"两种情形 | fold 里**不读 `teamId` 做过滤**（`fold.ts:140-156`）——投影按事件本身累积，`teamId` 仅作为 schema 字段存在 |
| P5 | 投影层状态机 | 完整：phase 迁移、immutable 字段、revision 连续、图校验、重复入队/投递（`projection.ts:237-303`） | 只有"同 name 覆盖 / 同 id 覆盖 / 消息追加"三条（`fold.ts:140-156`），**零合法性校验** |
| P6 | 失败隔离 | 毒化事件置 `failure`，后续全部短路；invariant companion 在 append 前拦截 | 无 failure 概念；脏事件要么 zod 拒（`event-log.ts:append` 的 `SessionEvent.safeParse`）、要么静默并入投影 |
| P7 | 消息去重 | `delivered` 事件 + 投影去重（`projection.ts:292-298`）+ 目标侧 `messageAccepted` 折叠（`session-message.ts`） | 无投递概念：`team/message` 只是日志流水（`fold.ts:147-149`），无 queued/delivered 对 |
| P8 | 内容形态 | `ContentBlock[]`，含图片/tool-call 等富类型 + 严格 schema（`types.ts:106-112`、`projection.ts:38-65`） | `content: string`（`schema.ts:199`） |
| P9 | 存储字段 | 快照带结构化 id（`TeamMemberSnapshot.id: SessionId`、`TeamMessageSnapshot.senderId/targetId`） | 全靠名字：`senderName`/`targetName`（`schema.ts:196-198`） |
| P10 | task id 分配 | 投影维护 `nextTaskNumber`，正则推进（`projection.ts:272-282`） | 服务层用 `tasks.length + 1` 分配（`service.ts:199`）——**删除墓碑会让 id 重新被占用/跳号**（dsh 的 `nextTaskNumber` 单调不回收正是为避免这点） |

---

## 四、校验（validation / invariant / 输入规范化）

### dsh 设计要点

1. **文本规范化集中在 `validation.ts`**：`requiredText(value, field, maxLength)` trim + 非空 + 长度上限，统一 `TEAM_INVALID_ARGUMENT`（`validation.ts:12-21`）；`writeScope(value)` 做路径规范化与逃逸拒绝（`validation.ts:26-33`）。
2. **事务内校验**：所有"读当前态 → 校验 → append"都在 `journal.transact(rootId, ...)` 里串行执行（`journal.ts:42-57`），因此 name/limit/revision/DAG 检查都是 TOCTOU-safe。journal 还负责 append 后 `flush` 才广播（`journal.ts:60-72`）。
3. **错误分类**：`TeamError extends HarnessError`，code 是字符串联合（`error.ts:7-13`）；Remote 层只把 `TEAM_TASK_STALE_REVISION` 映射为冲突、其余为 `team-rejected`，非 TeamError 直接 reject（`index.ts:270-285`）。
4. **错误码覆盖密度高**，仅 roster+task 就约 25 个（如 `TEAM_PROVISIONING_CONFLICT`、`TEAM_MEMBER_LIMIT`、`TEAM_MAILBOX_FULL`、`TEAM_MESSAGE_TOO_LARGE`、`TEAM_WAIT_ABORTED`、`TEAM_DISPOSAL_TIMEOUT`）。
5. **配置校验 fail loud**：五个限制全部 `positiveLimit()` 校验为正安全整数（`index.ts:50-57,88-98`），`tests/team.spec.ts` 对 `[0, 1.5, MAX_SAFE_INTEGER+1]` 全字段遍历断言 reject。
6. **不变式即测试**：`invariant.ts` 是独立 companion 包（可单独挂/不挂），`tests/invariant.spec.ts` 验证两条失败路径（成员首现非 provisioning、任务引用缺失 blocker）。
7. **测试策略**：`team.spec.ts`(1852 行) 用白盒 `teamInternals(ctx)` 直接摸私有 owner（`roster.checkpointInitialPrompt` / `mailbox.markDelivered` 等），`persistence.spec.ts`(514 行) 做真 JSONL 崩溃-重启对账，`projection-events.spec.ts`(346 行) 纯投影事件表驱动。

### 与 daluo 的差异点

| # | 差异 | dsh | daluo |
|---|---|---|---|
| V1 | 校验落点 | 命令层（`task-board.ts`/`roster.ts`）+ 投影层（`projection.ts`）+ append 前 invariant（`invariant.ts`）三层 | 仅命令层（`service.ts`），fold 层无校验、无 invariant companion |
| V2 | 事务串行 | `TeamJournal.transact` 按 rootId 的 promise 链（`journal.ts:42-57`） | 自建 `chain` 只串行 append（`service.ts:66,83-87`），**read-check-append 不在同一个串行段内** —— 并发两次 `updateTask` 可能读到同一 revision（本地单线程 + await 边界下可发生） |
| V3 | flush 语义 | `appendAndFlush` 显式 `sessions.flush` 后才算成功（`journal.ts:60-72`） | `EventLog.append` 内部落盘（`event-log.ts:append` 先 write 后 fold），无独立 flush 概念 |
| V4 | 配置校验 | 启动校验 5 个限制（`index.ts:88-98`） | 只有 `maxMembers`/`maxTasks` 两个，无类型/边界校验（`service.ts:70` 直接 `??` 兜底） |
| V5 | 文本长度 | subject ≤200、description ≤16384、member description ≤200、name ≤64（`task-board.ts:62-63`、`roster.ts:453`） | 全无长度上限；只判非空（`service.ts:119-121`、`tools.ts:60-65`） |
| V6 | 输入规范化 | `writeScope` 一整套（`validation.ts:26-33`） | 无对应能力 |
| V7 | 错误码 | ~25 个细粒度码，含 `TEAM_PROVISIONING_CONFLICT`/`TEAM_MAILBOX_FULL`/`TEAM_MESSAGE_TOO_LARGE`/`TEAM_DISPOSAL_TIMEOUT` | ~14 个（`service.ts` 内），无 mailbox 容量、无消息大小、无 provisioning 冲突 |
| V8 | 错误传播到模型 | 工具值 schema 声明 + `taskMutationResult` 把 stale 单独标为 `team-task-conflict`（`index.ts:270-285`） | 工具 `guard()` 把 `TeamError` 转 `{kind:'error'}` 文本（`tools.ts:52-60`），错误码不暴露给模型（只给 message） |
| V9 | 测试规模/形态 | 4 个 spec：1852 + 514 + 346 + 74 行；白盒摸私有 owner + 真持久化崩溃重启 | 6 个文件 871 行：service/tools/peer/schema/e2e(203)/smoke(75)，含 1 条真 LLM 冒烟（无 key 自动 skip） |
| V10 | 校验的"可测试不变式" | 独立 invariant 包 + 测 append 前拒绝 | 无对应物 |

---

## 五、消息（mailbox / peer message）

### dsh 设计要点

1. **先落盘后投递**：`send` → `transact` 内解析 target、查 pending 上限、算 byte 上限、append+flush `team/message/queued`，事务内**同时注册 dispatch**（`mailbox.ts:109-152`）以保证并发发送者按持久队列顺序进入 target-local 队列。返回 `{messageId, status: 'accepted' | 'queued'}`。
2. **目标侧去重是核心不变量**：投递不算成功，**目标 Session 里能读回这条 messageId 才算**。`dispatchOnce` 先查 live target 的 `targetRecorded`，否则冷读持久 Session（`persistedTargetRecorded`，读失败返回 `undefined` 保持 queued），再 `steerHostSubagentPrompt` 投递（`mailbox.ts:235-271`），最后 `checkpointDelivered` flush 目标后写 `team/message/delivered`（`mailbox.ts:273-283`）。
3. **去重靠 `TeamMessageSource`**：投递消息的 `source` 是 `{kind:'team-message', teamId, messageId, senderId, senderName}`（`types.ts:115-123`），`messageAccepted` 同时扫 `user/message` 与 `agent/inbox/spliced` 的 pending 队列（`session-message.ts:9-31`），覆盖"入队了但模型还没取"的窗口。
4. **模型可见形态**：首块 `Team message <id> from <name>:` + 原内容（`mailbox.ts:309-315`）——让模型能回指 messageId。
5. **per-target 串行**：`serializeDispatch` 用 per-targetId promise tail 保证同一目标按队列序投递，并且 `dispatchThrough` 会把「排在该消息之前的 pending」一并投递（`mailbox.ts:193-233`）。
6. **Lead 走 `Agent.steer`，teammate 走 host-only `steerHostSubagentPrompt`**（`mailbox.ts:249-262`）——避免 sibling 通过公共相邻 Agent 通道冒充 Lead。
7. **Lead 侧对自身 inbox 的确认**：`observeSessionEvent` 监听 `user/message` 的 team-message source，异步 checkpoint（`mailbox.ts:69-84`），保证"Lead 忙时被 steer 的消息也会被确认"（`tests/team.spec.ts` 断言 receipt 顺序 `agent/inbox/spliced` → `team/message/delivered` 交替）。
8. **限制**：`maxPendingMessagesPerMember`（默认 64，`index.ts:46`）、`maxMessageBytes`（默认 65536，`index.ts:47`），超限分别 `TEAM_MAILBOX_FULL` / `TEAM_MESSAGE_TOO_LARGE`（`mailbox.ts:127-146`）。
9. **`wait_agent` 是旁路**：`TeamActivity` 的 one-shot waiter（10s–1h，`activity.ts:22-69`），工具层先做 `no-active-peer` 短路（`tool-agent-team/src/index.ts:239-262`），避免无意义等待。注意 dsh 明确"wait 只观测注册后的变化，不唤醒成员"。
10. **`send_message` 的投递语义**：running → 最近 step 边界 steer；idle → 起一轮；inactive → 冷恢复（`tool-agent-team/src/index.ts:37` POLICY 与 README「Durable mailbox」）。

### 与 daluo 的差异点

| # | 差异 | dsh | daluo |
|---|---|---|---|
| M1 | 事件模型 | 两事件 queued + delivered（`types.ts:225-231`） | 一事件 `team/message`（`schema.ts:201-206`），**只有"写日志"没有"投递确认"** |
| M2 | 实际投递 | 完整实现：steer 到 live target / 冷恢复 / 目标可读回后写 delivered（`mailbox.ts:235-283`） | **无投递通道**。`sendMessage` 只 append 事件（`service.ts:148-166`）；`spec/agent-team.md` 把跨进程 mailbox 列 Out of Scope，但**进程内投递亦未实现**（无 steer/唤醒） |
| M3 | 消息身份 | `TeamMessageId = team-message-<uuid>`（`mailbox.ts:137`），随 source 流到目标会话 | `msg-${messages.length + 1}`（`service.ts:158`）——长度派生，**删除/重放会撞号** |
| M4 | 目标寻址 | `targetId: SessionId`（`types.ts:110`），名字只用于工具入参解析 | `targetName: string` 存进事件（`schema.ts:198`）——名字改名/重名史会让历史消息失指 |
| M5 | 发送者 | `senderId` + `senderName` 都存（`types.ts:108-109`） | 只有 `senderName`（`schema.ts:197`） |
| M6 | 内容 | `ContentBlock[]`（可带图片/工具块） | `content: string`（`schema.ts:199`） |
| M7 | 容量/大小限制 | `maxPendingMessagesPerMember=64`、`maxMessageBytes=65536` + pending 计数（`mailbox.ts:127-146`） | **无任何限制**：可无限写日志 |
| M8 | 自己发自己 | `TEAM_SELF_MESSAGE`（`mailbox.ts:124`） | 一样 `TEAM_SELF_MESSAGE`（`service.ts:149-151`）✅ 对齐 |
| M9 | 未注册 sender | dsh 用 Agent 本体判定，非成员直接 `TEAM_NOT_MEMBER`（`roster.ts:79-86`） | 显式 `TEAM_UNKNOWN_SENDER`（`service.ts:152-154`） |
| M10 | 未注册 target | `resolveActiveMember` 要求 `phase === 'active'`，否则 `TEAM_MEMBER_NOT_FOUND`（`roster.ts:43-56`）——**failed/provisioning 成员不可发** | `isMember` 只看 `phase !== 'failed'`（`service.ts:98-101`）——provisioning 可直接发；无"active only"约束 |
| M11 | 等待机制 | `TeamActivity` + `wait_agent` 工具（`activity.ts`、`tool-agent-team`） | 无（spec 列为下一期） |
| M12 | 中断 | `interrupt_agent`，保留 inbox（`roster.ts:204-219`） | 无 |
| M13 | 模型可见性 | 消息以 user 消息 + `Team message <id> from <name>:` 前缀进入目标历史（`mailbox.ts:309-315`） | 消息仅落 Root 日志，**不进任何模型的对话历史**（无投递即无消费） |
| M14 | 崩溃恢复 | `recoverFor` 重试 queued-minus-delivered（`mailbox.ts:86-102`），`persistence.spec.ts` 五条崩溃场景 | 无（消息只是日志，天然"恢复"成流水但无投递语义） |

---

## 六、跨节观察（供 review 参考，非任务要求）

1. **最大的结构性差异是"运行时层"的缺席**：dsh 有一个完整的 `Agent`/`Session`/`subagents` 依赖注入运行时（`index.ts:60` 的 `inject`、`lifecycle.ts` 的 admission cutoff、`activity.ts` 的 waiter、`persistence.spec.ts` 的冷恢复对账）。daluo 当前团队层是**纯事件日志写入器**，spec 也把 provisioning 对账 / wait / interrupt / 跨进程 mailbox 都列入下一期——差异基本都能归到这一条。
2. **daluo 已对齐的几条**：TeamId=Root SessionId（`service.ts:76-80` vs `types.ts:8`）、扁平花名册（`service.ts:111-117`）、failed 永久占名（`service.ts:103-105`）、CAS `TEAM_TASK_STALE_REVISION`（`service.ts:257-261`）、`TEAM_SELF_MESSAGE`（`service.ts:149`）、缺省 8/256（`service.ts:23`）。深度闸（`peer.ts:21,32` + `tools.ts:244`）是 daluo 相对 dsh **自查实现**的结构性防线，dsh 对应的是 `tool-agent-team` 按 `tryMembership` 给每个 member scope 装工具（同一件事、不同落点）。
3. **两处 daluo 独有风险**（读码得出，非 dsh 有而 daluo 无）：
   - task id 用 `tasks.length + 1`（`service.ts:199`）而投影保留墓碑（`fold.ts:151-156` 同 id 覆盖），删除后新建可能复用旧 id 或跳号；dsh 用单调 `nextTaskNumber`（`projection.ts:272-282`）正是为避免此问题。
   - `updateTask` 的 read-check-append 不在串行段内（`service.ts:248-322`，只 `append` 串行），并发 CAS 的实际保证弱于 dsh 的 `journal.transact`（`journal.ts:42-57`）。
