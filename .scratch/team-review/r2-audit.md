# daluo Agent Teams 实现审查（r2-audit）

审查对象：`packages/core/src/agent/team/{service,peer,tools,names}.ts`、`spec/agent-team.md`，以及装配点 `agent/runner.ts`、契约 `session/event/schema.ts`、投影 `session/fold.ts`、持久化 `session/event-log.ts` / `session/storage/jsonl.ts`。

方法：全部代码实读 + 用**真 AgentRunner + 真 EventLog（仅 mock LLM）**跑探针复现（`.scratch/team-review/r2-probe*.probe.test.ts`，命令见 §C）。凡标「已复现」的都有原始输出；标「读码」的是静态判定。

---

## 0. 结论摘要

三件套的**单线程 happy path 是对的**（项目自带 team 测试 88 passed / 1 failed，唯一失败是真实 LLM 冒烟因本机断网 `ENOTFOUND`，详见 §C；含 E2E 共享 Root 日志）。问题集中在四处，都是「并发 / 身份 / 投递 / 不变式」的**语义缺口**，而不是拼写级 bug：

| # | 类别 | 一句话 | 严重度 |
|---|---|---|---|
| A1 | 语义缺失 | 「常驻成员 + 事件唤醒」未实现：成员只活在一次 spawn 内，无任何路径再运行它 | 高 |
| A2 | 语义缺失 | 成员产出回流只有 spawn 返回值一条通道（失败/超长/事后全不可达） | 高 |
| B1–B5 | CAS/并发 | 所有变更都是 check-then-act，无串行；id 撞号、同 revision 双写、限流/环检测可绕过、同一 peer 文件被并发写坏 | 高 |
| A3 / B9 | 对等消息 | 消息是「日志里的字」，无投递/已读/唤醒语义；发给不在运行的成员 = 死信且工具谎报成功 | 高 |
| B6–B8 | 身份 | 身份 = 裸名字字符串：无格式校验、无凭据、归一化碰撞、'Lead' 可注册、fold 不校验 | 中高 |
| A4 | 契约 | fold 不校验任何团队不变式，spec 声明的「revision 单调、blockedBy 环拒」只做了一半 | 中高 |
| A5–A8 | 其余 | provider=fork 是死参数且注释/描述不实；peer 装配缺 signal/askUser/env/skills；provisioning 无对账 | 中 |

---

## A. 还差的语义

### A1（高）「常驻成员」与「事件唤醒」未实现——成员是一次性执行体

- spec 的目标：`spec/agent-team.md:7`「一组**命名常驻成员**」、`:69` 调度列写「LLM + **事件唤醒**」。
- 实现：`spawnPeer` 只在 `service.ts:142-176 spawnTeammate` 里被调用一次；`peer.ts:89-94 createRunPeer` 包的就是一次 `deps.run(...)`（runner.ts:266-284 里是 `await this.run(...)`）。
- 失败场景：
  1. Lead spawn 成员 A → A 跑完返回 → 此后**没有任何工具/API 能让 A 再跑**（`nameTaken` `service.ts:150-152` 拒绝同名重开，且没有 resume/wait/background 工具；names.ts 只有 7 个工具）。「常驻」不成立：A 现在只是日志里的一行 + 一个会话文件。
  2. Lead 想给 A 追加工作 → 只能 `send_message`，而 A 不在运行（见 A3）→ 消息永远没人执行。
  3. Lead（及其 tool 循环）在 A 跑完前**全程阻塞**在 `Promise.all` 里（tool-dispatch.ts:208-215）；成员并发只可能发生在「同一批 tool-call 里多个 spawn」（E1 验证可行），没有任何后台成员/轮询机制。
  4. spec 的 Out of Scope 只排除了 `wait_agent`/`interrupt_agent`，但没排除「成员可被再次唤醒」这条核心语义——目前它是**完全没有载体**，不是「暂缺工具」。

### A2（高）成员产出回到 Lead 只有一条通道，且失败时不可达

- 唯一通道：`spawnTeammate` 返回 peer 末轮 assistant 文本 → `tools.ts:111-113` 拼进 `spawn_teammate` 的 tool result。
- 失败场景：
  1. **成员启动失败**：`service.ts:168-172` 落 `failed` 后抛 `TEAM_PROVISIONING_FAILED`，工具只回错误串。此时 peer **可能已经产出了内容**（真实事故记录在 `peer.ts:28-34` 的 `PEERS_DIR` 注释：门禁读不回 prompt 判 failed，但成员**其实已经产出了结果**）。这些中间产出在 Root 日志里**无引用**，模型侧也没有任何工具能读某个成员的会话（`read_messages` 只读 mailbox，不读 peer session）。
  2. **产出超预算**：tool result 走统一预算（`DEFAULT_MAX_RESULT_SIZE_CHARS = 50_000`，tool-result-budget.ts:18）。已复现（W1/V1，60k 成员回复）：Root 侧 tool/result 变成 224 字符的 `<persisted-output>` stub（含 2000 字符 preview），**全文落盘在 Root 的 `toolResultsDir/<sessionId>/<toolCallId>.txt`**（V1 读到 60 038 字节、含完整回复）。所以「事后可审计」这一条比我上一版判断的乐观：只要装配了 `toolResultsDir`（CLI run/chat/tui、server 都配了），全文在 Root 产物目录里。**残留缺陷**：① 该文件名只按 `toolCallId` 而非成员名，除了解析 stub 文本没有别的定位方式；② 未配 `toolResultsDir` 的调用方（纯 runner 用法）走「内联省略」fallback，此时确实只剩 preview；③ 失败路径（成员判 failed）不产任何产物——见第 1 条。
  3. **并行 spawn 的产出**只在这一批 tool result 里各占一条；没有「团队产出汇总」投影（`team/*` 事件里没有 member report 这一项，schema.ts:177-226 只有 member/message/task）。
  4. 若成员末轮只发 tool-call（`lastAssistantText` 找不到 text），`reply` 会是空串（runner.ts:145-158 `lastAssistantText`）→ Lead 收到「已创建成员 X\n\nX 的回复：\n」而无信息，且无 fallback 去提示「该成员无文本产出」。

### A3（高）`send_message` 没有投递语义：不是 mailbox，是日志追加

- 实现：`service.ts:199-213` 只校验 caller/target 存在，然后 append 一条 `team/message`；`getInbox`（`service.ts:194-196`）按 `targetName` 过滤**全量**历史。
- 失败场景（已复现）：
  1. **死信且谎报成功**：E3 —— Lead spawn `w`（w 收工）后 `send_message w "再改一处"`；工具返回「已发送给 w」，但 w 的会话里**没有第二次 user 消息**，消息永不被消费。工具不检查目标是否在运行，也不提示「该成员当前不在运行，消息将滞留」。这直接违背 spec:102 的「可被 send_message 投递后唤醒」。
  2. **无已读游标**：P8 —— `getInbox('a')` 连续读两次都返回 1 条（全量重放，无 consumed/delivered 字段；消息 schema 只有 `{id,senderName,targetName,content}`，schema.ts:194-199）。成员每轮 `read_messages` 都会重读历史全部消息 → context 膨胀 + 可能重复执行同一指令。
  3. **无 ack/无去重**：dsh 的 mailbox 有 `queued/delivered` 两阶段与「重复投递拒」（r2-dsh.md 三、四节），daluo 完全没有；重放日志时无法知道某条消息是否真的被模型看见过。
  4. **对等性只在 API 形状上成立**：A→B、B→A 都能写（M1 已验证），但「能被处理」这一点不对称——只有 Lead 能通过 spawn 制造一个正在运行的消费者；成员发的消息只能等 Lead 主动 `read_messages` 轮询，没有任何通知/唤醒。所以数据面在**投递**上对等、在**被消费**上不可对等。

### A4（中高）fold 不校验任何团队不变式——spec 的 Testing 判据只落了一半

- spec 判据：`spec/agent-team.md:168`「**fold**：`team/*` 投影——revision 单调、blockedBy 环拒」。
- 实现：`fold.ts:140-156` 三个 case 全是「覆盖/追加」，零校验。校验只存在于 `TeamService`，而 service 不是唯一写入方（另一个进程/另一入口/类型断言/并发重复写都能绕过）。
- 失败场景（已复现）：
  1. P6：直接 append 两条互相依赖的 `team/task`（revision 都回退为 0）→ fold **照单全收**，得到一个环 + revision 回退的看板。
  2. R2：`active → provisioning → failed → active` 任意相位跳转被接受（dsh 只允许 `provisioning → active|failed`，且身份字段不可变）。
  3. R3：同名成员第二次带不同 `provider` 覆盖第一次——`name/provider/phase` 在 dsh 里是**不可变身份字段**（r2-dsh.md 三）。
  4. S4：`teamId` 与 `sessionId` 不一致的事件照样投影进当前团队（`teamId` 从未被校验过，service.ts:106-110 只是取值）。
  5. 结论：`log.state.team` 不是「可信投影」，而只是「最近写过什么」。任何坏事件（含并发写坏的 peer 日志）都会静默污染状态，没有 dsh 那种 `failure` 冻结。

### A5（中）`provider: 'fresh' | 'fork'` 是死参数，且描述不实

- 读码：`runner.ts:266` 解构 `{ name, prompt, depth, logFile }`，**没有消费 `provider`**；`peer.ts:75-76` 的 `teamTools` 字段同样从未被 runner 读取（死字段，仅 `peer.ts:93` 恒传 true）。
- 已复现：S3 —— `provider:'fork'` 时 roster 记为 fork，但 peer 会话内容只有 `session/created + message/user + message/assistant`，**没有任何继承主会话已完成轮次**的痕迹。
- 失败场景：模型按 `tools.ts:100` 的描述「fork=继承当前已完成轮次」选择 fork，得到的却是全新上下文——工具描述在向模型撒谎；`fresh/fork` 目前只影响日志里的一个字符串。

### A6（中）peer 装配继承缺口（读码：runner.ts:266-284）

`runPeer` 转发给子 run 的只有 prompt/sessionId/logFile/llm/decision/tools/team 相关/compact/toolResultsDir。**未转发**：

| 缺失项 | 后果 |
|---|---|
| `signal`（runner.ts:112） | Lead 被中断时在飞的 peer 无法取消（只能等它跑完） |
| `askUser`（runner.ts:64） | peer 遇到 policy 的 ask → `tool-dispatch.ts:115-116` fail-safe 拒绝；成员永远无法请求确认，只能失败 |
| `skills` | 成员没有 skill 工具（同一产品内能力不一致） |
| `env`（cwd/gitStatus） | peer 的 system prompt 缺「工作目录」块（system-prompt.ts:145），成员对自身环境认知与 Lead 不同 |
| `autoRecall`/`autoExtract` | 成员无记忆注入/提取 |
| `onToolCall`/`onToolResult`/`stream`/`onTruncated` | 成员执行对 UI 完全不可见；peer 日志 torn tail 不告知 |

### A7（中）provisioning 成员无对账，却被当作「成员」使用

- `isMember`（service.ts:128-130）把 `phase !== 'failed'` 都算成员 → `provisioning` 成员可被 `send_message` 命中（死信）、可被 `reassign` 为 owner。
- 进程在「已 append provisioning、尚未 append active/failed」之间崩溃 → 该成员永久停留在 provisioning：占名（nameTaken 含它）、占上限（getRoster 含它），且**没有任何恢复路径**（无 reconcile；spec 自己把它列进 Out of Scope，但 fold/roster 没为此设防护）。
- 失败场景：一次崩溃后，同名成员再也建不出来，roster 里永远挂着一个假成员。

### A8（低-中）控制面缺口带来的语义空洞

无 interrupt / stop / wait / 成员生命周期查询。`list_agents` 只回「名字 + provider + phase」，不回「是否正在运行 / 收件箱有没有未读 / 最后活跃时间」（tools.ts:145-156）。Lead 因此无法判断「我派出去的活现在什么状态」。

---

## B. 具体缺陷（含复现）

> 结构性根因（B1–B5 共用）：`TeamService` 是「读 `log.state` → 校验 → append」的裸 check-then-act，**没有任何互斥**；而 `tool-dispatch.ts:211-218` 用 `Promise.all` 把**同一批 tool-call 并行执行**（`tool.ts:34-35` 的 `isConcurrencySafe` 注释「本基不接线，工具当前全并行」；team 工具也没声明该字段）。于是模型只要在一轮里发两个 team 写调用，服务层的所有「先查后写」全部失真。

### B1（高，已复现）id 生成不原子：并发 create/send 撞号并丢数据

- 位置：`service.ts:250` `task-${this.log.state.team.tasks.length + 1}`、`service.ts:209` `msg-${this.getMessages().length + 1}`、`service.ts:158/168/175` 成员事件。
- 同批并行两条 `team_task_create`（D1）：两条 tool result **都报 `已建任务 task-1`**，Root 日志里只剩 `[task-1, "B"]` —— A 的任务被静默吞掉。
- 同批并行两条 `send_message`（P4/C3）：两条 `id` 都是 `msg-1`，内容为 `one`/`two`。
- 同批并行两个 spawn（E1）之所以没事，只是因为成员事件没有 id，撞的是 `provisioning/active` 重复 append。
- 影响：消息 id 是消息的唯一标识（schema.ts:195），撞号后收件箱无法区分/去重；任务丢失对使用者是完全无声的。

### B2（高，已复现）CAS 是假 CAS：同 revision 双写都成功

- 位置：`service.ts:308-312` 校验 `current.revision !== expectedRevision`，然后 `service.ts:373` append `revision+1`。
- P2：两个成员同时 claim 同一任务（都 `expectedRevision:0`）→ **两条都 fulfilled**，最终 owner 是后者（`y`），日志里 3 条 task 事件、出现**两条 revision=1**。
- D2（真 runner，同批两个 `team_task_update claim`）：两条 tool result 都成功，`team/task` 事件出现重复 `revision:1`。
- C2：`claim` 与 `complete` 同 revision 并发 → 都成功，最终状态 `completed`，中间态丢失。
- 影响：CAS 的语义是「冲突必拒、模型重读再试」，现在冲突不拒 → 两个成员都以为自己拿到了任务；`revision` 也不再是可用版本号（有重复、且能回退，见 P6）。
- 附带：`revision` 无「必须 +1」校验（dsh 在 fold 里强校验 `prior.revision + 1`，r2-dsh.md 三）→ 事件重复/回退无人拦。

### B3（中高，已复现）配额是 check-then-act：maxMembers / maxTasks 可绕过

- 位置：`service.ts:153-155`（成员）、`service.ts:240-243`（任务）。
- P5：`maxMembers: 1` 下同批 spawn `a`+`b` → **都成功**，roster 2 人。
- C4：`maxTasks: 1` 下同批建两任务 → 都成功，实际只留下 1 条（撞号丢一条）。
- 影响：上限是「软提醒」；真实部署下模型可以一次性突破。

### B4（高，已复现）环检测是 check-then-act：并发可造环，造环后看板**死锁**

- 位置：`service.ts:263-292 assertNoCycle`（Kahn 拓扑，逻辑本身正确）+ `service.ts:350`（只在单次调用内校验）。
- S1：同批 `set_dependencies(a→b)` 与 `set_dependencies(b→a)` → **两条都成功**，板子 `task-1 blockedBy=[task-2]`、`task-2 blockedBy=[task-1]`。
- C1：环成型后，两个任务 `claim` 恒 `TEAM_TASK_BLOCKED`（`taskReady` 要求所有 blocker `completed`，service.ts:231-234），`delete` 恒 `TEAM_TASK_HAS_DEPENDENTS`（service.ts:357-361 看到对方依赖自己）→ **两个任务永久卡死，且无法删除/清理**（deleted 是墓碑，但没有「破环」动作）。
- 这个环还会跨进程进日志——即使重启也不能自愈。

### B5（高，已复现）同名并发 spawn：两个 run 并发写同一 peer 文件 → 会话永久不可续写

- 位置：`peer.ts:58-61 peerLogFile`（按名派生路径）+ `service.ts:150-152`（`nameTaken` 也是 check-then-act，挡不住同批）。
- E2：同批两次 `spawn_teammate {name:'dup'}` → 两条 tool result 都成功；peer 文件 `dup.jsonl` 里出现 **`[1, created] [2,user p2] [2,user p1] [3,assistant one] [3,assistant two]`——seq 2 和 3 各写两次**（两个 run 各自 `EventLog.restore` 同一文件、各自按内存 `lastSeq+1` 算 seq，再交替落盘）。
- 后果链（Z2 + R1 已验证）：
  1. `EventLog.restore` / `loadEvents` **不校验 seq 单调** → 这份坏日志能正常 restore（R1 手工造 `[1,2,1,2]` 也 restore 成功）；
  2. restore 后内存 `lastSeq` 是最后一个事件的 seq，而 runner 所有 append 都用 `log.snapshot().length + 1`（runner.ts:180、request-step.ts:48、tool-dispatch.ts:229）→ 两者不一致，**之后每条 append 都抛 `seq 不单调（lastSeq=3，收到 6，须 === 4）`**；
  3. 于是这个成员会话**永久不可续写**，且这就是 teammate 复用名的正常路径（S2）。
- 同类触发面：`PEERS_DIR` 是全局共享目录（peer.ts:35），跨进程同名 spawn 会直接撞车。

### B6（中高，已复现）名字归一化碰撞 + 名字完全无格式校验

- 位置：`peer.ts:59` `name.replace(/[/\\]/g,'_').replace(/\.\./g,'_')`；`service.ts:150` 只查重名；schema（schema.ts:177-182）对 name 只有 `min(1)`。
- Z1：`a/b` 与 `a_b` 是两个不同的名字（都通过查重、都进 roster、都 active），却归一到**同一个** `a_b.jsonl` → 两个成员共享同一会话与历史（第二个成员 restore 到第一个的 sessionId/上下文）。
- N1（每次全新 log，已排除链毒化干扰）：`'Lead'`、`'LEAD'`、`'lead '`、`' lead'`、`'a\nb'`、`'a/b'`、`'..'`、300 字符长名、中文名——**全部 spawn 成功**。
- N2：名为 `a\nb` 的成员，`list_agents` 输出为两行文本（`a` 一行、`b（Lead）` 一行）——名字里的换行会**伪造出花名册行**。
- L1：300 字符名 → 建文件名时 `ENAMETOOLONG`，成员判 failed 并**永久占名**（`nameTaken` 含 failed 占位）。
- 影响：名字同时充当「身份 + 日志字段 + 文件名 + 显示文本」，但四者都不做归一化/白名单，任何一处不一致都会变成难查的故障（dsh 强制 `memberName()`：lower-kebab、≤64、禁 `lead`，r2-dsh.md 一/3）。

### B7（中高，已复现/读码）身份 = 裸字符串，无凭据、无来自会话的绑定

- 位置：`service.ts:314` `const isLead = input.caller === LEAD_NAME`；`service.ts:128-135` 的 `isMember`/`nameTaken` 都是字符串比较；`tools.ts:86-88` 的 `caller` 是装配时固化的常量。
- 失败场景：
  1. **服务层 API 层面无认证**：任何调用方传 `caller: 'lead'` 就获得全部 Lead 权限（P3/P2 的探针就是这么直接以 `lead` 身份操作的）。工具面目前把它藏住了，但一旦出现第二个调用方（server/子进程/测试/未来工具），判据立即失效。dsh 用「exact live Agent 对象 + 注册表比对」作信用证（r2-dsh.md 一），daluo 退化成了字符串。
  2. **大小写/空白变体**：`'Lead'`/`'LEAD'`/`'lead '` 都能注册为普通成员（N1），和保留名 `lead` 视觉上无法区分；`service.ts:145` 只认全小写 `lead`，所以不会真的提权（N3 已验证：以 `'Lead'` 调 spawn/reassign 被拒），但会让模型/使用者把成员误当 Lead。
  3. **`senderName` 不被校验**：fold 接受任意 sender（`fold.ts:147-150`），伪造/写坏的 `team/message` 无法被识别。
  4. **peer session 身份也靠名字**：`sessionId: 'peer-' + name`（runner.ts:271）→ 名字变了就是新会话，名字相同就复用（含跨 Root 会话复用，见 B12）。
  5. `list_agents` 把**每个调用者**都打印成「（Lead）」（`tools.ts:153-154` 硬编码）——peer 看到的自己也是 Lead，与「花名册扁平、只有 Lead 建成员」的心智直接冲突。

### B8（中，已复现）annotator 链毒化：一次 append 失败 → 该 run 后续所有元数据写入永久失败

- 位置：`runner.ts:174-185 makeAnnotator`：`chain = chain.then(...)`，**没有 `.catch` 复位**。一条被拒的 promise 会永久污染后续整条链。
- T1：以一个 schema 非法的 team 事件（`name:''`，服务层未自校验就 append）触发失败后，同一个 `annotator` 之后的 `todo/update`、`goal/set`、`team/task` **全部继续失败**（报的还是第一次那条错误），Root 日志停在 1 条。
- 现状缓解：`tools.ts:62-65 str()` 会挡掉空/空白参数，所以 X1/Y1/Y2 走工具面时不会触发（run 存活、后续 `todo_write` 正常落盘）。但这条链是**全 run 共享**的元数据写入口（todo/goal/plan/team），只要有任何一条构造出 schema 非法事件（直调 service、未来新工具、事件字段演进、并发坏数据），整个会话的元数据写入就静默瘫痪。
- 相关：`service.ts:158` 的第一条 append 在 `try` **之外**，所以它的失败不会被包成 `TeamError`（X1 因工具层预校验而未暴露；直调 service 时就是裸 `EventLog` 错误）。

### B9（中，已复现）plan 模式下团队只读查询被拒

- 位置：`tools.ts` 里 7 个工具**统一 `readOnly: false`**（:91/:120/:146/:161/:177/:202/:218），测试还把它固化成断言（team-tools.test.ts:69-71）。
- L2：`createPolicy` 的 plan 分支对 `readOnly !== true` 直接 deny（policy.ts:124-138）→ `read_messages`（读收件箱）、`list_agents`（看花名册）、`team_task_list`（看板）在 plan 模式**全部被拒**：「plan 模式只读：read_messages 有副作用，已拒绝」。
- 影响：计划模式里模型无法先看团队现状再制定计划；也与项目既有惯例冲突（todo/goal/plan 这些「只 append 会话事件」的元数据工具都标 `readOnly: true`，tool.ts:18-25 明确说明）。

### B10（中高，已复现）restore 不校验 seq → 任何重复/乱序 seq 的日志会「能读不能续写」

- 位置：`EventLog.append`（event-log.ts:80-105）有 `seq === lastSeq + 1` 校验，但 `EventLog.restore`/`loadEvents`（jsonl.ts:194-266）只做 zod schema 校验，不校验 seq 单调/唯一。
- R1：`[1,2,1,2]` 的日志 restore 成功、投影正常；随后任何 append 都失败。
- 影响：B5/B6/B12 造成的并发坏日志**不会在恢复时被暴露**，而是变成「下一次交互才崩」，且崩的是一整条会话（runner 的 seq 计算方式注定恢复后必崩）。

### B11（低-中，已复现）任务状态机缺失 + 依赖校验缺口

- P9：`complete` 没有「必须 in_progress/必须有 owner」门禁 → `pending` 任务可被 Lead 直接 complete（已复现）；`reassign` 也没状态门禁 → **已完成**的任务可再改派（已复现，revision 2）。工具的 action 枚举（tools.ts:75）暗示「认领→完成」的流程，但服务层不强制。
- `claim` 只认 `pending`（service.ts:321），但 `reassign` 可以把任务直接指派给任意成员而不改变 status（service.ts:331-337）→ 「有 owner 的 pending 任务」这种状态对 `claim` 是合法的、对读者是矛盾的。
- 依赖校验缺口（对比 dsh task-graph.ts）：不查**重复 blocker**（同一 id 可出现在 `blockedBy` 多次）、不查「blocker 已 deleted 等于 missing」（service.ts:245/:346 用 `status !== 'deleted'` 挡新引用，但 `delete` 的「有依赖者不可删」只查活跃看板 `getTaskBoard()`，service.ts:359 → 依赖者已 completed/deleted 时 permission 通过，之后可留下悬空引用）。
- `taskReady` 对未知/deleted blocker 返回 false（`?.status === 'completed'` 缺省 false）→ 一旦有悬空引用，任务永久不可 claim，且没有修复工具。

### B12（中，已复现）peer 会话是全局名字空间：跨项目/跨会话串上下文

- 位置：`peer.ts:35` `PEERS_DIR = join(tmpdir(),'daluo-peers')` + 按名派生 → 目录是**全机器共享**的，key 只有名字。
- S2：先用会话 `lead-A` spawn `reviewer`（prompt 含 `SECRET_A`），再用**完全无关的新会话** `lead-B` spawn 同名 `reviewer` → 第二个成员 restore 到同一文件，`reviewer` 会话里同时有 `["项目A的秘密任务 SECRET_A","项目B的任务"]`，sessionId 仍是 `peer-reviewer`。
- 影响：① 不同项目/不同用户上下文互相污染（可能造成信息越界）；② 两个 Root 进程并发同名时即触发 B5 的坏日志；③ 目录永不清理（tmpdir 无限增长，OS 重启才清）。

### B13（低）事件契约与工具输出的小缺口

- `team/message.content` 无长度上限（`schema.ts:198`）；`subject` 无上限（`schema.ts:211-220`）→ X2 用 50k 字符 subject 建任务成功，事件原样落盘（结果预算只截 tool result，不截日志）。
- `team/*` 事件无 `version` 字段（dsh 每个 payload 带 `version: literal(2)` 并在 selector 里校验，r2-dsh.md 三）→ 未来契约演进没有版本闸。
- `list_agents` 把 Lead 拼成 `"<caller>（Lead）"` 而成，不列在 roster 里（tools.ts:152-154）→ 成员看到的花名册里没有 lead 这一行。

### B14（低，已复现）落 active 门禁的判据是「会话里存在同文本的 user 消息」——可假阳性

- 位置：`runner.ts:292-295 verifyPromptPersisted`：`peerLog.snapshot().some((e) => e.type === 'message/user' && e.content === prompt)`。
- G1：预先在 `PEERS_DIR/m.jsonl` 放一条 content=`SAME` 的旧 user 消息，再以 `prompt:'SAME'` spawn，且 `spawnPeer` 存根**故意不写任何东西** → 门禁返回 true、成员被判 `active`。也就是说该探针无法区分「本轮写的」与「历史上就有的」。
- 触发条件较窄（需要同名 + 同文本；同 team 内同名会被 `nameTaken` 挡住），但跨 Root 会话复用同名（B12）时旧 prompt 就在文件里；更普遍的是判据本身缺「本轮新增/在文件末尾」这一条件。反向的假阴性在同一条上：若 peer 复用旧会话、prompt 恰好与历史某条相同，也永远判断不出「本次没写」。

---

## C. 验证记录

**项目自带测试（改动前基线，全绿）**

```
daluo/node_modules/.bin/vitest run --root daluo \
  --config .scratch/team-review/vitest.audit.config.cjs \
  packages/core/test/agent/team-service.test.ts \
  packages/core/test/agent/team-tools.test.ts \
  packages/core/test/agent/team-peer.test.ts
→ Test Files 3 passed (3)，Tests 72 passed (72)
```

（用 `.scratch/team-review/vitest.audit.config.cjs` 是因为本机 `node_modules/.vite-temp/` 只读，默认配置会 EPERM；配置等价于仓库 `vitest.config.ts` 的 include，仅换 cacheDir。）

**team 全套 + schema 契约（含 E2E）**

```
… --config .scratch/team-review/vitest.audit.config.cjs \
  packages/core/test/agent/{team.smoke,team-e2e,team-service,team-tools,team-peer}.test.ts \
  packages/core/test/session/team-schema.test.ts
→ Test Files 1 failed | 5 passed，Tests 1 failed | 88 passed
```

唯一失败是 `team.smoke.test.ts`（真实 LLM 冒烟），原因是本机网络不可达 `getaddrinfo ENOTFOUND ai.yunxinapi.com` —— **环境问题，非团队实现问题**（该文件设计上在无 key 时 skip，本机有 `.env` 所以尝试发网）。`team-e2e.test.ts`（4 例）全绿。

**新增探针（全部放在 `.scratch/team-review/`，不改产品代码）**

| 文件 | 覆盖 | 关键输出 |
|---|---|---|
| `r2-probe.test.ts` | 并发 spawn/create/claim/send、fold 脏事件、名字无校验 | P1 双 `task-1`、P2 双 fulfilled + 重复 revision、P4 双 `msg-1`、P5 越限、P6 fold 收环 |
| `r2-e2e.probe.test.ts` | 真 runner：同批并行 spawn（含同名）、spawn 后发消息 | E1 两成员并发成功；E2 同批同名成功但 peer 日志坏；E3 消息未被消费 |
| `r2-probe3/5/6.probe.test.ts` | 并发造环与死锁、跨会话同名复用、fork 死参、plan 拒绝 | S1/C1 环 + 永久阻塞；S2 上下文串联；S3 fork 无继承；L2 plan deny |
| `r2-probe4.probe.test.ts` | annotator 链毒化 | T1 一次失败 → 后续 todo/goal/team 全失败 |
| `r2-probe8/9.probe.test.ts` | 真 runner 并行 team 工具、工具层异常 | D1 丢任务；D2 重复 revision；X1/X2 异常路径与超长 subject |
| `r2-probe10/12.probe.test.ts` | restore 不校验 seq、相位/身份覆盖、同名并发落盘、归一化碰撞 | R1 `[1,2,1,2]` 可 restore；Z2 peer 文件 seq 2/3 重复；Z1 `a/b`↔`a_b` 同文件 |
| `r2-probe13/14.probe.test.ts` | 成员产出超预算 | W1 stub 224 字符 + preview；V1 落盘文件 60 038 字节、含全文 |
| `r2-probe15.probe.test.ts` | 落 active 门禁假阳性 | G1 旧 user 消息即可让本轮「没落 prompt」的成员判 active |

运行方式（示例）：

```
daluo/node_modules/.bin/vitest run --root daluo \
  --config .scratch/team-review/vitest.probe6.config.cjs
```

未做：跨进程并发复现（B5/B12 的跨进程面按代码路径推定为同一根因）、真实 LLM 冒烟、性能/规模。以上「读码」项未逐条跑探针，已在文中标注。

---

## D. 建议的修复顺序（供参考，未实施）

1. **一处串行**：team 写操作收敛到单一串行执行体（或给工具声明 `isConcurrencySafe: false` 并接线 dispatch 分组），顺带修 id 分配（用日志里已有 id 的 max+1 或事务计数器，而非 `length+1`）。
2. **CAS 真正原子化**：把「读当前 → 校验 revision → append」放进同一个串行/事务；revision 必须连续；fold 补校验（revision、环、重名、phase 转移、teamId），坏事件冻结而非污染。
3. **投递语义**：`send_message` 检查目标是否在运行并如实回报；`getInbox` 加已读游标（事件化）；明确「成员只能在其 run 内消费消息」并在工具描述里讲清，或补 `resume_member`/后台成员（A1）。
4. **身份**：名字白名单（lower-kebab、≤64、禁 `lead`）+ 归一化后查重 + 会话内唯一 id 作为真正身份，名字只作显示；`caller` 由 runner 从会话身份推出而非装配常量。
5. **产出回流**：给 peer 会话在 Root 日志留引用（或加 `team/member/report` 事件），失败路径也带上已产出摘要；工具描述去掉 fork 的假承诺或实现它。
