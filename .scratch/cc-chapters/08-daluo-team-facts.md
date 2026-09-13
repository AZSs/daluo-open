# 第 08 章专项：daluo team 侧事实核对（用于 Swarm 对照表）

> 来源：2026-09-13 子代理实读 `D:\DesktopProjects\Nodejs\daluo`，逐条给出 `文件:行号`。
> 用途：`spec/claude-reviews-claude.md` 第四节对照表的 daluo 侧依据。

**1. 团队生命周期**
`TeamService` 是纯逻辑服务，成员经 `spawnTeammate` 注册（`packages/core/src/agent/team/service.ts:586`）；花名册扁平、名字唯一、仅 Lead 可建（`service.ts:4,560-573`）。状态存 **Root 会话事件日志** `log.state.team`（非内存 registry，进程崩了从日志重建，`service.ts:8-9`）。退出清理 = `dismissMember` 落 `released` 墓碑并从活跃花名册移除（`service.ts:464-470,891-918`）；Lead 是隐式保留名不入册（`service.ts:171-179`）。

**2. 邮箱与消息**
走 Root 日志事件 `team/message/queued → team/message/delivered`（durable 落盘先于投递，`packages/core/src/session/event/schema.ts:247-264`）。消息结构 `id/senderId/senderName/targetId/targetName/content`，**没有 message 类型子枚举**（`schema.ts:234-241`）。已读 = 「queued − delivered」差集，`markInboxDelivered` 按 messageId 记（`service.ts:945-980`）。并发控制 = 单一 `serialize()` 串行互斥 + Root 日志串行器，**无锁文件、无重试**（`service.ts:144-155,413`）。发消息恒 `queued`，无 mid-turn steer（`service.ts:218-229`）。

**3. 生成成员**
**同进程**：peer 由 `AgentRunner.run` 嵌套递归执行（`packages/core/src/agent/runner.ts:374-391`）。模型：`input.model` 显式指定，缺省 = 会话模型（`service.ts:109-113`；`runner.ts:377-380`）。重名：`isNameTaken` 拒绝（`service.ts:560-573`）。传参 `name/description/prompt/context/model/background/kind`（`service.ts:92-124`）→ peer run `name/prompt/context/model/depth/logFile/teamTools/signal/kind`（`packages/core/src/agent/team/peer.ts:133-149`）。

**4. 权限委托**
有途径但是**直接问用户**：peer 继承 Lead 的 `askUser`（policy allow/deny）与 `askQuestion`（`runner.ts:401-402`，注释 `:398`），成员碰 policy ask 走 `askUser`（`runner.ts:87-90`）。无通道时 `ask_user_question` **不注册**（`packages/core/src/agent/tools/ask-user-question.ts:3-4`；`runner.ts:484-486`），policy ask 只能失败（`runner.ts:93,398`）。**不存在「成员 → Lead → 用户」的二次代问层**。

**5. 计划审批**
**无**。无 `plan_mode_required` 类符号；plan 工具对（enter/exit）对所有 run（含 peer）无条件注册，只落 `plan/mode` 事件、无 Lead 批准门禁（`runner.ts:488-490,609`）。

**6. 解散语义**
工具 `dismiss_member`（`packages/core/src/agent/team/tools.ts:705-720`）→ `dismissMember`（`service.ts:898`）。**不能在运行中解散**：`running.has(name)` 直接抛 `TEAM_MEMBER_RUNNING`，必须先 `interrupt_agent`（`service.ts:910-912,701-727`）。仅 Lead 可解散（`service.ts:903-905`）。**无「成员拒绝解散并给理由」的通道**。留痕 = `team/member` phase=`released` 墓碑（append-only 可审计），名字与额度随之释放（`service.ts:891-918,464-470`）。

**7. 任务板**
`Task`（id/subject/description/status/ownerName/blockedBy/writeScopes/obligations/revision，`service.ts:232-243`）经 Root 日志投影共享；schema 同形（`schema.ts:273-307`）。回执 `TeamTaskResult`（status/summary/evidence/metrics/error/by，`schema.ts:331-349`）。义务核验 `unmetObligations` 逐字比对 command+exitCode=0（`service.ts:331-335`）；未交成功回执先拒完成，码 `TEAM_TASK_RESULT_REQUIRED`（`service.ts:1487-1488`），工具层再算 unmet（`tools.ts:517`）。**仓库里没有 `TEAM_TASK_OBLIGATION_UNMET` 这个符号**（既有文档曾提过，实为逻辑而非错误码）。

**8. 完成通知**
**无推送事件/注入 XML**：事件联合只有 member / message-queued / message-delivered / task / task-result，**没有「成员完成」事件**（`schema.ts:222,248,260,310,352`）。同步路径把回复字符串直接返回 Lead（`service.ts:126-127,791,800`）；后台路径靠 Lead 轮询 `member_result` / `wait_agent`（`tools.ts:635-641,651-683`；`service.ts:695-770`）。字段 `status: running|completed|failed|interrupted` + `reply?`（`service.ts:696`）。

**9. 额度与编制**
`maxMembers: 8`、`councilSeats: 8`、`maxTasks: 256`、每成员待收 64（`service.ts:45-51`）。temp 占 maxMembers，seat 占独立 councilSeats 互不挤占（`service.ts:120-123,598-617`）；released 不占额（`service.ts:21,464-470`）。落盘：席位 `<项目>/.daluo/seats/<authority>.jsonl`（跨进程持久，`peer.ts:52-59`）；临时成员 tmpdir 按项目哈希分桶（`peer.ts:88-107`）。

**10. 后台任务形态**
bash 后台 `BackgroundTask`，状态 `running|completed|stopped|error`（`packages/core/src/agent/background.ts:14-21`）；`task_output`/`task_stop` 在 `packages/core/src/agent/tools/task.ts:23` 与 `:43`。另有异步子代理（`subagent_query/stop/send`，`tools/subagent.ts:74`）、工作流（`workflow/start|end`，`schema.ts:156,164`）、后台团队成员（`service.ts:660-698`，状态 `running|completed|failed|interrupted`）。**没有统一的任务状态联合类型**（四套各自独立）。

**11. 记忆整理**
**无** DreamTask 式机制。只有记忆来源标签枚举含 `'dream'`（`packages/core/src/memory/memory.ts:20-22`），无后台任务、无 rollback/lock。

**12. 跨会话通信**
**无**跨进程/跨会话团队邮箱（无 UDS_INBOX）。`peer.ts:24-28,76-90` 明写「跨进程 mailbox/session 是 spec 明确的 Out of Scope」；仓库里的跨会话能力只有只读检索 `session_search` 与项目记忆，与团队消息无关。
