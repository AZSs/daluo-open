# agent-team.md 的演进记录（2026-11 从 `spec/agent-team.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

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

## 演进（2026-12-08）：跨 TeamService 实例的读改写原子化（GitHub #124）

**问题**：同一份 EventLog 上可同时存在多个 TeamService 实例（服务端按请求重开日志、测试/装配也可能多建）。
实例内 `writeChain` 只串行本实例，两个实例仍能在对方 append 前读同一份旧投影；同 `expectedRevision`
并发 claim 会双成功，后一个 `team/task` 事件被 fold 以 revision 不连续拒收，API 却已回报成功。

**修法**：`serialize()` 的整个「读状态 → CAS 校验 → append」段只用 `withLogLock(log.file, fn)`——
与 `EventLog.append` 共用按规范化路径分键、可重入的进程内写闸，因此跨实例对同一日志原子。
**不再叠实例 `writeChain`**：两层锁会让「外部已持锁的调用」排到「等锁的实例任务」之后（team-panel 死锁）。
同时 `makeAnnotator` 的私有 promise 链也改用同一把 `withLogLock(log.file)` 包住 `nextSeq+append`：
否则 annotator 链与日志锁按相反顺序获取，外部 annotator 与 TeamService 并发时仍会死锁（回归实测）。

**判据**：两个实例共享同一 EventLog/annotator，第一笔 append 被闸门卡住时，第二个实例的 claim 连
append 都进不来（appendCalls=1）；放行后第二个得到 `TEAM_TASK_STALE_REVISION`，投影只有一个
revision 2。另钉「外部持锁 + 另一任务等锁时，锁内 sendMessage 不死锁」。team 全套 351/351 连跑 3 次；
council 40/40；annotator/EventLog 43/43；server team-panel/team 相关 58/58。复盘见 `postmortem/0054`。
