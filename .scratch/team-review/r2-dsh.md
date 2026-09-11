# dsh agent-team 参考实现设计要点（r2）

来源：`deepseek-harness/packages/experimental/agent-team/src/` 的 `roster.ts`、`task-graph.ts`、`projection.ts`、`validation.ts`、`session-message.ts`。

整体架构一句话：**花名册/任务/消息全部是不可变快照 + 只追加的 Session 事件**，由 host-only 投影从已提交事件增量折叠出当前状态；roster 只管"人"的生命周期，校验与消息投递的判定分别落在 validation.ts / session-message.ts 这类小纯函数模块里。

---

## 一、花名册（roster.ts）

### 身份模型
- **成员身份 = exact live Agent 对象**，不是名字、不是字符串 id。所有操作（spawn/interrupt/membership）都要求调用方传入 live `Agent` 实例作为"信用证"，roster 用 `this.ctx.agents.get(agent.id) !== agent` 校验它确实是当前注册表里的那个对象（防 stale 身份/复用 id）。
- `TeamMembership = { root, id: TeamId, role: 'lead' | 'teammate', name }`。**Lead 是隐式伪行**：`name: 'lead'`，`id = root.id`；`TeamId` 就是 root Session id 的 brand。一个 Team 隐含由 root Session 唯一标识，没有独立 Team 实体。
- `resolveActiveMember(root, state, rawName)`：`'lead'` 直接映射到 root；否则在 `state.members` 里按 name 找，且必须 `phase === 'active'`，否则抛 `TEAM_MEMBER_NOT_FOUND`。

### membership 判定（tryMembership 的优先级链）
按顺序：
1. agent 不在注册表 → undefined。
2. 有 `parentSession` 且父 live：查父的持久花名册，若该 agent 是 `phase active|provisioning` 的成员 → `teammate`。
3. 是直接子但不在花名册：若自身 suffix 里带 subagent descriptor（provider-owned worker）→ 不是 teammate，返回 undefined；否则把它当作新的隐式 root → `lead`。
4. 无父（或 continuation 在子先于父拆除时短暂存活）：带 descriptor → undefined（不重解释为新 root）；不带 descriptor → 新的隐式 root（`lead`）。
5. 整个判定用 try/catch 吞掉检查异常：非抛错的探测（生命周期观察者/拆除发现用）不能因为一条畸形持久流而否决无关的 Agent 生命周期边——畸形流留给权威 Team 操作去暴露。
- 另有 `membership()` = 严格版，undefined 时抛 `TEAM_NOT_MEMBER`。

### spawn（创建 teammate）——"先持久化 provisional，再启动，再结算"
1. 生命周期闸门：`lifecycle.disposed` 抛 `TEAM_DISPOSED`；创建操作登记进 `inFlightCreations`（`pendingCreations()` 供有序拆除），保证 disposed 后能 await 在途创建。
2. 仅 Lead 可创建（`TEAM_LEAD_REQUIRED`）。
3. 校验：name 走 `memberName()`（lower-kebab-case、≤64、且不能叫 `lead`）；description/provider 走 `requiredText(..., 200)`。
4. `childId = randomUUID()` 预分配 brand SessionId。
5. **事务内**追加 `team/member`（version 2）快照，phase=`provisioning`；事务内再查重名（`TEAM_MEMBER_NAME_TAKEN`）和 `maxMembers` 上限（`TEAM_MEMBER_LIMIT`）。
6. `subagents.startContinuable(...)` 真启子会话（provider、label、prompt+parent），然后 `checkpointInitialPrompt` 等服务端**durably** 接受了初始 prompt（见下）。
7. 成功 → `settleProvisioning(root, active)` 把 provisioning 变 active（若并发已被 recovery 结算为 failed 则抛 `TEAM_PROVISIONING_CONFLICT`）。
8. 失败 → 记 failed 快照（带 error 消息）+ `stopTeammates` 清理；若清理时反而被结算成 active，抛 conflict；创建失败与失败记录都失败时抛 `AggregateError`。

> 设计要点：**先写 provisioning 事件（durable intent），再启动进程**。任何时刻崩溃都有 provisioning 前缀可供重启时 reconcile；不会出现"子已启动但花名册不知道"的窗口。

### 初始 prompt 的持久接受检查（checkpointInitialPrompt）
- 循环等待：优先看 live session 的 suffix，`messageAccepted(suffix, id === messageId)`；session 不在则读持久 Session。
- 用 `session/event` / `session/disposed` 事件 + abort 信号做等待唤醒，`sessions.flush()` 后重查；不满足则继续等（处理 flush 与事件竞态）。abort 时把 rejection 标记为 handled（`void progress.promise.catch(...)`）避免 unhandled rejection，却不改最终结果。
- 意义：只有初始 prompt 真正落盘可见，Lead 才能 commit `active`。

### 崩溃恢复（reconcileProvisioning）
- 在成员 Session 启动时触发（`recoverFor`，仅 lead）。
- 遍历所有 `phase==='provisioning'` 的成员：**live 子存在则跳过**（创建还在本进程里跑，终态由其创建者写）。
- 否则读子 Session 持久流，判定是否满足：`header.parentSession === root.id`、descriptor `mode==='continuable'` 且 provider 匹配、`messageAccepted(suffix, source.kind==='user')`。满足 → active，否则 → failed 并记 failure 文案。
- 结算在事务内做 **CAS**：重新读当前 phase，已经不是 provisioning 就直接 return（并发收敛，避免重复写）。

### 停用/拆除
- `interrupt(caller, targetName)`：仅 Lead；不能 interrupt 自己；返回取消前采样的 status；`subagents.interrupt(id, {kind:'ancestor', agent: caller})`。
- `liveChildrenByRoot()`：扫注册表，按 `header.parentSession` 分组出每个 live root 的 roster 子 id，供运行时拆除。
- `stopTeammates(root, childIds)`：走 `lifecycle.withTimeout(subagents.drainContinuableChildren(...))`，统一超时。

### 视图（list / memberView）
- `list()` 返回 Lead 行 + 各 teammate 行（创建顺序）；teammate 的 `status` 优先级：failed（快照仍为 failed）> provisioning > live.status > `'inactive'`。
- model 取 live Agent 的，缺省回落 root 的；`diagnostics` 只在有 error 时非空。视图是**运行时富化**的（live status/model），不是纯持久状态。

---

## 二、任务图（task-graph.ts）

一个**极小的纯图校验器**，不拥有状态：

- 入口 `assertTaskGraphCandidate(current, candidate)`：把当前任务列表 + 候选快照合并成 map，然后**全图重验**（不是只验增量）。
- 每个非 deleted 任务的每条 `blockedBy`：
  - 自阻塞 → `cycle`；
  - 同一任务重复 blocker（用 `seen` Set）→ `duplicate`；
  - blocker 不存在或已 deleted → `missing`。
- 随后 DFS（`visiting`/`visited` 三色）从所有任务出发检测**环**，命中 → `cycle`。
- 失败统一抛 `TeamTaskGraphError`，带稳定 `violation: 'missing' | 'duplicate' | 'cycle'` 供命令层映射错误码。
- **deleted 任务被排除在依赖关系之外**：删除的 blocker 等于 missing；被删任务本身不参与 DFS 展开。

> 设计要点：校验是"替换一个快照后验证整图"的纯函数，因此**可在 projection.apply 里同步调用**，非法事件在投影时即被拒（抛错 → 投影进入 failure）。

---

## 三、投影（projection.ts）

### 形态
- 一个 `ProjectionDefinition`：`key: 'agentTeam'`，`stateVersion: 3`，`init: header => emptyTeamState(header.id)`，`apply` 增量折叠，host-only。
- `TeamState = { id, members, tasks, messages, delivered, nextTaskNumber }`；`TeamProjectionState` 额外带可选 `failure`。
- 通过 `declare module '@deepseek-ai/dsh-session-projection/types'` 注册 `SessionProjectionStateMap.agentTeam`。

### Zod schema 即线格式契约
- 所有输入（成员/任务/消息/事件/内容块）都有 `.strict()` 的 zod schema，`parsePersisted` 把 schema 失败包成 `persisted Agent Teams <type> payload is invalid`（保留 cause）。
- 处理**内容块的 merge-extensible**：core 五类（text/reasoning/image/tool-call/tool-result）逐字段精确校验；未知类型用 `z.string().min(1)` + `.loose()` 兜底，并通过 refine 保证"已知类型名不得走未知分支"，从而既不丢 plugin 变体又拒绝伪装的 core。
- 事件选择器 `teamEventSelectorSchema` 是 `.loose()` 的 `{version, teamId}`：**先按 teamId 过滤（不是本 Team 就忽略），再检查 version===2**，版本不符抛"unsupported … version"。`team/*` 事件 payload 各自带 `version: literal(2)`。
- `teamTaskIdSchema` 对 `task-(\d+)` 形式的数字后缀额外要求 `Number.isSafeInteger`（防溢出 id）。

### 折叠规则（applyCurrentTeamEvent）
- **team/member**：
  - 重名检查：同名属于另一个 id → 抛错（名字全域不复用）。
  - 首次出现必须 `phase === 'provisioning'`；已有则校验 `name/provider/context` 为**不可变身份字段**，并且只允许 `provisioning -> active|failed`（prior 非 provisioning、或新 phase 仍 provisioning → 非法转移）。
  - 按 id 就地替换或 push（保持创建顺序）。
- **team/task**：
  - 新任务 `revision` 必须为 1；已存在必须 `prior.revision + 1`（**revision 连续**）。
  - 调 `assertTaskGraphCandidate` 全图校验。
  - 用 id 数字后缀推进 `nextTaskNumber`（饱和到 MAX_SAFE_INTEGER）。
  - 就地替换或 push。
- **team/message/queued**：同 id 不得重复入队；push 到 messages。
- **team/message/delivered**：必须先有对应 queued（否则"delivered before queueing"）；`targetId` 必须与 queued 时一致；不得重复投递；把 messageId 记进 `delivered`。
- `applyProjectionEvent` 顶层：**一旦 state.failure 非 undefined 就直接 return（frozen）**；只处理 `isTeamEvent` 的事件；任何异常都写进 `state.failure`（不再抛给宿主）。

> 设计要点：**投影是"校验即接收"的唯一权威入口**——不变式（重名、不可变字段、合法 phase 转移、revision 连续、图合法、投递顺序）全部在折叠时检查，坏事件使投影冻结成 failure 而非污染状态。

---

## 四、校验（validation.ts）

两个无副作用归一化函数，被 roster 与 task 命令共用：

- `requiredText(value, field, maxLength)`：trim 后非空、长度 ≤ max；失败抛 `TeamError(..., 'TEAM_INVALID_ARGUMENT')`，消息里带 field 名与上限。
- `writeScope(value)`：把用户给的**工作区相对路径前缀**归一化（`\`→`/`、去开头 `./`、去尾部 `/`），然后拒绝：空、绝对路径（`/` 开头）、Windows 盘符（`^[a-z]:`）、任何空/`.`/`..` 段。失败抛 `TEAM_INVALID_WRITE_SCOPE`。
  - 注释强调：writeScope 只是**路径前缀**，不是锁（不做互斥/加锁语义）。

设计要点：校验与业务逻辑分离，纯函数、集中错误码，便于命令层复用与单测。

---

## 五、消息（session-message.ts）

- 唯一导出 `messageAccepted(events, predicate)`：给一段 Session 的**非继承事件后缀**，判断某条消息是否"已模型可见或仍在 durable inbox 里等 claim"。
- 判定 = 两种来源任一命中：
  1. 历史里存在 `user/message` 且 predicate 为真；
  2. `pendingInboxMessages(events)` 里有匹配。
- `pendingInboxMessages` 折叠 `agent/inbox/spliced` 事件到两个队列 `next-turn` / `next-step`：`pending.splice(start, removedCount ?? 0, ...inserted)`，最后返回 `[...next-turn, ...next-step]`。
- 它**不读 live 内存**，只依据持久事件重放——所以既能用于正常的初始 prompt 接受确认，也能用于重启后的恢复判定（roster 的两处调用正是如此）。

> 设计要点：把"消息是否被接受"定义为**可从持久事件重放出的判定**，而不是查询某个运行时 flag；这是 roster 能在崩溃恢复中保持幂等的前提。

---

## 跨文件小结（dsh 的总体口味）

1. **事件溯源 + 只追加**：成员/任务/消息都是快照事件，投影折叠出状态，不存可变实体。
2. **校验前置于折叠**：所有不变式在 projection.apply 同步断言；坏数据 → failure 冻结。
3. **两阶段提交式创建**：provisioning 先落盘，再启进程，再结算；恢复期用 CAS 收敛。
4. **身份即凭据**：用 exact live Agent 对象 + 注册表比对，杜绝 stale/伪造 id。
5. **小纯函数模块**：validation、task-graph、session-message 都是无状态可重放的纯逻辑，业务类只做编排。
