# claudecode Team 参考实现（r2）设计要点

> 读码基线（2026-09-11）：
> - `src/tools/TeamCreateTool/{TeamCreateTool.ts,prompt.ts}`（逐字读）
> - `src/tasks/InProcessTeammateTask/{InProcessTeammateTask.tsx,types.ts}`（逐字读）
> - 为把「工具面 / 消息投递」落到证据，旁读 `src/tools/SendMessageTool/{SendMessageTool.ts,prompt.ts}`、`src/utils/teammateMailbox.ts`、`src/utils/swarm/{spawnInProcess.ts,inProcessRunner.ts,teamHelpers.ts,backends/InProcessBackend.ts}`、`src/tools/TeamDeleteTool/TeamDeleteTool.ts`、`src/hooks/{useInboxPoller.ts,useMailboxBridge.ts}`、`src/utils/attachments.ts`、`src/tools/AgentTool/AgentTool.tsx`
> - dsh 侧结论引自本次同批读码产出 `ref-dsh.md`（每条带 `文件:行`，代表 dsh 源码，非本文件重读）。
> 引用格式 `文件:行`。

---

## 一、成员生命周期

### 1.1 建队：显式工具 + 独立 Team 文件

- `TeamCreate` 是模型可调工具，入参 `{team_name, description?, agent_type?}`（`TeamCreateTool.ts:32-46`）；`isEnabled()` 受 `isAgentSwarmsEnabled()` 开关（`TeamCreateTool.ts:104-106`）。
- **一个 Lead 只能带一个队**：`call()` 先查 `appState.teamContext?.teamName`，已有则直接抛错，要求先 `TeamDelete`（`TeamCreateTool.ts:150-158`）。
- **重名不失败，改派生新名**：`generateUniqueTeamName` 若 `readTeamFile(name)` 命中就退化为 `generateWordSlug()`（`TeamCreateTool.ts:53-62,161`）——与 dsh「重名在事务内拒绝」相反，这里选择静默改名。
- 建队同时落三样东西（`TeamCreateTool.ts:167-200`）：
  1. team file `~/.claude/teams/{name}/config.json`（`getTeamFilePath`）；
  2. task 目录 `~/.claude/tasks/{sanitizeName(name)}/`——**先 `resetTaskList` 再 `ensureTasksDir`**，保证编号从 1 起；
  3. `setLeaderTeamName(...)`，否则 Lead 的 `getTaskListId()` 会落到 `sessionId`，与 tmux/iTerm2 teammate 期望的目录不一致（注释明写这是踩过的坑，`TeamCreateTool.ts:191-196`）。
- `registerTeamForSessionCleanup(finalTeamName)`：**session 结束兜底清理**，注释指向 gh-32730——此前不用 `TeamDelete` 的队会永久留在磁盘（`TeamCreateTool.ts:178-180`）。
- **Team = Project = TaskList** 是硬等式（`prompt.ts`：「Teams have a 1:1 correspondence with task lists」）。
- 分析事件 `tengu_team_created` 记录 `teammate_count: 1`、`teammate_mode`（`TeamCreateTool.ts:216-226`）。

### 1.2 Lead 是「成员行」，但刻意不是 teammate

- `TeamFile.members[0]` 插 Lead 行：`agentId = formatAgentId('team-lead', teamName)`（确定性派生），携 `leadModel`（从 `appState.mainLoopModelForSession ?? mainLoopModel ?? getDefaultMainLoopModel()` 解析）、`cwd`、`subscriptions: []`（`TeamCreateTool.ts:163-180`）。
- **刻意不设 `CLAUDE_CODE_AGENT_ID`**（`TeamCreateTool.ts:229-236`），三条理由原文：
  1. `isTeammate()` 对 Lead 应为 false；
  2. Lead 的 ID 确定性可派生，无需存 env；
  3. 设了会让 `isTeammate()` 变 true，**破坏 inbox polling**。
- AppState 侧 `teamContext = {teamName, teamFilePath, leadAgentId, teammates: {[leadAgentId]: {...}}}`（`TeamCreateTool.ts:202-214`）；颜色走 `assignTeammateColor(agentId)`。

### 1.3 成员 spawn 不走 TeamCreate，走 Agent 工具

- teammate 由 Agent 工具带 `name` + `team_name` 参数创建（`AgentTool.tsx:94-96`）；`team_name` 缺省取 `appState.teamContext?.teamName`（`AgentTool.tsx:1396`）。
- **扁平花名册是运行期拒绝**：`if (isTeammate() && teamName && name) throw 'Teammates cannot spawn other teammates — the team roster is flat.'`（`AgentTool.tsx:272-273`）；另禁 in-process teammate 起后台 agent（`AgentTool.tsx:275-279,362`）。
- 进程内成员的落地（`spawnInProcess.ts`）：
  - `agentId = formatAgentId(name, teamName)`（`name@team`），`taskId = generateTaskId('in_process_teammate')`（`spawnInProcess.ts:96-97`）；
  - **独立 AbortController**，注释：成员不应因 Lead 的 query 被打断而一起死（`spawnInProcess.ts:105-107`）；
  - `TeammateIdentity` 以**纯数据**存进 AppState，运行时隔离靠 AsyncLocalStorage 的另一份 `TeammateContext`（`types.ts:13-21` 注释「TeammateContext is for AsyncLocalStorage; this is for AppState persistence」）；
  - 初始态 `status:'running' / isIdle:false / shutdownRequested:false / awaitingPlanApproval:false / pendingUserMessages:[] / messages:[]`，并注册 `registerCleanup`（abort）与 `registerTask`（`spawnInProcess.ts:143-186`）；
  - 该文件只负责「创建 + 注册」，真正执行 loop 在 `inProcessRunner`（`spawnInProcess.ts:14-19` 注释）。

### 1.4 状态机：running / idle / killed，且 idle 是常态

`InProcessTeammateTaskState`（`types.ts:22-78`）关键字段（含注释口径）：

| 字段 | 语义 |
|---|---|
| `status` | 任务状态（running / killed / …，terminal 由 `isTerminalTaskStatus` 判） |
| `isIdle` | **等活**的常态位，注释明写「idle (waiting for work) or active (processing)」 |
| `shutdownRequested` | 关闭请求已发，防重复（`InProcessTeammateTask.tsx:35-49` 幂等） |
| `abortController` | 杀**整个**成员，仅运行时，不落盘 |
| `currentWorkAbortController` | 只中止**当前 turn**，不杀成员（`types.ts:36-37`） |
| `awaitingPlanApproval` / `permissionMode` | plan 审批流与独立权限模式 |
| `pendingUserMessages` | UI 输入注入队列，等 loop 消费 |
| `messages?: Message[]` | **仅 UI zoomed view** 的历史镜像，与 mailbox 分离（`types.ts:52-53`） |
| `onIdleCallbacks` | 变 idle 时通知等待者（给 Lead 免轮询），仅运行时 |

- 历史镜像有硬上限：`TEAMMATE_MESSAGES_UI_CAP = 50`，`appendCappedMessage` 丢最旧（`types.ts:88-119`）。**理由有量化注释**：BQ 分析显示 500+ turn 会话每 agent ~20MB RSS、并发 burst 每 agent ~125MB；whale session 2 分钟起 292 个 agent、达 36.8GB，主因就是这个数组复制了每条的完整副本（`types.ts:84-99`）。
- 收消息（`injectUserMessageToTeammate`）只在 **terminal 状态**才丢，running/idle 都接受（`InProcessTeammateTask.tsx:68-90`）；`appendTeammateMessage` 则只在 running 时追加（`InProcessTeammateTask.tsx:51-66`）。
- 查询口径：`findTeammateTaskByAgentId` **优先 running**（防同 agentId 的旧 killed task 残留），其余留首个做 fallback（`InProcessTeammateTask.tsx:92-111`）；`getRunningTeammatesSorted` 按 `agentName` 排序，注释强调 spinner tree / footer 选择器 / 导航三处必须共用同一排序（被选中 index 映射进该数组，`InProcessTeammateTask.tsx:123-129`）。

### 1.5 结束：优雅 handshake 优先，硬杀兜底

- `kill(taskId)` → `killInProcessTeammate`（`InProcessTeammateTask.tsx:24-31`）：
  - 非 running 直接返回；否则 `abortController.abort()` + `unregisterCleanup()` + 触发 `onIdleCallbacks`；
  - 状态置 `killed`、清 `pendingUserMessages` / `inProgressToolUseIDs` / 各 controller，`messages` **只保留最后一条**；
  - 从 `teamContext.teammates` 与 team file（`removeMemberByAgentId`）双双移除；
  - `emitTaskTerminatedSdk(taskId,'stopped',...)` + `evictTerminalTask` 延时清 UI（`spawnInProcess.ts:246-303`）。
- `requestTeammateShutdown`：仅 running 且未请求过时置位（幂等，`InProcessTeammateTask.tsx:35-49`）。
- 协议侧是**四段 handshake**（`SendMessageTool.ts:46-62`）：`shutdown_request` → `shutdown_response {approve:true}` 由成员发回 team-lead；approve 时 in-process 走 `task.abortController.abort()`（`SendMessageTool.ts:344-372`），非 in-process 兜底 `gracefulShutdown`。
- `TeamDelete` **拒绝有活跃成员时清理**：`nonLeadMembers.filter(m => m.isActive !== false)` 非空即返回 `success:false` 并提示先 requestShutdown（`TeamDeleteTool.ts:90-108`）；通过后清目录、清颜色、清 leader team name、清 `teamContext`/`inbox`（`TeamDeleteTool.ts:110-140`）。

---

## 二、工具面

模型可见的团队相关工具（实读范围内）：

| 工具 | 载体 | 关键约束 |
|---|---|---|
| `TeamCreate` | 独立工具 | `shouldDefer: true`；`team_name` 必填非空（`TeamCreateTool.ts:108-117`）；一 Lead 一队；重名自动改名 |
| Agent 工具（带 `name`/`team_name`/`mode`） | 复用既有 Agent 工具 | 唯一 spawn 入口；teammate 不可再 spawn；`team_name` 缺省取 teamContext（`AgentTool.tsx:94-96,272-279,1396`） |
| `SendMessage` | 独立工具 | `to` = 成员名 / `"*"` 广播（feature 下还有 `uds:`/`bridge:`）；`message` = string 或结构化 union |
| `TeamDelete` | 独立工具 | 空入参；活跃成员存在则拒绝 |
| Task 四件套（`TaskCreate/List/Update/Get`） | 团队级任务板 | `prompt.ts` 指明 Team 与 task list 1:1，Task 工具自动用队内 task list |

### 2.1 SendMessage 的入参契约

- `to: z.string()`：名字、`"*"`、或（`UDS_INBOX` feature）`uds:<socket>` / `bridge:<session-id>`（`SendMessageTool.ts:69-75`）。
- `summary: z.string().optional()`，但 **string 消息必填**（校验在 `validateInput`，`SendMessageTool.ts:582-591`）。
- `message: z.union([string, StructuredMessage])`，结构化 union 三分支：`shutdown_request` / `shutdown_response{request_id,approve,reason?}` / `plan_approval_response{request_id,approve,feedback?}`（`SendMessageTool.ts:46-62,82-85`）。
- 校验规则（`SendMessageTool.ts:527-635`）：
  - `to` 空 → 拒；`to` 含 `@` → 拒，理由「there is only one team per session」；
  - 结构化消息**不可广播**；
  - `shutdown_response` 必须发给 `team-lead`；reject 必须带 `reason`；
  - `bridge:` 跨机投递走 `checkPermissions` 的 `safetyCheck`，`classifierApprovable: false`——注释明确「跨机 prompt injection 必须 bypass-immune」（`SendMessageTool.ts:493-511`）。
- `isReadOnly = typeof message === 'string'`（`SendMessageTool.ts:449-451`）：发纯文本不打断只读语义，结构化协议消息则不是。
- `backfillObservableInput` 把入参规范化成 `{type, recipient, content}` 便于 UI/分类器（`SendMessageTool.ts:453-484`）。

### 2.2 call() 的路由顺序（投递前的分派）

按代码顺序（`SendMessageTool.ts:640-960`）：

1. `bridge:` / `uds:` 跨 session 直投（feature 门控；bridge 在 `call` 里**二次**检查连接，防审批等待期间断连后用 `from="unknown"` 发出）；
2. **本进程 subagent 按名/agentId 命中**：running → `queuePendingMessage(agentId, ...)`（下一个 tool round 投递）；stopped → `resumeAgentBackground` 续跑；task 被 evict → 从磁盘 transcript resume；
3. 纯文本：`"*"` → `handleBroadcast`（遍历 teamFile.members 逐一 `writeToMailbox`，跳过自己；`SendMessageTool.ts:181-236`），否则 `handleMessage`；
4. 结构化消息 → shutdown / plan 审批 4 个 handler。

**注意工具只做「分发」**：真正落盘/投递全在 `writeToMailbox`，工具层不含队列语义。

### 2.3 prompt 层的产品姿态

`TeamCreateTool/prompt.ts` 是行为规约的主要载体：

- **默认鼓励组队**：「When in doubt about whether a task warrants a team, prefer spawning a team.」
- 选 `subagent_type` 的判据（只读 agent 不可派实现活；通用 agent 才能改文件；`.claude/agents/` 自定义型要看描述）。
- 七步 workflow：建队 → TaskCreate → Agent spawn（带 `team_name`+`name`）→ TaskUpdate 指派 owner → 成员做活并 complete → 成员**每 turn 后自动 idle** → 任务完成后用 `SendMessage {type:"shutdown_request"}` 优雅关队。
- 「Idle 不是错误，要耐心」被反复强调；`SendMessageTool/prompt.ts` 同步强调「你的纯文本输出对其他 agent 不可见，必须调工具」。
- 花名册发现的**真相是 Team 文件**：让模型 `Read ~/.claude/teams/{team}/config.json` 的 `members[].name`；所有寻址一律用 name，明确「never by UUID」（`prompt.ts`「Discovering Team Members」节）。
- 任务板协作要求成员每个任务完成后 `TaskList` 复查、按 ID 升序认领、认领用 `TaskUpdate` 设 `owner`（`prompt.ts`「Task List Coordination」节）。

### 2.4 错误语义

- 用户可修正的入参问题走 `validateInput` 返回 `{result:false, message, errorCode:9}`，不抛（`TeamCreateTool.ts:108-117`、`SendMessageTool.ts:527-635`）。
- 业务性失败返回 `success:false` 而非抛（`TeamDeleteTool.ts:99-108`）。
- 真异常（如「Already leading team」）才 `throw`（`TeamCreateTool.ts:150-158`）。

---

## 三、消息投递

### 3.1 载体：按名的文件 mailbox + 文件锁

- 路径 `~/.claude/teams/{team}/inboxes/{agent_name}.json`，**按 agent 名分文件**（`teammateMailbox.ts:1-8,52-66`）。
- 消息形态 `TeammateMessage = {from, text, timestamp, read, color?, summary?}`（`teammateMailbox.ts:47-55`）。
- 写入 `writeToMailbox`（`teammateMailbox.ts:134-200`）：
  - 先 `mkdir -p` inbox 目录；用 `flag:'wx'` 尝试建空 `[]`（已存在忽略 EEXIST）——注释：proper-lockfile 要求文件先存在（`teammateMailbox.ts:150-166`）；
  - `lockfile.lock(inboxPath, {lockfilePath: inboxPath+'.lock', retries:{retries:10, minTimeout:5, maxTimeout:100}})`——注释解释：sync 锁会阻塞 event loop，async 锁必须显式 retry 才能得到等价串行语义（`teammateMailbox.ts:38-46`）；
  - **锁内重读 → push → 整体覆写**（read-modify-write，`teammateMailbox.ts:173-190`）。
- 读/确认：`readMailbox`（ENOENT → `[]`）、`readUnreadMessages`、`markMessageAsReadByIndex`、`markMessagesAsRead`、`markMessagesAsReadByPredicate`、`clearMailbox`——**全部走同一把文件锁**（`teammateMailbox.ts:78-132,202-360`）。

### 3.2 协议消息 = 塞进 `text` 的 JSON，靠 parser 分流

- 结构化协议没有独立信封字段，而是 `text` 里放 JSON，用 `isShutdownRequest` / `isPlanApprovalRequest` / `isShutdownApproved` / `isPermissionRequest` / `isPermissionResponse` / `isSandboxPermissionRequest` / `isTeamPermissionUpdate` / `isModeSetRequest` 等解析器判别（`teammateMailbox.ts:600-900`）。
- 与之对应的**丢弃清单** `isStructuredProtocolMessage`（`teammateMailbox.ts:860-890`）列出 10 种 `type`；用途见 3.4 的竞态说明。
- 其他语义消息：`idle_notification`、`task_assignment`、`team_permission_update`、`mode_set_request`。

### 3.3 送达路径（谁消费 mailbox）

| 角色 | 消费方式 | 证据 |
|---|---|---|
| Lead / 进程型 teammate | `useInboxPoller`，`INBOX_POLL_INTERVAL_MS = 1000`，轮询到新消息后作为**新一轮 turn** 提交（`onSubmitMessage`） | `useInboxPoller.ts:37-42,106,120+` |
| in-process teammate | **不走 poller**：共享 React context/AppState 会串消息（`useInboxPoller.ts:78-88`）。改由 `waitForNextPromptOrShutdown` 自轮询：`POLL_INTERVAL_MS = 500`，先查 `pendingUserMessages`（UI 注入优先），再查 mailbox | `useInboxPoller.ts:78-88`；`inProcessRunner.ts:695-745` |
| Lead 读自己 inbox | 同一 poller（Lead 名从 `teamContext.teammates[leadAgentId].name` 取） | `useInboxPoller.ts:89-96` |
| 发送方写 | `InProcessBackend.sendMessage` 解析 `name@team` 后写文件 mailbox——注释「All teammates use file-based mailboxes for simplicity」，即 in-process 也不走近路 | `InProcessBackend.ts:145-180` |

- **shutdown 优先级**：成员 poll 时先扫全部未读找 shutdown request，再处理普通消息，注释理由是防 peer 消息洪水把 shutdown 饿死（`inProcessRunner.ts:755-775`）。
- **mid-turn 投递**：`appState.inbox` 里的消息在 turn 中作为 attachment 注入（`attachments.ts:3520-3540`）；`getTeammateMailboxAttachments` 注释明确「Messages from AppState.inbox are delivered mid-turn as attachments, allowing teammates to receive messages without waiting for the turn to end」。
- 渲染形态：`formatTeammateMessages` 包成 `<teammate-message teammate_id=... color=... summary=...>`（`teammateMailbox.ts:361-380`）。

### 3.4 出站/入站竞态（本文件最值得记的一处「已知坑」）

`attachments.ts:3577-3602` 注释写得很直白：

- attachment 生成与 `useInboxPoller` **都会读 unread 并 mark-as-read**，谁先读谁把整批标成已读；
- 若 attachment 先赢，协议消息会被当成原始文本塞进 LLM context，永远到不了它该去的 handler（workerPermissions queue 等）；
- 修法：attachments 侧先 `filter(m => !isStructuredProtocolMessage(m.text))`，让协议消息**保持 unread** 给 poller 处理。
- 同处还有**防泄漏**：viewing teammate 或 in-process teammate 时**不看** `appState.inbox`——因为 in-process 成员与 Lead 共享 AppState，那个 inbox 是 **Lead 的**，读了会串（含广播自回显）。

### 3.5 唤醒与 idle 通知

- idle 通知由成员在**状态跃迁时**发（`wasAlreadyIdle` 为真则跳过，防重复），载荷 `{type:'idle_notification', idleReason:'available'|'interrupted'|'failed', summary?, completedTaskId?...}`（`teammateMailbox.ts:430-470`；`inProcessRunner.ts:1310-1350`）。
- `summary` 由 `getLastPeerDmSummary` 从最后一条 assistant 消息里抽取「[to X] 摘要」，给 Lead 提供**同伴 DM 的可见性**而不泄漏全文（`teammateMailbox.ts:915-960`）。
- 给 idle 成员发消息 = 写文件 + poller 唤醒它开新一轮，无需显式 wake API（`prompt.ts`「Idle teammates can receive messages」）。

---

## 四、与 dsh 的取舍差异

> dsh 列依据 `ref-dsh.md`（同批实读产出，行号出自该文件所引 dsh 源码）。

| # | 维度 | claudecode | dsh | 取舍本质 |
|---|---|---|---|---|
| 1 | 三件套存储 | 独立文件：`~/.claude/teams/{t}/config.json` + `inboxes/{name}.json` + `~/.claude/tasks/{t}/`（`TeamCreateTool.ts:167-198`） | **全进 Root Session 日志**：`team/member`、`team/task`、`team/message/queued`+`delivered` 四事件（`ref-dsh.md` §P2/§M1） | claudecode = 多真相文件 + 锁；dsh = 事件溯源投影。daluo 取 dsh（原则①禁「日志外另存真相快照」） |
| 2 | Team 身份 | 显式 `TeamCreate` 工具 + 建 Team 文件；一 Lead 一队；重名自动改名 | 隐式：TeamId = Root SessionId，**无创建事件**（`ref-dsh.md` §一.1） | claudecode 的「创建」是可审计事件但引入「无 TeamDelete 就永久残留」（因此有 gh-32730 兜底清理）；dsh 无生命周期事件、也就无残留问题 |
| 3 | Lead 行 | 持久化成 `members[0]` 真行，`agentId` 确定性派生，`isActive` 存盘（`TeamCreateTool.ts:163-180`） | 运行时合成伪行，status 取 live agent（`ref-dsh.md` §R3/R4） | 存盘行有**陈旧风险**：进程崩了 `isActive` 留在盘上（`TeamDeleteTool.ts:99-108` 正是靠它判活跃）；dsh 现算不落盘 |
| 4 | 成员身份 / 寻址 | `agentId = name@team` 存 Team 文件，但工具寻址**一律用 name**（`to` 含 `@` 直接拒，`SendMessageTool.ts:552-560`） | 身份靠精确 live `Agent` 对象同一性，名字只做寻址；事件同时存 `senderId`/`targetId`（`ref-dsh.md` §R1/§M4） | claudecode 的名字即身份，改名/重名史会让历史失指；dsh 用不透明 ID 兜住 |
| 5 | 成员阶段机 | 只有 `isActive` 布尔 + task status；无 provisioning/failed 阶段（`teamHelpers.ts:64-90`） | 五态 `running/idle/inactive/provisioning/failed`，且要求 `phase==='active'` 才可发消息（`ref-dsh.md` §R4/§M10） | claudecode 无「正在起但没起好」的表达，**说谎窗口**靠工具层约定而非状态机挡 |
| 6 | 崩溃对账 | 无重启对账；只有 session 结束的目录清理（`registerTeamForSessionCleanup`） | `reconcileProvisioning` 冷读 child Session 四条件判定 + `checkpointInitialPrompt` 阻塞 active（`ref-dsh.md` §R6/R7） | claudecode 信任「spawn 返回即就绪」；dsh 宁可判 failed 也不谎报可用 |
| 7 | 消息事件模型 | **一条消息一次写入**，`read` 布尔就地翻面表示已读；无 queued/delivered 对（`teammateMailbox.ts:47-55,202-360`） | `queued` + `delivered` 两事件；**目标会话能读回 messageId 才算投递成功**（`ref-dsh.md` §M1/M2） | claudecode 是 best-effort 文件投递，`read=true` 是唯一回执且**按 index 就地改**，同名文件并发下有丢更新面；dsh 有可验证的投递不变量 |
| 8 | 投递通道 | 文件 mailbox + 1s poller（Lead/进程成员）/ 500ms 自轮询（in-process）；mid-turn 还能以 attachment 注入（`useInboxPoller.ts:106`、`inProcessRunner.ts:697`、`attachments.ts:3520+`） | 单通道：steer 到 live target / idle 起轮 / inactive 冷恢复，全在 runtime 内（`ref-dsh.md` §五.1-6） | claudecode 用「轮询 + 锁」换来跨进程（tmux pane 后端）可用；代价是 §3.4 的 mark-read 竞态（必须显式过滤协议消息）。dsh process-local，无此竞态但也无跨进程 |
| 9 | 容量/大小上限 | 无消息条数/字节上限；只有 UI 镜像 50 条上限（`types.ts:88-101`） | `maxPendingMessagesPerMember=64` + `maxMessageBytes=65536`（`ref-dsh.md` §M7） | claudecode 把内存风险放在「只裁剪 UI 副本」，真相文件可无限增长 |
| 10 | 投影/写入校验 | 无投影层；校验全在工具 `validateInput` 与写锁（`TeamCreateTool.ts:108-117`） | 命令层 + 投影层 + append 前 invariant 三层，投影 failure 粘滞（`ref-dsh.md` §V1/§P5/P6） | claudecode 的 Team 文件可被外部脚本写坏且无人拦；dsh 手写事件流会被投影拒 |
| 11 | 嵌套队 | 运行期 `throw` + prompt 明文「roster is flat」（`AgentTool.tsx:272-273`、`AgentTool/prompt.ts:282`） | `parentSession` + `subagentDescriptor` 区分三类 child，普通 fork 是**独立 Root Lead**（`ref-dsh.md` §R5） | claudecode 是「拒绝」而非「建模」——它把 fork 后的队当同一队处理；dsh 显式承认多 Root |
| 12 | idle 的地位 | **一等概念**：状态位 + 自动通知 + prompt 反复教育「idle 正常、勿催」 | 无 idle 概念；`wait_agent` 是一次性 observer，且明说「只观测注册后变化，不唤醒成员」（`ref-dsh.md` §M11/§五.9） | claudecode 把 idle 变成模型可见信号（软性、需礼貌解释）；dsh 把它挡在模型面之外（无状态即无噪音） |
| 13 | 关队 | 四段 handshake（request/approved/rejected）+ abort；`TeamDelete` 拒绝有活跃成员（`SendMessageTool.ts:46-62`、`TeamDeleteTool.ts:99-108`） | `interrupt_agent` 保留 inbox；teardown 走 `drainContinuableChildren`（`ref-dsh.md` §R9/§一.8） | claudecode 需要成员**配合**才能优雅退出（可 rejected 继续干活）；dsh 是 Lead 侧确定性收口 |
| 14 | 审批/权限通道 | 一整套 mailbox 协议：permission_request/response、sandbox perms、plan_approval、team_permission_update、mode_set_request（`teammateMailbox.ts:520-860`） | 无对应物（process-local，权限走 provider） | claudecode 的复杂度主要来自**跨进程 UI/权限回传**；进程内单团队实现可整段省掉 |
| 15 | 进程模型 | 三后端：tmux / iTerm2 / in-process（`backends/`）；本项目逐字读的是最简的 in-process | 仅 process-local continuable children（`ref-dsh.md` §M2/§六.1） | claudecode 的「文件 mailbox + 锁 + poller」是为 pane 后端付的成本；dsh 省掉了，DALUO 只做进程内时同样可省 |
| 16 | 名字规则 | 无 kebab/长度/保留名校验；`sanitizePathComponent` 仅防路径穿越（`teammateMailbox.ts:56-64`） | kebab-case + ≤64 + 禁 `lead`（`ref-dsh.md` §R8） | claudecode 把名字当文件名，安全靠 sanitize；dsh 用严格命名换可预测性 |

### 一句话总结

claudecode 的 Team 是**「多进程间的文件共享 + 轮询」**：三件套落独立文件、用文件锁串行、用 poller 把文件变化变成模型回合——它解决了跨进程与 UI 权限回传，代价是 §3.4 那类 mark-read 竞态和「无投递不变量」；dsh 的 Team 是**「单进程内的事件溯源」**：三件套进 Root 日志、投影层校验、queued/delivered 双事件确认——它换来可验证的投递语义与崩溃对账，代价是没有跨进程能力。

daluo 已按 dsh 路线实现（`spec/agent-team.md` 决策 1/7.1），claudecode 侧真正值得单独吸收的是：**mid-turn attachment 注入**（消息不必等到 turn 结束）、**idle 作为一等信号 + 跃迁去重**（`wasAlreadyIdle`）、以及 **UI 副本限额的量化理由**（50 条 / RSS 教训）——这三条都不依赖文件 mailbox 或跨进程模型。
