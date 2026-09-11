# dsh agent-team 参考实现要点（r2）

来源：`/Users/zhangzhi/Documents/myproject/deepseek-harness/packages/experimental/agent-team/src/` 下的
`roster.ts`、`task-graph.ts`、`projection.ts`、`validation.ts`、`session-message.ts`。

一句话概括：**durable event log 是唯一真相源**：Lead Session 的 `team/*` 事件经 projection 折出
TeamState（成员 / 任务 / 消息），roster 只负责把「身份 + 生命周期」写进该日志，task-graph 与
validation 负责在事件落盘前做不变式校验，session-message 负责判定「消息是否已被持久接受」。

---

## 一、花名册（roster.ts）

### 身份模型
- 一个 Team 由一个 **Lead Agent 的 Session id 作为 TeamId**（`TeamId(root.id)`）；Team 是隐式的，
  没有独立注册表，靠 Lead Session 承载。
- 成员只有两种角色：`lead`（root 本身，伪行 `name: 'lead'`）与 `teammate`（Lead 的 continuable 直接子 Session）。
- `TeamMembership = { root, id, role, name }`，是调用方在 Team 内的身份凭证。

### 解析与识别
- `resolveActiveMember(root, state, rawName)`：按模型可见名找成员；`'lead'` 直接映射回 root.id；
  找不到或 `phase !== 'active'` 抛 `TEAM_MEMBER_NOT_FOUND`。
- `membership(agent)` / `tryMembership(agent)`：
  - 先校验 `ctx.agents.get(agent.id) === agent`（**以 live Agent 实例本身作为权限凭证**，防止拿陈旧/伪造引用）；
  - 有 `parentSession` 且 parent 是 live root：命中 roster 且 phase 为 `active | provisioning` → teammate；
  - 否则用 `subagentDescriptor`（fold Session 后缀里的 subagent descriptor）判定：provider-owned 的普通
    subagent 返回 `undefined`（不授予嵌套 Team 身份），普通 host fork 则自成新 root（role=lead）；
  - 无 parent 的情况同理：有 descriptor 的（teardown 期间短暂存活的 continuation）不算新 root；
  - `tryMembership` 用在生命周期观察者里，**不抛异常**（malformed durable stream 不否决无关的 Agent 生命周期边）。

### 创建（spawn）
- 仅 Lead 可创建（否则 `TEAM_LEAD_REQUIRED`）。
- 名字规则 `MEMBER_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/`：lower-kebab-case、≤64 字符、且不得叫 `'lead'`；
  名字在 Team 内**永不重用**（重名 → `TEAM_MEMBER_NAME_TAKEN`）。
- `description`/`provider` 经 `requiredText` 规范化，provider 上限 200。
- 成员上限 `maxMembers`（`TEAM_MEMBER_LIMIT`）；有 disposal 截止（`lifecycle.disposed` / signal 合并
  `AbortSignal.any([request.signal, lifecycle.signal])`）。
- 流程（两阶段 + 对账）：
  1. `journal.transact` 内做重名/上限检查，`appendAndFlush(root, 'team/member', { version:2, teamId, member })`
     写入 `phase: 'provisioning'` 的成员快照；
  2. `subagents.startContinuable({ childId, provider, label: description, request:{ prompt, parent: root }, signal })`；
  3. `checkpointInitialPrompt`：**必须确认首条 prompt 已持久接受**才允许提交 active —— 先 flush Session、
     在 snapshotEvents 后缀里 `messageAccepted`；若 Session 尚未注册则回读 persisted Session 的后缀判定；
     否则抛 `TEAM_PROVISIONING_CONFLICT`；
  4. `settleProvisioning` 在事务内追加 `phase:'active'` 的终态快照。
- **失败路径不伪造状态**：startContinuable 失败时写 `phase:'failed'` + error，再停掉子 Session；若此时发现
  已被并行对账成 active 则抛 `TEAM_PROVISIONING_CONFLICT`（错误与记录错误同时失败用 `AggregateError` 包裹）。
  注释明确：一旦 continuation 接受首条 prompt，checkpoint 失败时**保留内存中的 active 边**，不发明
  「active -> failed」这种不可能的转换。
- `inFlightCreations` 记录已准入的创建 Promise，供有序 dispose 等待（`pendingCreations()`）。

### 重启对账（recovery）
- `recoverFor(agent)`：Lead 启动时触发 `reconcileProvisioning`。
- 对每个仍 `provisioning` 的成员：**有 live child 就跳过**（创建方持有终态权）；否则回读 persisted Session，
  用 `foldSubagentDescriptor(suffix)` 校验 `mode === 'continuable'`、`provider` 匹配、
  `parentSession === root.id`、且后缀中已有 source.kind==='user' 的初始 prompt 被接受 → 判定 `active`，
  否则 `failed`（带具体 failure 文案）。判定后在事务内**仅当仍是 provisioning** 才追加终态（幂等、不覆盖并发结果）。
- `interrupt`：仅 Lead 可中断，不能中断自己；`ctx.subagents.interrupt(target.id, { kind:'ancestor', agent: caller })`，
  返回中断前的 status（目标不 live 则 `inactive`）。**不清空 pending inbox**。
- `liveChildrenByRoot()`：按 parentSession 把 live 的 roster 子 Agent 按 Lead 分组（用于 teardown）。
- `stopTeammates`：`lifecycle.withTimeout(ctx.subagents.drainContinuableChildren(root, childIds))`。

### 列表（list）
- 输出顺序固定：Lead 伪行在最前，然后按 roster 创建顺序。
- 每行运行时富化：`status`（failed 优先 / provisioning / live.status / inactive）、`model`
  （live 的 model 回退到 root 的 model；未定义则省略字段）、`description/provider/context`、
  `diagnostics`（failed 成员带上 error）。

---

## 二、任务图（task-graph.ts）

- 单一入口 `assertTaskGraphCandidate(current, candidate)`：把候选快照并入当前集合后，**对整张 active 图**做完整校验。
- 三类违规，稳定分类 `TeamTaskGraphViolation = 'missing' | 'duplicate' | 'cycle'`：
  1. **自依赖**：`blockerId === task.id` → `'cycle'`。
  2. **重复阻塞者**：同一 `blockedBy` 列表内重复 → `'duplicate'`。
  3. **缺失/已删阻塞者**：blocker 不存在或 `status === 'deleted'` → `'missing'`。
- `status === 'deleted'` 的任务整体跳过（不参与校验，也不作为有效 blocker）。
- **环检测**：三色 DFS（`visiting` / `visited`），先做自环判定，再遍历所有任务（含被删任务为起点也会被跳过），
  遇到还在 `visiting` 的节点即报 `'cycle'` 并给出环内 id。
- 错误类型 `TeamTaskGraphError`（带 `violation` 字段）供 command 层映射错误码；是 package-private 的。

---

## 三、投影（projection.ts）

- Projection key `'agentTeam'`，`stateVersion: 3`，`init` 由 Session header 的 id 生成
  `emptyTeamState(rootId)`；**只有 Lead Session 会投影出 Team state**（host-only）。
- `TeamState`：`{ id, members, tasks, messages, delivered, nextTaskNumber }`；投影态另带可选 `failure`。

### 事件与 schema
- Team 事件四类：`team/member`、`team/task`、`team/message/queued`、`team/message/delivered`；
  `isTeamEvent` 据此判别。
- 所有 payload 用 **zod `.strict()`** 解码：
  - 公共 selector `teamEventSelectorSchema = { version, teamId }`（`.loose()`）；
  - 当前版本 `version === 2`，否则报「unsupported Agent Teams event version」；
  - `teamId !== state.id` 的事件**静默忽略**（跨 Team 隔离）。
- 成员快照：`id/name/description/provider/context('fresh'|'fork')/phase('provisioning'|'active'|'failed')/error?`。
- 任务快照：`id/revision(正整数)/subject/description/status('pending'|'in_progress'|'completed'|'deleted')/
  ownerId?/blockedBy/writeScopes`；task id 形如 `task-<n>`，数字后缀须为安全整数。
- 消息快照：`id/senderId/senderName/targetId/content: ContentBlock[]`。
- ContentBlock 采用 lazy union：显式校验 5 种 core 变体（text/reasoning/image/tool-call/tool-result），
  插件变体以 `.loose()` + refine（type 不在 core 集合）兜底；image 走 attachment schema
  （mediaType 枚举、宽高正数、bytes 非负）。

### 折迭语义（apply）
- 任何一条事件解码/转换失败 → 记 `state.failure`，**此后所有事件直接短路不再应用**（fail-closed）。
- `team/member`：新成员必须从 `provisioning` 开始；已有成员不得改 `name/provider/context` 等不可变身份字段；
  只允许 `provisioning -> active|failed`；名字被其他 id 重用时报错。
- `team/task`：新建必须 `revision === 1`；更新必须 `revision === prior.revision + 1`（**连续性**）；
  应用前调用 `assertTaskGraphCandidate` 做图校验；对 `task-<n>` 形式维护 `nextTaskNumber`
  （安全整数饱和，不溢出）。
- `team/message/queued`：id 不可重复入队。
- `team/message/delivered`：必须先 queued、targetId 必须一致、**不可重复投递**（`delivered` 列表去重）。
- 投影状态本身也有 zod schema（checkpoint 安全），`failure` 可选保留。

---

## 四、校验（validation.ts）

- `requiredText(value, field, maxLength)`：trim 后非空、长度上限，违反 → `TEAM_INVALID_ARGUMENT`
  （错误文案带字段名与上限）。用于 description、provider 等人类输入。
- `writeScope(value)`：把用户书写的路径前缀规范化为 **workspace-relative slash 前缀**：
  - 反斜杠统一为 `/`；去掉开头 `./`；去掉尾部 `/`；
  - 拒绝：空串、绝对路径（以 `/` 开头）、Windows 盘符（`^[a-z]:`）、以及出现空段 / `.` / `..` 段；
  - 错误码 `TEAM_INVALID_WRITE_SCOPE`。
  - 注释点明语义：**这是路径前缀，不是锁**（no lock semantics）。
- 两个函数面向 roster 与 task command 共享，是「输入归一化」的唯一边界。

---

## 五、消息（session-message.ts）

- 目的：判定一条消息是「已 model-visible」还是「仍 durable pending」，供 provisioning checkpoint 与
  mailbox recovery 共用。
- `pendingInboxMessages(events)`：折迭 Session 后缀里的 `agent/inbox/spliced` 事件，维护两个队列
  `next-turn` / `next-step`，按 `splice(start, removedCount ?? 0, ...inserted)` 语义重建；
  返回两队列拼接（next-turn 在前）的待认领用户消息。
- `messageAccepted(events, predicate)`：`true` ⇔ 后缀中存在 `user/message` 且命中 predicate，
  **或** 当前 inbox 中仍有未被认领的命中项。
  - 关键点：用户消息可能还没作为 `user/message` 落历史，只是躺在 inbox 里 —— 只看历史会误判「未接受」，
    所以要一并折 inbox。
- 该文件不持有状态，是纯函数，只依赖 `SessionEvent` 与 `UserMessage` 类型。
