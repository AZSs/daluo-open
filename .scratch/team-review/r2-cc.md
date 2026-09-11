# claudecode agent-team 参考实现：设计要点

> 读码基线（本轮实读，`read_file` 全量读）：
> - `src/tools/TeamCreateTool/TeamCreateTool.ts`、`prompt.ts`
> - `src/tasks/InProcessTeammateTask/InProcessTeammateTask.tsx`、`types.ts`
> - 追引用补读：`src/tools/SendMessageTool/{SendMessageTool.ts,prompt.ts}`、`src/utils/teammateMailbox.ts`、
>   `src/utils/swarm/{teamHelpers.ts,spawnInProcess.ts,inProcessRunner.ts,teammatePromptAddendum.ts,backends/InProcessBackend.ts,constants.ts}`、
>   `src/utils/teammate.ts`、`src/utils/teammateContext.ts`、`src/utils/tasks.ts`、`src/Task.ts`、`src/utils/attachments.ts`（mailbox 附件段）。
> 引用格式 `文件:行`，行号为本次阅读版本（由 grep 定位）。

一句话结构：claudecode 的 team **不是一个自洽的运行时模块**，而是「TeamCreate/TeamDelete 两个容器工具 + Agent 工具复用为 spawn + 文件 mailbox + 文件 task list」四块拼装，运行态寄托在 React AppState（`tasks`）上。没有事件日志，没有 CAS，没有投影。

---

## 一、成员生命周期

### 1.1 创建分两步，且两步是两个不同工具

| 步骤 | 工具 | 产物 |
|---|---|---|
| 建容器 | `TeamCreate` | team config 文件 + 任务目录 + AppState.teamContext |
| 加成员 | **`Agent` 工具**（`name` + `team_name` 参数） | team file 的 `members[]` 追加 + 一个 backend（pane 或 in-process task） |

`TeamCreate` 只写 **Lead 一个成员**（`members: [{ agentId: leadAgentId, name: TEAM_LEAD_NAME, ..., tmuxPaneId: '' }]`，`TeamCreateTool.ts:157-173`）；teammate 由 `AgentTool.tsx:283-307` 走 `spawnTeammate({name, team_name, use_splitpane: true, ...})` 落库（落点 `spawnMultiAgent.ts:495-520`）。**没有独立的 `spawn_teammate` 工具**——复用 Agent 工具意味着 spawn 与「同步子代理」共用一个 schema，靠 `name`/`team_name` 是否存在来分流。

### 1.2 容器侧不变量

- **一个 Lead 只能带一个 team**：AppState 已有 `teamContext.teamName` 就抛错，提示先 `TeamDelete`（`TeamCreateTool.ts:134-141`）。
- **重名 team 不报错，改名**：`generateUniqueTeamName` 撞名时改生成 word slug（`TeamCreateTool.ts:64-71`）——与 `generateUniqueTeammateName`（撞名加 `-2/-3` 后缀，`spawnMultiAgent.ts:264-294`）是同一种「宁可改名也不失败」的取舍。
- **Team = TaskList = 同名字符串**：`resetTaskList(sanitizeName(teamName))` + `ensureTasksDir` + `setLeaderTeamName`（`TeamCreateTool.ts:185-191`），prompt 里明写 “Teams have a 1:1 correspondence with task lists (Team = TaskList)”（`prompt.ts:24`）。
- **会话级兜底清理**：`registerTeamForSessionCleanup`（`TeamCreateTool.ts:180`）+ `cleanupSessionTeams`（`teamHelpers.ts:576`）在 SIGINT 路径上**先 kill 孤儿 pane 再删目录**，注释说明是 gh-32730「团队目录永久残留」的修复。

### 1.3 Lead 身份是「反向定义」的

`TeamCreateTool.ts:222-227` 的注释是全文件最有信息量的一段：**故意不给 Lead 设 `CLAUDE_CODE_AGENT_ID`**，因为

1. Lead 不是 teammate，`isTeammate()` 必须为 false；
2. Lead 的 ID 是确定性可推导的（`team-lead@teamName`）；
3. 一旦设了，`isTeammate()` 返 true 会**破坏 inbox 轮询**。

即：**「是不是 teammate」由环境态决定，而 Lead 靠「没有环境态」来表达**。身份共三套机制并存（`teammateContext.ts` 文件头注释明列）：env vars（pane 进程）、`dynamicTeamContext`（运行中加入）、`AsyncLocalStorage`（in-process）；`teammate.ts` 的 getter 按这个顺序 fallback（`getAgentId`:88、`getAgentName`:98、`getTeamName`:111）。

### 1.4 spawn 的落盘顺序（与 dsh/daluo 明显不同）

`spawnMultiAgent.ts:495-520`（in-process 分支 `:709-735`）：

1. 生成确定性 `agentId = formatAgentId(sanitizedName, teamName)`（`sanitizeAgentName` 把 `@` 换成 `-`，`teamHelpers.ts:108`）；
2. 分配颜色、建 pane / 注册 task；
3. **team file `members.push(...)`**（tmux 分支 `spawnMultiAgent.ts:495-519`，in-process 分支 `:709-724`）；
4. **最后才 `writeToMailbox(name, {from: TEAM_LEAD_NAME, text: prompt})`** 发初始 prompt。

注释明写 “We spawn without a prompt - initial instructions are sent via mailbox”（`spawnMultiAgent.ts:400`）。**没有「等初始 prompt 确认落盘才置 active」的门禁**：成员加入花名册与它的 prompt 送达是两个独立动作，中间失败会留下「在册但没活儿」的成员。这是 dsh `checkpointInitialPrompt` 要解决的问题，claudecode 未解。

### 1.5 状态模型：持久花名册 / 运行态 task 双层

| 层 | 位置 | 字段 |
|---|---|---|
| 持久花名册 | `~/.claude/teams/{team}/config.json` | `name/agentId/agentType/model/color/planModeRequired/tmuxPaneId/cwd/sessionId/backendType/isActive/mode/subscriptions`（`TeamFile` 定义 `teamHelpers.ts:64-88`） |
| 运行态 | AppState.tasks（`TaskStatus = pending\|running\|completed\|failed\|killed`，`Task.ts:15-21`）+ `InProcessTeammateTaskState` | `isIdle` / `shutdownRequested` / `awaitingPlanApproval` / `permissionMode` / `pendingUserMessages` / `onIdleCallbacks`（`types.ts:22-76`） |

要点：

- **花名册里没有 `phase`**——只有 `isActive`（idle 时 false，`setMemberActive`:`teamHelpers.ts:454`）。`provisioning/active/failed` 这套三态在 claudecode **不存在**；失败信息在 task 的 `status: 'failed'` + `error` 字段。
- **乐观写盘**：`setMemberActive`/`setMemberMode` 都是读-改-写整个 config.json，无锁。并发写会相互覆盖（写 mailbox / task 有 `proper-lockfile`，写 team file 没有）。

### 1.6 idle 是正常态，且 idle 时**自动拉活**

每轮结束不是退出，而是：`isIdle = true` → 发 `idle_notification` 给 Lead（`inProcessRunner.ts:1317-1349`，`sendIdleNotification`:569；payload `{type:'idle_notification', idleReason:'available'|'interrupted'|'failed', summary}`，`teammateMailbox.ts:381-408`）→ 回到 `waitForNextPromptOrShutdown` 轮询（`inProcessRunner.ts:689`）。轮询每 500ms 做三件事，且**有明确优先级**（`inProcessRunner.ts`）：

1. `pendingUserMessages`（UI 侧边看 transcript 时注入的消息）；
2. mailbox：**shutdown_request 最先**（扫全部 unread 找 shutdown，`markMessageAsReadByIndex` 跳过前置未读，防被 peer 闲聊饿死）→ **team-lead 消息优先于 peer** → 其余 FIFO；
3. **`tryClaimNextTask`**（`:624`）：任务板里挑一个 `pending && 无 owner && 未被阻塞` 的任务，`claimTask` + 置 `in_progress`，**直接格式化成 prompt 自己开工**。

第 3 条是 claudecode 独有的一步：**idle 成员会自己去共享任务板拉活**——`prompt.ts:93-101` 也把它写成规范（“Check TaskList periodically, especially after completing each task… Claim unassigned, unblocked tasks… Prefer tasks in ID order”）。dsh/daluo 都只把 ready 当作「可否 claim」，不自动启动。

### 1.7 关停是两段式协商，不是 kill

- 正常：Lead 发结构化 `shutdown_request`（`prompt.ts:45`）→ teammate 的轮询把它**交给模型自己决定**（`inProcessRunner.ts:1369`）→ 模型调 `SendMessage` 回 `shutdown_response{approve}`（`SendMessageTool.ts:46-65`）。
- approve 后（`handleShutdownApproval`，`SendMessageTool.ts:305-399`）：in-process 直接 `task.abortController.abort()`；pane backend 走 `gracefulShutdown` 让进程自己退。
- reject 回 `shutdown_rejected{reason}`，teammate 继续干活（`:401-432`）。
- 强制路径：`InProcessBackend.kill`（`InProcessBackend.ts:261-296`）→ `killInProcessTeammate`（`spawnInProcess.ts:227-322`）：abort → 置 `killed` → 调 `onIdleCallbacks`（唤醒等待者）→ 从 `teamContext.teammates` 与 team file 移除 → `evictTaskOutput` / SDK bookend。
- `requestTeammateShutdown`（`InProcessTeammateTask.tsx:35-48`）只设 `shutdownRequested` 标志，语义是「请退」而非「已退」；`terminate` 前会先查该标志避免重发（`InProcessBackend.terminate` `:192-230`，检查点 `:218`）。

### 1.8 防嵌套：运行期拒绝，不是结构性

`AgentTool.tsx:267-279`：`isTeammate() && teamName && name` → 抛 “Teammates cannot spawn other teammates — the team roster is flat”；`isInProcessTeammate() && run_in_background` → 抛“不能起后台代理”。两道都在**工具调用后**触发，`Agent` 工具本身对 teammate 依然可见（prompt 里用文字告知参数不可用，`AgentTool/prompt.ts:279-282`）。

---

## 二、工具面

### 2.1 清单与职责

| 工具 | 落点 | 职责 |
|---|---|---|
| `TeamCreate` | `TeamCreateTool.ts` | 建容器（config + tasks 目录 + teamContext） |
| `TeamDelete` | `TeamDeleteTool.ts` | 删目录/worktree + 清 teamContext 与 **inbox** |
| `Agent`（带 name/team_name） | `AgentTool.tsx:283` | **spawn 成员**（pane 或 in-process） |
| `SendMessage` | `SendMessageTool.ts` | 文本/广播/**结构化协议**三合一 |
| `TaskCreate/TaskList/TaskGet/TaskUpdate` | `tools/Task*Tool/` | 共享任务板 CRUD（文件） |
| `ListPeers` | 仅 `feature('UDS_INBOX')` | 跨会话目标发现 |
| `ExitPlanMode` | teammate 可用（`agentToolUtils.ts:86`） | plan 审批流出口 |

工具启用条件统一是 `isEnabled() = isAgentSwarmsEnabled()`（`TeamCreateTool.ts:88`、`SendMessageTool.ts:535`）——**一个全局开关，不随深度/角色收窄**。teammate 与 Lead 拿到的是同一套。

该开关（`agentSwarmsEnabled.ts`）是「ant 内建恒开 / 外部需 env 或 `--agent-teams` + GrowthBook killswitch」；而 **mailbox 附件注入还多一道 `process.env.USER_TYPE !== 'ant'` 直接返回空**（`attachments.ts:3537-3542`）。即外部构建即使打开工具，Lead 侧的自动收件也可能不生效——两个门的粒度不一致。

### 2.2 SendMessage 是全系统唯一的控制通道

入参（`SendMessageTool.ts:67-86`）：

```
to: string      // teammate 名 | "*" 广播 | "uds:<sock>" | "bridge:<session>"
summary: string // 5-10 词 UI 预览；message 为 string 时必填（validateInput:669-673）
message: string | { type: 'shutdown_request' | 'shutdown_response' | 'plan_approval_response', ... }
```

- 结构化消息是 `z.discriminatedUnion('type', ...)`（`:46-65`），只三种；其余协议消息（permission_request/response、sandbox_permission_*、mode_set_request、team_permission_update、plan_approval_request、shutdown_approved/rejected）**不在入参 schema 里，由系统内部直接 `writeToMailbox` 写 JSON**（`teammateMailbox.ts:831-868` 的 `sendShutdownRequestToMailbox` 即此路径）。
- 校验（`validateInput:604-742`）：非空、`to` 不许含 `@`（“there is only one team per session”）、string 必带 summary、结构化不许广播、`shutdown_response` 只能是发给 `team-lead`、bridge 目标必须真连上。**没有任何成员身份/授权校验**。
- `checkPermissions`（`:585-602`）：只有跨机器 `bridge:` 目标返回 `ask`，其余 `allow`。**消息发送不检查 caller 是不是成员、target 存不存在**。
- 返回值是四态联合 `MessageOutput | BroadcastOutput | RequestOutput | ResponseOutput`，失败也是 `{success:false, message}`（如 `:751-757` bridge 断连）——**错误不抛异常、无错误码**。
- `isReadOnly(input)` 定义为「message 是 string」（`:539-541`）——纯文本消息读起来无副作用，结构化消息不算。

### 2.3 授权散落在运行态，没有统一收口

- spawn 授权：`AgentTool.tsx:272` 的 `isTeammate()` 检查。
- plan 审批授权：`handlePlanApproval` 显式 `if (!isTeamLead(appState.teamContext)) throw`（`SendMessageTool.ts:434-441`），并继承 Lead 的 permission mode（Lead 在 plan 则给 default，`:443-445`）。
- 消息/任务授权：**无**。任务认领靠文件锁 + owner 字段，不校验「你是不是团队成员」。

与 dsh（`roster.tryMembership` 用 live Agent 对象同一性）对比：claudecode 的授权是**若干零散的布尔检查**，没有 roster 单一授权面。

### 2.4 任务工具：文件 + 高水位 id + 文件锁，无 CAS

`Task`（`tasks.ts:76-89`）：`{id, subject, description, activeForm?, owner?, status: pending|in_progress|completed, blocks[], blockedBy[], metadata?}`。

- **id 单调不回收**：`.highwatermark` 文件存历史最大 id，`createTask`/`deleteTask` 都推进它（`tasks.ts:114-135, 284, 399-407`）。`resetTaskList` 也会先把当前最高 id 存进 HWM 再删文件（`tasks.ts:147-166`）——这正是 dsh `nextTaskNumber` 的同类设计，且与 daluo `tasks.length + 1` 的坑直接对应。
- **并发靠 `proper-lockfile`**（`tasks.ts:43-52`，retries=30，注释按「10 个并发 agent」估算预算）；`claimTask`（`:541-614`）在锁内做 `already_claimed` / `already_resolved` / blockedBy 未完成 三项检查。`claimTaskWithBusyCheck` 用**列表级锁**防「同一 agent 抢两个任务」的 TOCTOU（`:618+`）。
- **无 `revision` 字段、无 `expectedRevision`**——没有 CAS。并发安全完全由锁保证，跨进程亦然（同一台机器）。
- `owner` 存 **agent ID**（`name@team`），不是名字（`tasks.ts:80` 注释 `// agent ID`）。与 dsh `ownerId: SessionId`、daluo `ownerName` 三者各不相同。
- 有 `blocks`（反向边）便于 UI/清理；`unassignTeammateTasks` 在成员死亡时回收其任务（`tasks.ts:818`，被 `useInboxPoller.ts:735`、`attachments.ts:3728`、`print.ts:2572` 三处调用）。

### 2.5 模型面提示

- `TeamCreateTool/prompt.ts` 七节：When to Use（含“when in doubt… prefer spawning a team”）、**Choosing Agent Types**（只读 agent 不能派实现活；自定义 agent 在 `.claude/agents/`）、Team Workflow 7 步、Task Ownership、**Automatic Message Delivery**（“Messages are delivered automatically. You do NOT need to manually check your inbox”）、**Teammate Idle State**（idle 正常、可被唤醒、不要当错误、peer DM 摘要）、Discovering Team Members（让模型去 Read `config.json`）、Task List Coordination。
- teammate 另有 `TEAMMATE_SYSTEM_PROMPT_ADDENDUM`（`teammatePromptAddendum.ts`）：**“Just writing a response in text is not visible to others - you MUST use the SendMessage tool.”**——与 daluo `read_messages` 工具描述的「消息只写不读等于没收到」是同一个坑的两端。
- 广播在 prompt 里被标注为“expensive (linear in team size)”，与 `handleBroadcast` 逐个 `writeToMailbox` 的实现一致（`SendMessageTool.ts:191+`）。

---

## 三、消息投递

### 3.1 存储与写入

- 路径：`~/.claude/teams/{team}/inboxes/{agentName}.json`（`teammateMailbox.ts:56-68`），**按名字索引，不按 id**。
- 记录：`{from, text, timestamp, read: boolean, color?, summary?}`（`:44-52`）。
- 写：`writeToMailbox`（`:134-197`）——先 `wx` 创建空文件（不存在时）→ `proper-lockfile.lock`（10 次退避）→ **锁内重读整个数组、push、整体重写**。读-改-写全量，无 append，无 per-message 文件。
- 标已读：`markMessageAsReadByIndex`（`:201-275`）、`markMessagesAsRead`（`:279-345`）、`markMessagesAsReadByPredicate`（`:1101+`），均加同一把锁。
- 无容量/长度上限（对比 dsh `maxPendingMessagesPerMember=64`、`maxMessageBytes=65536`）。

### 3.2 三条投递路径

| 收件方 | 机制 | 触发 |
|---|---|---|
| pane teammate（独立进程） | `useInboxPoller` 轮询 → 投成 attachment | 轮询间隔 |
| in-process teammate | `waitForNextPromptOrShutdown` 500ms 轮询 mailbox（`inProcessRunner.ts:689-870`） | 每轮结束进 idle 后 |
| Lead | `getTeammateMailboxAttachments`（`attachments.ts:3533+`）+ `appState.inbox` | 每轮 attachment 装配；`appState.inbox` 由 poller 中途塞入，实现 **mid-turn 注入** |

关键细节：

- **in-process teammate 不看 AppState.inbox**：注释明写文件 mailbox 与 AppState.inbox 会“self-echo”（广播把自己发给 lead 的消息也带回来），故 in-process 走**排他的文件 mailbox**（`attachments.ts:3596-3610`）。
- **结构化协议消息必须留给 poller**：attachment 生成前用 `isStructuredProtocolMessage`（`teammateMailbox.ts:1073-1099`）过滤掉 permission/shutdown/plan/mode 等 10 类，否则「attachment 先读并标已读 → 协议消息被当普通文本喂给模型 → UI 处理器收不到」。过滤清单本身就是这份协议的全集。
- **同一条消息的双读去重**：attachment 会把「文件 mailbox」与「AppState.inbox」两个来源按 `from+timestamp+text 前缀` 去重（`attachments.ts:3615-3621` 注释），因为 poller 竞争标已读可能导致重复投递。

### 3.3 消息形态

- 投进对话时包成 XML：`<teammate-message teammate_id="from" color=... summary=...>text</teammate-message>`（`teammateMailbox.ts:373-393`、`inProcessRunner.ts:457-469`；标签名 `constants/xml.ts:52`）。
- 单独的「to」不回显（发起方自己可见），`summary` 只作 UI 预览。
- Lead 侧渲染时 `getLastPeerDmSummary` 会扫最后一条 assistant 消息里的 SendMessage tool_use，抽成 `[to X] summary` 附进 idle 通知（`teammateMailbox.ts:1149-1190`）——**让 Lead 不必读全文就能看见 peer 之间的往来**。

### 3.4 投递保证的边界（与 dsh 的分水岭）

claudecode 的 `send` 语义是 **写进目标 inbox 文件即成功**（返回 `Message sent to ${recipient}'s inbox`，`SendMessageTool.ts:172-180`）。没有：

- 没有 `queued`/`delivered` 双事件；
- 没有 messageId（消息在数组里按 index 标已读）；
- 没有「目标会话里能读回才算投递」的确认（dsh `checkpointDelivered` + `TeamMessageSource`）；
- 没有崩溃后 `queued - delivered` 重放。

代价由轮询 + 文件锁 + 已读位补齐：**投递是「至少一次尝试」**，重复由附件层去重兜。这是它能不引入日志/事件系统就成立的原因，也是它与 dsh 最大的结构性分歧。

---

## 四、与 dsh 的取舍差异

### 4.1 一句话对比

| | claudecode | dsh | daluo |
|---|---|---|---|
| 真相载体 | **文件**（config.json / inboxes / tasks）+ AppState 运行态 | Root Session **事件日志** | Root Session 事件日志（取 dsh） |
| 成员身份 | **名字**（+ 确定性 `name@team`） | live `Agent` 对象同一性 | 名字（取 cc） |
| 成员状态 | 花名册无 phase；task status + `isIdle` | `phase` 三态 + live status | `phase` 三态 |
| 消息 | 文件 inbox，写成功即送达 | `queued`/`delivered` 双事件 + 目标可读回 | 仅落日志（无投递） |
| 任务并发 | 文件锁（`proper-lockfile`） | `revision` CAS + 单事务 | `revision` CAS（取 dsh） |
| 任务 id | `.highwatermark` 单调 | `nextTaskNumber` 投影单调 | `tasks.length + 1` ⚠️ |
| 防嵌套 | 运行期 throw | roster membership | **工具不注册**（结构性） |
| 架构成本 | 高（pane/UI/三套身份机制） | 中（journal/投影/invariant） | 低（纯 service） |

### 4.2 值得 daluo 直接吸收的三条

1. **`.highwatermark` 的意图**（`tasks.ts:91-135`）：id 单调不回收是**删任务也不复用**的显式设计；daluo `createTask` 用 `tasks.length + 1` 会在「删中间任务后新建」时撞 id。dsh 的 `nextTaskNumber` 与 cc 的 HWM 是同一结论的两种实现——**两家独立收敛，daluo 的写法是少数派**。
2. **idle 成员自动认领任务板**（`inProcessRunner.ts:624-668`）：这是「主动认领」哲学能自动跑起来的关键闭环。daluo 当前 idle 成员没有任何唤醒/拉活机制（`wait_agent`/`interrupt` 已列下一期），`team_task_list` 得靠模型自觉调用。若要做「常驻成员」，这一条是必需件。
3. **「plain text 不可见」必须显式写进 teammate 的系统提示**（`teammatePromptAddendum.ts`）+ **idle 不是错误**要专门一节讲（`prompt.ts:65-73`）。daluo 的 `read_messages` 描述只覆盖了「要读」，没覆盖「要写」。

### 4.3 明确不该抄的

- **文件作为真相载体**：cc 的 `config.json`/`inboxes`/`tasks` 三处独立写盘 + 读-改-写 + 无锁（team file 侧）是 daluo 原则①明令禁止的「日志外另存真相」。daluo 取 dsh 的事件日志是对的。
- **spawn 与初始 prompt 解耦**（`spawnMultiAgent.ts:400`）：cc 不做落盘确认，成员可能「在册但没收到活」。daluo 的 `verifyPromptPersisted` 门禁（对照 dsh `checkpointInitialPrompt`）更强，不要为了对齐 cc 而放宽。
- **名字可回收**：cc 的 `removeMemberByAgentId`（`teamHelpers.ts:326-355`）在 kill 时把成员从 config 删掉，名字随即可被再占；dsh/daluo 的「failed 永久占名」避免历史消息/任务 owner 失指。cc 因为 `owner` 存 agentId 而非名字，才敢回收——**daluo 用名字寻址（`senderName`/`targetName`/`ownerName`），不能回收**。
- **三套身份机制**：env var / dynamicTeamContext / AsyncLocalStorage 并存是历史包袱（`teammateContext.ts` 头部注释自陈），daluo 只需一个运行态 caller 即可。

### 4.4 cc 有而 dsh 没有的一条：可视化与进程形态

`tmuxPaneId` / `color` / backendType / spinnerVerb / `getRunningTeammatesSorted`（`InProcessTeammateTask.tsx:123-130`，注释说明排序被三处 UI 共用）/ `TEAMMATE_MESSAGES_UI_CAP = 50`（`types.ts:101`，注释附 2026-03-20 BQ 分析：单 agent 500+ 轮约 20MB RSS，swarm 峰值 36.8GB，故 UI 镜像数组截断）——这些都是「pane 或全屏 TUI」形态的产物。daluo 是 headless service，**这些字段与常量不应被移植**；但 `TEAMMATE_MESSAGES_UI_CAP` 的教训（会话历史的第二份拷贝是内存主开销）在 peer 会话落盘策略上仍有参考价值。

### 4.5 结论性判断（供 review）

claudecode 与 dsh 解决的是**两个不同问题**：cc 解决「一个 TUI 里同时看见并调度多个 Claude 进程」——所以它的核心资产是 pane/backend/UI/inbox 轮询；dsh 解决「多 agent 协作的状态必须与 Session 日志同源」——所以它的核心资产是 journal/投影/CAS/投递对账。

daluo 的 `spec/agent-team.md` 已明确站在 dsh 一侧（事件日志 + CAS + 深度闸），且 cc 的多数机制（pane、颜色、附件轮询）与 headless 定位无关。**cc 对 daluo 的真正价值集中在三点**：HWM 单调 id、「idle 自动认领」的闭环、以及「文本不可见 / idle 正常」这类提示词层面的实战教训。
