# workflow 声明式 DAG 编排（工具对齐批次 6）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 dsh agent-team（声明式任务 DAG + `blockedBy` 依赖边 + `foldTeam` 回放）、Tianshu（依赖失败合成 skipped 不静默丢弃）。契约演进加入 `workflow/start` + `workflow/end` 事件。

## Problem Statement

agent 面对「多个独立子任务 + 依赖关系」时，串行 subagent 慢、LLM 手动协调依赖易错（上游 claudecode/codex 的「并行靠模型自觉」已证不可重放）。需要 workflow：**声明式 DAG**（nodes + dependsOn），确定性调度器并行 fan-out + 依赖 join + 失败传播。

## 关键决策

1. **编排结构 = 纯数据 DAG**（`WorkflowSpec`：nodes + dependsOn），非脚本（dsh workflow 的「模型写 JS」= 命令式，否掉）、非硬编码状态机（Tianshu starflow 违反三原则③）、非 LLM 隐式决策（claudecode/codex 不可重放）。对齐三原则③「声明式编排」。

2. **确定性调度器**（`agent/workflow/orchestrator.ts`，纯函数可单测）：`validateWorkflow`（node id 唯一 + 引用存在 + **无环**，环 → fail loud）→ 就绪队列 + 并发上限驱动的**逐批 barrier**：每轮把 `ready` 填进 running 到上限 → 每轮 `Promise.all` 跑完整批 → 结算（完成者解锁下游进 `ready`、失败者级联 `skipped`）→ 评估波间门（非末波；末波在工具层做终态裁决，见「四个已知边界收口」）→ 下一轮。**失败传播**：node 失败 → 依赖它的 node 合成 `skipped`（不 execute），结果保留（绝不静默丢弃——Tianshu 的 join 语义）。
   > **2026-11-29 口径定案**（此前正文写「node 一就绪即补位」、G5-21 写「每轮 `Promise.all` 跑完这一批并 join 后才进下一轮」——两处自相矛盾）：**barrier 是正解，批次不是滑动窗口**。
   > `ready` 只在**整批结算后**补位，不在单条完成时抽人。理由：①波间门 / 逐波验收需要**确定性边界**（本批 = 波）；②按完成时序补位会让「谁和谁同波、门验哪条命令」随调度时序变化，确定性与可重放一起失守（本仓调度器的卖点就是「确定性」）。
   > **已知代价**：同批里短 node 的依赖要等长 node 一起结算——实测 `{"slow":1,"fast":1,"c":129}`（c 只依赖 10ms 的 fast，却等到 129ms）。这是 barrier 换确定性的代价，**不是 bug**；判据 `workflow-orchestrator.test.ts` 的「③ 同批 barrier」把这条钉住（改成完成即补位的滑动窗口，该判据必红）。
   > 「批次不保证等于拓扑层」（`maxConcurrency=8` 时一波的剩余 node 会和下一波的就绪 node 混在同一批）仍然成立——但补位发生在**批边界**，不是单条完成时。严格拓扑分波仍不做（见下方 `G5-52` 行）。

3. **事件溯源（可回放）**：`workflow/start`（DAG 完整定义）+ `workflow/end`（完整结果含 skipped）进日志；node 执行复用 `subagent/start` + `subagent/report`（`subagentId = \`${workflowId}/${nodeId}\`` 规范名寻址关联）。fold 对 workflow 两事件 **case 忽略**（对齐 subagent——只记日志可审计、不投影主 messages；结果经 `tool/result` 返回 LLM）。调度器自身的拓扑队列/当前波是**进程内运行态**（豁免——崩溃重跑 workflow，已完成 node 结果仍在日志）。

4. **workflow 工具工厂注入**（对齐 subagent 的 deps seam）：`createWorkflowTool({ runSubagent, annotate, subagentTools })`。单层防递归：`enableWorkflow` 默认 false（子代理工具集无 workflow，同 subagent 防线）。

6. **主动引导**（对齐 subagent 的 capability 机制）：workflow 工具标 `capability: 'workflow'`，request-step 检测后装配 `WORKFLOW_PROMPT`（「多独立任务 + 依赖关系用 workflow 一次声明 DAG，比逐个 subagent 更确定」）——否则 LLM 只从 tool description 被动发现，不会主动想起声明式编排（形同虚设）。配套 workflow.smoke 真 key 验收（主代理自主调 workflow，防糊弄）。

5. **硬闸（codex 三重硬闸启示）**：node 数上限 100 超限 fail loud（编排错误 fatal）；波内并发上限 8 = **软节流**（排队，非报错——防一波大量 node 打爆并行度）；`maxConcurrency < 1` fail loud。

## 契约影响

`workflow/start` + `workflow/end` 事件（schema + fold case 忽略 + spec/session-event.md + 测试同 commit）。

## Testing 判据

拓扑分波正确（无依赖并行 / 有依赖串行）；环 fail loud；依赖失败 → 下游 skipped；node 数超限 + `maxConcurrency<1` fail loud；并发上限软节流（排队）；workflow 工具真跑「2 并行 + 1 依赖」事件序列 `workflow/start → subagent/start|report ×N → workflow/end`；单层防线。

## Out of Scope

条件/循环（脚本式，回到命令式）；异步续轮 / 进程崩溃 resume（v1 foreground await）；workflow 嵌套（单层）；写集冲突检测已由 S7 落地（自动加边；仍不做文件级锁）；持久 roster（v1 一次性 DAG 执行）。

## 演进：指引补「多工件产出」的并行形态（2026-09-15）

> 这一节已迁出（2026-11）：正文见 `workflow-history.md`（同名小节）。

## 演进：node 交付证据门（G5-47 第一件，2026-09-23）

> 这一节已迁出（2026-11）：正文见 `workflow-history.md`（同名小节）。

## 演进：波间门（G5-47 第二件，2026-09-23）

> 这一节已迁出（2026-11）：正文见 `workflow-history.md`（同名小节）。

## 演进：node 交付复现门（G5-47 第三件，2026-09-23）

> 这一节已迁出（2026-11）：正文见 `workflow-history.md`（同名小节）。

## `G5-18` 上游产出注入下游 prompt（**真改动：声明与实现对齐**）

**缺口**：`dependsOn` 此前**只是 barrier** —— 下游 node 等上游跑完，但**拿不到上游产出**。
而工具描述与 `WORKFLOW_PROMPT` 写的都是「多个独立子任务 + 依赖关系」「上游产出喂下游」「有依赖的
（如总览依赖各章产出）加 dependsOn 让调度器 join」⇒ **声明与实现不符**（本仓最忌讳的「功能名有了、
能力没有」）。这条正是依赖边存在的**本义**。

**落法**：
- `runWorkflow` 的注入面多一个 `ctx`：`ExecuteNode = (node, { upstream })`，`upstream` = 该 node
  **声明依赖**且**已完成**的那些产出（按 `dependsOn` 声明顺序；上游失败的 node 会被级联 `skipped`，
  根本不会 execute ⇒ 这里只会出现 completed 的产出）；
- `下游提示(task, upstream)`（`agent/tools/workflow.ts`）：无依赖 ⇒ **一个字都不加**（逐字等于任务原文）；
  有依赖 ⇒ 追加一段「【上游产出（你声明依赖的那些 node 的返回值，当输入用——不要复述它）】」，
  每条 `- <nodeId>：<产出>`；
- **整段上限 `WORKFLOW_UPSTREAM_MAX_CHARS = 4_000`**：超了**如实截断**（`…（截断：原文 N 字符）`），
  再超就只留一句「略——已到上限；全文在子会话日志里，需要就自己读」——**静默截断是这一族最坑的失败形态**。

**判据 +2**（`core/test/agent/workflow.test.ts`，打在**真正发给下游的那份 prompt** 上）：
①下游 prompt 含上游产出、点名是哪个 node 给的、说明「当输入用」，无依赖的 node **不被注入**；
②9,000 字符的上游产出 ⇒ 下游 prompt 里出现「截断：原文 9000 字符」且长度 < 9000。
**变异 2/2 真红**（不注入 / 下游提示不拼上游）。

## `G5-21` 并发闸 + 优雅 drain（含**中断传播**）

**并发闸（已在）**：软节流上限 `WORKFLOW_MAX_CONCURRENCY = 8`（排队而非报错）、`maxConcurrency < 1`
fail loud、node 数上限 100 fail loud（编排错误 fatal）；**drain 的对应物** = 每轮 `Promise.all` 跑完这一批
并 join 后才进下一轮（不会把半批结果当作已收尾）。

**中断传播（本片补）**：此前 workflow 工具的 `run(input)` **根本不接 signal** —— 用户按了停止、父 run
收尾了，**已经在跑的 node 仍然一路跑完**（还在花 token）；未开跑的 node 也照派。现在：
①`run(input, signal)` 把**同一个 signal** 透给每个 node 的子 run（子 run 自己会停）；
②`runWorkflow` 的调度循环在每轮开始前检查 `opts.signal?.aborted` ⇒ 未开跑的 node 一律标
`skipped`（原因写明「编排被中断（父 run 已停止）：本 node 未执行」，**不静默丢**）。

**判据 +2**（同文件）：①两个 node 都收到**同一个** signal 对象（不是新造的、也不是 undefined）；
②已中止的 signal ⇒ **一个 node 都不派**且输出里说清是中断。
**变异 2/2 真红**（不透 signal / 中止后仍派）。

## 编排簇五条

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G5-19` per-agent 跳过 / 重试 / journal 缓存 / 精确 resume | **半在**：**跳过** ✓（上游失败 ⇒ 依赖它的 node 级联 `skipped`，结果保留）；**精确 resume** 的底子在 —— 会话真相是 append-only 日志，崩溃后重跑 workflow 时**已完成 node 的 `subagent/report` 仍在日志里**（可回放查证），但没有「跑过的 node 不重跑」的缓存；**重试**不做（第三件「复现门」旁已如实 defer「有界修复一轮」）。**触发条件**：真出现「一次编排跑一半崩了、重跑要把已完成的再烧一遍」的实测（先量：重跑浪费多少轮/多少钱） |
| `G5-20` workflow 的 token 预算门（超限抛错终止） | **半在 + 形态不同**：每个 node 是一个**子 run**，自带子代理预算（`DEFAULT_SUBAGENT_BUDGET`，maxTurns 200）+ 主控侧三道门（证据门 / 波间门 / 复现门）；**workflow 级 token 总账不存在**（每次调用的 token 在事件日志与 `daluo usage` 里可查，但没有「这一编排累计超了就终止」这道闸）。**触发条件**：与 `G5-59`（turn 级共享预算账本）同源 —— 真出现「一次编排把预算花在哪儿说不清」的现场 |
| `G5-22` node 级 role 声明（复用子代理角色机制） | **形态不同**：node 可声明 `tools`（名字子集）与 `verify`（波间门的命令），**没有 role**（persona / model）—— 本仓的角色机制挂在 **subagent 工具**上（`subagentRoles`）。**触发条件**：真出现「同一条 DAG 里不同 node 要跑不同模型/persona」的实例 ⇒ 那时把 `role` 加进 node schema（解析器与角色表都是现成的），而不是在 workflow 里另造一套角色 |
| `G5-23` workflow 条件 / 循环 / 嵌套 / 断点续跑 | **明确不做**（`spec/workflow.md` 的 Out of Scope 早已写明）：本仓的编排是**声明式纯数据 DAG**（三原则③），条件/循环是**命令式**语义，加进来就退化成脚本（`G2-25` 代码模式已裁定不做）。**触发条件**：真出现「必须按运行时结果分支」的实例 ⇒ 用**两段编排**（把分支判断留给主代理，由它决定下一次 workflow 的形状），而不是给 DAG 加控制流 |
| `G5-52` 波次执行 + 逐波验收 | **已收口（形态已更正并落定）**：调度器是**逐批 barrier**（每轮把 `ready` 填到 `maxConcurrency`，整批 join 后才补位），所以「波」在实现里 = **每轮批次**；**逐波验收** = 波间门（`8216457`）挂在这个边界上：主控在波边界**真跑**该波 node 声明的 `verify`，不过则余下未运行的 node 全 `skipped`（不静默放行）。**严格拓扑分波不做**：它换不到新能力（门的语义已由「每轮批次」承载），只多一层调度复杂度。**触发条件**：真出现「批内含跨层 node 导致门语义不对」的实例 |

---

### `G5-42` 并发执行器「不抛第一个错误」——**形态不同（fatal 与 failed 分开）**

本仓把两类错**分开**，这是有意的设计：**node 失败**（可预期：worker 报错、证据不足、复现不了）在
**工具层**就转成 `{status:'failed'}` 结果 ⇒ 同批其它 node **照跑完**、依赖它的 node **级联 skipped**
（结果保留，绝不静默丢）；**编排层致命错**（execute 注入面抛错，例如 annotate 写日志失败）则**上抛**
—— 有判据钉住「fatal 不溶解，编排层不吞」（`workflow-orchestrator.test.ts`：`execute 抛错 → runWorkflow 抛错`）。
**缺的两半（如实记）**：①fatal 那一支用 `Promise.all` ⇒ **不等**同批其它在跑的 node 收尾，它们的产出不进
`results`；②**启动错峰**没有（一轮就把并发上限起满）。**触发条件**：真出现「一次致命错把同批其它 node 的
产出也丢了」或「瞬时起满并发把上游限流打爆」的实测 ⇒ 那时把 fatal 支改成 `allSettled` 语义（等齐再抛）
并按需加启动错峰。


---

## 演进：编排的**真实使用面** —— `P1-49` 与 `P1-55` 的取证结论（2026-10-21）

> 这一节已迁出（2026-11）：正文见 `workflow-history.md`（同名小节）。

## 演进：项目级流程注册表（`workflow-defs`，2026-11-09）

> 这一节已迁出（2026-11）：正文见 `workflow-history.md`（同名小节）。

## 演进：注册表进策展面 —— 宿主侧的 `createWorkflowRegistry`（2026-11-10）

> 这一节已迁出（2026-11）：正文见 `workflow-history.md`（同名小节）。

## 演进：编排簇审查修复 ①⑤⑥（2026-11-29）

> 来源：对 `orchestrator.ts` / `tools/workflow.ts` / `evidence-gate.ts` 的对抗性审查，三条是**同一条失败链**——
> node 从结果表里消失 → 零工具空跑 → 空跑被判成功。故同一批修、同一批判据。

### ① 原型安全：node id 撞 `Object.prototype` 不许把判据顶成真

**缺口**：`results` 是普通对象，四处「有没有结果」用 `results[id]` / `=== undefined` 判。node id 叫
`toString` 时 `results['toString']` 命中继承函数（恒真）⇒ 级联 `skipped` 不进结果、中断收尾不填、
末位兜底不填、波间门认为它已完成（门根本不评估）。同源：`parseSpec` 用普通对象建 `dependsOn`，
key 为 `__proto__` 时赋值命中原型 setter ⇒ 依赖边被静默抹掉，validate 再把「依赖数 1、dependent 0」
误报成「有环」。

**落法**：
- `results` 用 `Object.create(null)`；「有没有结果」统一 `Object.hasOwn`（`orchestrator.ts` 的 `有结果`）。
- dependsOn 读取统一走 `依赖列(spec, id)`（只认自有属性）——`validateWorkflow` 与 `runWorkflow` 同一份。
- `parseSpec` 的 `dependsOn` 用**空原型对象**，`__proto__` 赋值只会建自有键、不再改原型。
- `__proto__` 作为 **node id 明确拒收**（fail loud 并点名）：即便调度层能跑，`workflow/start` 的
  zod `z.record` 落盘也会丢这个键（回放对不上），没有业务理由支持它。
- `toString` / `constructor` 等**正常支持**（判据钉在自有属性上）。

### ⑤ `tools` 声明的三态不许压成一态

**缺口**：`parseSpec` 只把「非空 tools 数组」写进 node ⇒ `tools: []` 剥成 `undefined` ⇒ 走缺省拿到
**全部**工具；名字写错被 filter 成 `[]` ⇒ **零工具空跑**，仍报 completed。`named.length > 0`
把「有没有声明」和「声明了非空」压成一个判断。

**落法**（`校验节点工具声明`，在 `workflow/start` 落事件**之前** fail loud）：
- `undefined` = 没声明 ⇒ 继承全部子代理工具（原行为保留）；
- `[]` = 显式零工具 ⇒ **合法**（只读/纯推理任务；S3 起按此口径，早期实现曾 error）；
- 未知工具名 ⇒ error 并点名 + 列出可用工具；
- 非字符串/空名 ⇒ error（不再静默丢掉那一项）；
- 装配方没给 `subagentTools` 却声明了 tools ⇒ error（不假装「继承全部」）；
- 合法子集按**声明顺序**取（重复名去重）。

> **2026-11-29 S3 口径修正**：`tools: []` 从「error」改为「零工具合法」——这是改造总清单 S3 的
> 明确验收（`tools: []` → 子 run 拿到 0 个工具）。

### ⑥ 证据门：零事件不是「只读交付」

**缺口**：`nodeDeliveryVerdict` 用 `if (!evidence.mutated) return completed` 把「只读 node」与
「日志一个事件都没有」并成一条分支；`EventLog.restore` 对 ENOENT 返回空日志不抛。且 `workflow.ts`
读的是工具自己拼的 `logFile`，忽略 `runSubagent` 返回的 `RunOutput.logFile`——注入方写别处时，
证据门/复现门读到空日志，三道门同时失效且不报异常。

**落法**：
- `inspectNodeEvidence(events, logFile?)` 返回 `eventCount` 与 `logFile`；
- `eventCount === 0` ⇒ `unverified`（S11/D3；早期实现曾判 failed），理由点名「子会话日志没有任何事件（路径）」；
- `workflow.ts` 一律读 `RunOutput.logFile`（子 run 自报的落点）作为证据来源；
- 有**实质事件**（message/user、message/assistant 或 tool/*）、无文件改动、且 `stopReason` 为空 ⇒ 按只读 node `completed`（不误伤探索型 node）；只有会话骨架或非空 stopReason ⇒ `unverified`（见四个边界收口）。

**判据**（`workflow-orchestrator.test.ts` / `workflow.test.ts` / `workflow-evidence-gate.test.ts`）：
①toString 的级联 skipped / 中断收尾 / 波间门三形态各有自有结果；`__proto__` 报自有错误而非「有环」；
⑤空数组 / 错名 / 非字符串 / 无工具面四形态都 error 且不落 `subagent/start`，合法子集按声明顺序；
⑥返回不存在的日志 ⇒ node unverified（S11 起）且下游 skipped；返回别处坏日志 ⇒ 读的是返回值（报 corrupt，不是 completed）。

## 演进：④ node 子会话日志文件名（2026-11-29）

**缺口**：`subagentId.replace(/[^a-zA-Z0-9._-]/g, '_')` 不是单射——`api/v1` 与 `api_v1` 落成同一个
`.jsonl`。同批并发撞 `WriterBusyError`（文案甩给「另一个进程」）；先后跑则后一个
`EventLog.restore` 重放前一个 node 的事件 ⇒ 证据门读到**别人的**验证通过。`validateWorkflow`
只校验原样 id，管不到派生文件名。

**落法**：`nodeLogFileName(subagentId)` = 可读前缀（sanitize）+ **原 id** sha256 前 10 位，摘要
**无条件**加（不只在不安全字符出现时加，否则「伪造别人摘要后缀」的 node id 仍可撞）。哈希按
**utf16le** 编码（不是默认 utf8：utf8 会把孤立代理项 `\uD800`/`\uD801` 都编成 `EF BF BD`，
两个不同 id 零成本同摘要——对抗审查 ④-N1）。`sessionId` / 事件里的 `subagentId` 仍用规范名
（`${workflowId}/${nodeId}`），只有落盘文件名带摘要。
`workflowId` 用**全 UUID**（原 8 hex = 32bit，跨进程相撞时文件名与期望 sessionId 会一起撞，
归属校验也失效）；node id 上限 128 字符（进文件名，需留 `NAME_MAX` 余量，超长 fail loud）。
**单射的边界如实说**：单进程内同批撞名消除；跨进程残留概率由 `workflowId`（36 字符 UUID）兜底，
摘要的 40bit 不是瓶颈。

**判据**（`workflow.test.ts`「node 子会话日志命名」）：①`wf-abc/api/v1` 与 `wf-abc/api_v1` 文件名不同
且都保留 `wf-abc_api_v1-<hex>` 前缀；②11 个刁钻 id（空格、中文、emoji、`%`、`..`、伪造摘要后缀）两两不撞；
③同一 DAG 里 `api/v1` 与 `api_v1` 真拿到两份不同日志、两个都 completed。

**纵深防御（对抗审查 N4）**：文件名单射只防「新写入撞名」，防不了「旧文件/注入方返回别人的日志」。
证据门增 `expectedSessionId`：**全篇事件**的 `sessionId` 必须等于该 node 的 `subagentId`（真实子 run 的
`ensureSession` 会用它落 `session/created`；只查首条挡不住「首条对、后续是别人的」截头/手改日志），
不符 ⇒ `failed` 并点名两个会话——撞名场景从「假绿」变成响亮失败。**覆盖方向如实划界**：只覆盖
「我读到了别人的」，不覆盖「别人写进了我的」——后者只能靠文件名单射，校验不是完整隔离。
判据：`workflow-evidence-gate.test.ts` 单测 2 条（首条不符 / 全篇不符）+ `workflow.test.ts` 工具级 1 条，
另加孤立代理项与 `f(x)===f(x)` 确定性各 1 条。

## 演进：② 注册表读取失败不再崩会话（2026-11-29）

**缺口**：workflow 工具四个动作（`list` / `define` / `remove` / `run+name`）都裸 `await
readWorkflowDefinitions`，而 `loadEventLines` 对中间坏行、未知事件类型、高版本头一律 throw；
`run()` 无 try/catch，`tool-dispatch` → `Scheduler.run` 也无兜底 ⇒ **一次坏注册表把整个会话 run 崩掉**。

**落法**：
- 工具出口统一兜底（见 `spec/tool-registry.md` 的「工具 `run` 抛错 = 错误结果」）：任何 throw 转成
  `{kind:'error', message: 'workflow: action=<动作> 执行失败（<原始错误>）——工具错误（已结果化）'}`；
  后缀用中性「工具错误（已结果化）」而不是「未崩溃」——直跑入口会把 message 再抛成 CLI 错误，
  写「未崩溃」会与退出码自相矛盾（② 对抗审查）。
- 原始错误文案保留（`corrupt workflow-defs log at …` / `format version 99 …`），模型能照着改；
- 内联 DAG 不读注册表 ⇒ 坏注册表不连累内联执行（判据钉住）。

**判据**（`workflow-defs-tool.test.ts`「注册表读取失败」）：中间坏行 ⇒ 四个动作全部返回 error 且带
`corrupt` / `工具错误（已结果化）`；高版本头 ⇒ error 点名 `format version 99`，同时内联 DAG 仍 success。

## 演进：③ barrier 口径定案（2026-11-29）

**矛盾**：决策 2 正文写「node 一就绪即补位」，G5-21 写「每轮 `Promise.all` 跑完这一批并 join 后才进
下一轮」；实测 `{"slow":1,"fast":1,"c":129}`——c 只依赖 10ms 的 fast，却等到 129ms。

**裁定**：**barrier（整批 join 后才补位）是正解**，spec 正文的「就绪即补位」措辞不准，已改。理由：
1. 波间门/逐波验收的边界就是「本批 = 波」；按完成时序补位会让同波组成随调度时序变化 ⇒ 门验哪条命令
   不确定，确定性与可重放（本仓调度器的卖点）一起失守。
2. 代价是显式的、可解释的：同批里短 node 的依赖要等长 node（上例 129ms）。在「批次 = 波边界」这一
   设计下，更低延迟与确定性不可兼得——本仓选确定性。要兼得需把调度粒度与门边界解耦（严格拓扑波），
   已由 `G5-52` 明确不做；「只对含 `verify` 的波用 barrier」逻辑可行但收益仅限无门的波，却引入两套
   调度语义，记为**未来 opt-in，本期不做**。
3. **低延迟逃生阀**：没有调度层旋钮——只能改 DAG（拆掉 cross-batch 依赖 / 把慢 node 单独成流）或
   调大 `maxConcurrency`（对「同批慢 node 拖住」无效）。

**判据**（`workflow-orchestrator.test.ts`）：①「③ 同批 barrier」用**手动闸**（slow 不放手、`maxConcurrency: 2`
写明前提）钉住「fast 完成后 c 不许起跑」，放开后才跑——改成完成即补位的滑动窗口必红；②「③ 波间门看到的
nodeIds = 整批」钉住末波不评估门、非末波一次门拿到整批 `['a','b']`。

**回显确定性（③ B1，同批落）**：`renderResults` 此前吃 `results` 的**插入顺序 = 完成时序**，同一份 DAG
两次跑会写出不同行序的 `tool/result`（`workflow/end` 已排序 ⇒ 同一数据两处一稳一抖）。现在回显、`workflow/end`、
复现摘要、注册表列表**统一按 id 码点序**（`compareNodeIds`，不用 `localeCompare`——它随 locale/ICU 变）。
判据：`workflow.test.ts`「结果回显的确定性」2 条（插入序相反 ⇒ 输出逐字相同；大小写/中文混排走码点序）。

**边界（2026-11-29 收口后）**：
- **平铺 DAG / 末波的 `verify`**：`runWorkflow` 的波间门仍只在「还有未跑 node」时评估（orchestrator 判据
  不变）；**工具层在 run 之后**对「本轮执行过、声明 verify、从未被门评估、且 completed」的 node 补跑终态
  裁决——**按命令归属**：只把声明失败命令的 node 判 `failed`，不整波连坐；resume 播种的 node 不重跑上一轮
  verify。所以平铺 DAG 的 verify 现在**真的会跑**。
- **fatal**：`execute` 抛错仍按 `G5-42` 上抛；但工具出口会补一条 `workflow/end`（fatal 的部分结果或
  全 skipped「编排致命错误」），不再留半截轨迹。`resumeFrom`/末波门执行器抛错同样补。**未决**：同批
  in-flight sibling 会在 end 之后继续落 `subagent/report`（日志仍可回放，但 end 不是最后一条）。

## 演进：批次一对抗补漏（2026-11-29）

> 来源：`W-02-1` 对抗审查（`.scratch/w-02-adversarial-batch1.md`）。审查者执行权限被拒，结论为静态推演；
> N2 与「真实子 run 首事件」由主代理本地复验。**7 条非阻塞，6 条已修 + 补判据，1 条记边界。**

| # | 发现 | 处置 |
|---|---|---|
| N1 | `define` 绕过 ⑤ 的 tools 契约：`" read_file "` 原样存盘 ⇒ 内联能跑、注册后跑不了 | `RegisteredNodeSchema.tools` 加 `trim().min(1)`（名字归一）；空数组在 **S3 已反转为合法零工具**（旧 min(1) 已删）；判据改为 define 零工具成功 + trim |
| N2 | zod 4.6.7 的 `z.record` **静默跳过** `__proto__` 键（实测只剩其它键）⇒ define 成功但依赖边消失 | define 前对原始 dependsOn 检查自有 `__proto__` 键并拒绝；读侧 parse 前同一判据 fail loud（手写/旧日志也不静默丢边）；2 条判据 |
| N4 | 证据只数事件、不校验 `sessionId`：撞名时子 run 在前一个 node 的会话里续跑，证据门会假绿 | `inspectNodeEvidence` 增 `expectedSessionId` → `sessionMismatch`；裁决先判归属；工具传 `subagentId`；单测 + 工具级判据 |
| N5 | `RunOutput.logFile` 空串时理由不点名路径；undefined 会先炸 TypeError | 空串/非字符串退回工具自拼路径（读不到仍 failed 且点名）；1 条判据 |
| N6 | 夹具缺 `session/created`；⑤ 未断言不落 `workflow/start`；注册表 tools 无判据；corrupt 无下游 skipped 组合 | 夹具补 `session/created`；⑤ 断言「不落任何编排事件」；注册表 tools 3 条；corrupt 补下游 skipped |
| N3 | 真实子 run 至少落 `session/created`，`eventCount===0` 主要命中「日志指向空/别处」；只落会话骨架仍按只读 completed（不看 `stopReason`） | **已收口（2026-11-29）**：只有 `session/created`、无 message/tool ⇒ `unverified`；任何非空 `stopReason`（除 `verification-missing`，那交给证据门判 failed）⇒ `unverified` |
| N7 | `renderResults` 按完成时序插入 ⇒ 回显顺序抖动（`workflow/end` 已排序） | **归 ③ 的确定性片**（`renderResults` 按 id 排序 + 判据，随 ③ 提交） |

**判据增量**：`workflow-defs-tool.test.ts` 5 条（tools 3 + `__proto__` 2）；`workflow-evidence-gate.test.ts` 1 条
（归属）；`workflow.test.ts` 3 条（归属 / 空 logFile / corrupt 下游 + ⑤ 事件断言收紧）。本批相关测试 **97 条全绿**，typecheck 0 错（N7 的排序判据随 ③ 提交）。

## 演进：② 注册表残行必须读后立即截断（2026-11-29 对抗 B1）

**缺口**：`readWorkflowDefinitions` 用 `loadEventLines` 的 `tolerateTornTail` **容忍**末行残行，
但不物理截断；下一次 `appendEventLine` 按纪律先补分隔换行 ⇒ 残行变成**中间坏行** ⇒ 此后每次读都
throw，整份注册表永久打不开。工作区注册表（`workspace.ts` 两个读入口）同一形态。

**落法**：`log-io.ts` 新增 `loadEventLinesRepairing`——读侧容忍 + 立即 `repairTornTailRecorded`
（物理截断 + `.repairs` 旁路账，与 `EventLog.restore` 同一纪律）。注册表与工作区读入口都改走它；
`JSONL_LOGS` 的 memory/workspace/workflow 三条 `readEntries` 同步认领。
**判据**：`log-io.test.ts` 2 条（残行修复后再 append、再读仍成功；干净文件零改动）+
`workflow-registry.test.ts` 1 条（残行修复后 define 再读仍成功，旧实现 throw）。

## 演进：改造总清单 S1 — 写前指纹校验（跨 session CAS，2026-11-29）

> 来源：`daluo-改造总清单.md` S1（P0 ★，唯一直接毁数据的一条）。workflow 每个 node 是**独立
> session**（`${workflowId}/${nodeId}`），文件门状态按会话隔离 ⇒ 共享 `readSet` 防不住跨 node 的
> 读后写覆盖。

**缺口**：旧 `gateFileAccess` 的防陈旧只比 `cur > stamp.mtimeMs`。三种真实形态会静默放行：
① mtime 被回拨（rsync / 恢复工具 / `utimes`）；② 同一毫秒内替换；③ 大小变了但 mtime 恰好相同。
A 基于 v1 的推理会落进 B 的 v2 之上；`write_file` 直接整文件覆盖，`edit` 只要 `old_string` 还在就成功。

**落法**：`FileStamp` 增 `size`；`recordFileState` 在读/写后都记 `size`；`gateFileAccess` 的
write/edit 分支按代价从低到高做 CAS：**mtime → size → 内容 hash**（`contentHash` 只在整读时存在，
局部读没有全文基线）。任一不符 ⇒ `deny` 并明确「请先重新 read_file」。新文件 write 仍免 read；
dirty 戳（本会话自己写的）继续放行顺序写。

**判据**（`packages/core/test/agent/file-cas-cross-session.test.ts`，6 条）：
①A 读→B 写→A 写 ⇒ A error 且磁盘保留 B 的内容；②mtime 回拨 ⇒ 仍拦；③同 mtime/size 但
contentHash 不符 ⇒ 内容 hash 分支拦；④同 session 连续写不误拦；⑤新文件 write 不需 read；
⑥size 不一致直接拒。旧实现（`cur > mtime`）在 ②③ 上会绿着放行。


## 演进：改造总清单 S3 — node 声明面（D4，2026-11-29）

**决策 D4（node 声明面最终字段集）**：`id` / `task` / `tools?` / `verify?` / `model?` / `writes?` / `retries?`。
- `tools`：缺省继承全部；**显式 `[]` = 零工具（合法）**；未知/非字符串名 fail loud；
- `model`：非空字符串，透传子 run 的 `roleModel`；
- `writes`：路径/目录 glob 数组，S7 用来算写集冲突边；
- `retries`：≥0 整数，S8 消费（只重试 failed，不重试 skipped）。
事件契约 `WorkflowNodeSchema` 同步加这三个可选字段（老日志零迁移）；注册表 `RegisteredNodeSchema`
对 `model/writes` 做 trim、`retries` 保持非负整数，`tools: []` 原样存（不再拒）。

**判据**：`workflow.test.ts`「node 声明面」3 条 + 「声明空数组 ⇒ 零工具」；`workflow-defs-tool.test.ts`
的 define `tools: []` 成功、model/writes/retries 落盘并可读回、按名跑透传 `roleModel`。


**S1 对抗复审补强（B1/B2，2026-11-29）**：
- **B1 可恢复性**：CAS 拒绝后，`read_file` 去重不能仍以 mtime 相等为准（外部工具可保留 mtime 改内容）。
  现在去重另比 `size` 与 `contentHash`；任一 CAS 分支 deny 都把戳标 `dirty`，令下一次 read 真读；
  外部变动提醒在 mtime 相等时也用 size/hash 识别并刷新基线。
- **B2 锁内复核**：gate 在工具锁外，两个 node 可以都通过再依次进锁写（lost update）。dispatch 在锁外
  算好期望指纹注入 `__expectedFileStamps`；`write_file`/`edit`/`multiedit` 在**各自的串行段内**、读到
  底稿之后调 `校验写前指纹` 复核，不一致即 error（比较与写在同临界区）。
- **判据**：`file-cas-cross-session.test.ts` 19 条（真 read→同 size 改写+utimes 回拨→hash 拒且重读拿到
  新内容、两 session 并发写恰好一个赢、**两个 session 并发新建同一路径也恰好一个赢**、edit/multiedit
  的锁内复核（直接注入过期指纹即 error）、dispatch 对 edit/multiedit 的注入接线、写后保留基线）。
- **S1 复审补强（adv-s1b）**：新文件用 `ExpectedWriteStamp.absent` 做 create-CAS（别人抢先创建 ⇒ error）；
  自己的写/编辑之后也建内容基线（不再只剩 mtime+size）；提醒扫描每轮都算 hash（同 mtime 同 size 的
  内容变化不漏报），刷新基线置 `dirty` 避免假「未变」stub；锁内复核只吞 ENOENT，其余 IO 错误上抛。
- **已知边界**：局部读/截断读没有全文 hash（只有 mtime+size）→ 同 size + mtime 保持型改动可穿透；
  `multiedit` 相对路径的 gate 键按 `process.cwd()`（与工具会话 cwd 可能不同，且 gate 的 read-first 会先拒
  ⇒ fail-closed）；锁内 `readFile`→`stat` 之间仍有跨进程 TOCTOU；插件自研 `fileAccess` 写工具不自动复核；
  删除后重建走新文件分支（无旧内容可覆盖）。

## 演进：改造总清单 S5 — 并发可配（D5，2026-11-29）

**决策 D5**：并发上限在**装配方**（`WorkflowDeps.maxConcurrency`），不暴露给模型（node 级）——
额度/算力是宿主事实，不是任务声明；模型把并发调小只会让编排更慢，调大则打爆本地额度。

**落法**：`WorkflowDeps` 增 `maxConcurrency?: number`，透传 `runWorkflow` 的 opts；缺省仍是
`WORKFLOW_MAX_CONCURRENCY`（8，**不改缺省值**——S5 只加旋钮）。非法值（<1 / 非整数 / NaN）由
`runWorkflow` fail loud，工具出口统一兜底成 `{kind:'error'}`（不崩会话）。

**判据**（`workflow.test.ts`「并发可配」2 条）：①`maxConcurrency: 2` + 5 个独立 node ⇒ 实测峰值 = 2；
②0 / NaN ⇒ error 且文案点名 `maxConcurrency`。

## 演进：改造总清单 S7 — `writes` 写集冲突自动加边（2026-11-29）

**缺口**：并发 node 改同一仓库时，唯一约束是模型手写的 `dependsOn`；模型不会主动想「这两个会撞文件」。
S1 的 CAS 只能兜「基于过期内容写」，静态可预知的冲突应提前排开（零等待、无死锁）。

**落法**（`orchestrator.ts`）：
- `写集相交(a, b)`：路径归一（`\`→`/`、去 `./`、折叠 `//`）后做**保守** glob 相交——字面 vs glob
  比字面前缀；两个 glob 比基目录（同目录/互相包含即算相交）。保守多判一条边的代价是少并行，不是错。
- `validateWorkflow` 在**副本**上加边：按 nodes **声明序** `i<j`，写集相交且两向都不可达 ⇒ 给 `j`
  加 `j→i`；已可达的一对跳过（幂等）。加完**重跑环检测**（用加边后的图）。
- 返回值带 **`validation.spec`**（最终图）：workflow 工具、注册表 define、`runWorkflow` 都必须用
  它——`workflow/start`、调度、S12 的 waves 要同一张图。注册表把自动边一起落盘（最终图即真相）。

**判据**：`workflow-orchestrator.test.ts`「写集冲突自动加边」6 条（同文件/glob/不相交/已有依赖双向/
幂等/未声明不猜）+ `workflow.test.ts`「workflow/start 带自动边且 b 等 a」+ `workflow-defs-tool.test.ts`
「define 落盘带自动边」。

## 演进：改造总清单 S10 — `subagent/report` 结构化（D2，2026-11-29）

**决策 D2（最终形状，一次加完）**：`subagent/report` 在 `result` 之外新增可选
`status: 'completed'|'failed'|'unverified'` / `failureKind?: 'evidence-missing'|'verify-not-reproduced'|'subagent-error'` /
`usage?: LlmUsage` / `cost?: {total,currency}` / `attempt?: number`。
**字段名以既有契约为准**：`usage` 复用 `LlmUsageSchema`（promptTokens/completionTokens），不另造
草稿里的 inputTokens/outputTokens（同一件事只能有一份字段名）。`result` 前缀**保留一版**（老读者兼容），
新读者以 `status` 为准。

**落法**：
- 事件契约拆出 `session/event/schema-subagent.ts`（`subagent/start` + `subagent/report`；只依赖 z +
  `BaseEventSchema` + `LlmUsageSchema`，单向无循环），`schema.ts` 原样 re-export；schema.ts 1021 行（ceiling 1046）。
- **全部 10 个生产点**一起加：`subagent.ts` 5 处（成功/失败/看门狗/交接失败/灾难 catch）、
  `workflow.ts` 4 处（证据缺失/复现失败/成功/子代理抛错）、`verify.ts` 1 处（验证者抛错）。
  成功带 `usage/cost/attempt`；失败带 `failureKind`。**展示消费者也要读 status**：`trace-tree` 的
  subagent span 与 `workflow/end` 的 unverified 节点按 status 映射 failed/inconclusive（不再一律 ok）。
- `subagent.ts` 的 `收完` 保留 `RunOutput.usage/cost`（此前中间对象只留 status/reply，节点用量丢失）。

**边界（adv-s10f 如实记）**：后台/交接接管/续写(send)/task/team 路径**不产 report**（跨 run 撞 seq 的既有
纪律），它们的 usage/cost 仍不进主日志；`status` 本身只表达「子 run 没抛异常」；`RunOutput.stopReason` 由 **workflow 工具的证据门**额外消费（非空 ⇒ unverified，`verification-missing` 例外交证据门判 failed），普通 subagent 工具不消费；`attempt` 目前只有 workflow node 带
且固定 1（S8 重试后 >1），普通子代理缺省按 1；老日志「回退 result 前缀」是口头契约（仓内暂无消费方）。

**判据**：
- `subagent.test.ts`：成功 report 带 status/usage/cost；灾难失败 status=failed/failureKind=subagent-error。
- `verify-tool.test.ts`：验证者抛错 report status=failed/failureKind=subagent-error。
- `trace-tree.test.ts`：failed→failed / unverified→inconclusive / 老日志缺 status→ok。
- `workflow.test.ts`：「成功 report 带 status/usage/cost/attempt」「抛错带 failureKind」。
- `workflow-evidence-gate.test.ts`：证据缺失 report status=failed/failureKind=evidence-missing/attempt=1；
  **关键回归**：模型正常回复以 `__evidence_missing__` 开头 ⇒ status 仍 completed（魔法前缀不再是判据）。

## 演进：改造总清单 S11 — 证据门 `unverified` 三态（D3，2026-11-29）

**决策 D3**：`unverified`（取不到证据）**是已结算**（写进 `results`，不会让下游永久等待），且
**级联 skipped**（fail-closed：下游不得基于未核实的产出继续）。它与 `failed` 分开只为如实归因/UI：
`failed` = 干了但没干好；`unverified` = 根本没取到可信证据（日志零事件/读错路径/只落会话骨架/stopReason 非空）。

**落法**：
- `NodeDeliveryVerdict` 增 `{status:'unverified'}`；`inspectNodeEvidence.eventCount === 0` ⇒ unverified；
- `WorkflowNodeStatus` / `ExecuteNode` / `workflow/end.results.status` 增 `'unverified'`（老日志零迁移）；
- `runWorkflow`：unverified 与 failed 一样让依赖它的 node 级联 `skipped`（`skipped` 理由改为
  「上游 node 未完成（failed / unverified），跳过」）；
- `workflow.ts`：unverified 落 `subagent/report`（`status:'unverified'`，result 前缀
  `__evidence_unverified__:`），返回 `{status:'unverified'}`；回显用 `⚠`。
- 消息里保留「没有任何事件（路径）」——主控能据此查日志/重派。

**判据**：
- `workflow-evidence-gate.test.ts`：零事件 ⇒ unverified（不是 completed/failed），理由点名路径；
- `workflow.test.ts`：零事件 node ⇒ workflow/end `unverified`、下游 skipped、report status=unverified +
  `__evidence_unverified__`；空/缺失 logFile 同样 unverified；
- `workflow-orchestrator.test.ts`：execute 返回 unverified ⇒ 依赖它的 node skipped。

## 演进：改造总清单 S8 — 节点级重试 + 中断（2026-11-29）

**要什么**：`nodes[].retries`（缺省 0，只重试 failed，不重试 skipped/unverified）；
`WorkflowDeps.nodeSignal(nodeId)` 只停该 node，不污染 workflow 级 signal；report 带 `attempt`。

**落法**：
- `execute` 改为 `1..retries+1` 次循环：每次 `subagent/start` + 独立子日志文件名
  （`${subagentId}#attempt-N`，sessionId 仍是原 `subagentId`）——**不复用同一个文件**，否则第二次
  `EventLog.restore` 会把第一次的事件一起读进证据门/复现门。第一次沿用原文件名（兼容既有路径）。
- `nodeSignal` 与 workflow 级 `signal` 用 `AbortSignal.any` 合并；node 级已中止 ⇒ 失败后**不再重试**。
- report 每次尝试都落（`attempt` 1..N）；最终 `workflow/end` 只取最后一次状态。
- 上限 `WORKFLOW_MAX_RETRIES = 10`（`validateWorkflow` + 注册表 schema 同步），防无限重试。

**判据**（`workflow.test.ts`「节点级重试 + 中断」4 条）：retries=1 首次抛错 ⇒ 跑 2 次、report
attempt 1 failed / 2 completed、end completed；unverified 不重试；nodeSignal 只停 b、a 照常；
retries>10 fail loud。


**S5 对抗复审补强（adv-s5f）**：①**真接线**——`RunInput.workflowMaxConcurrency` 覆盖 +
`DALUO_WORKFLOW_MAX_CONCURRENCY`（runner 统一解析，`scripts/config-registry.ts` 已登记旋钮；
CLI/TUI/server/SDK 都走同一 runner）；②非法并发在落 `workflow/start` **之前**拒绝（`maxConcurrencyRefusal`
共享判据，工具层与 `runWorkflow` 同源）——不留半截编排事件；③峰值判据补「5 个 node 都真跑」；
④口径写清：只限「同时在跑的 node 子 run」，不含 node 内工具并发（每个 node 还有 `DEFAULT_MAX_PARALLEL_TOOLS`），
也不占后台子代理的 20 槽；`null` 也 fail loud（不静默当未配置）。

**S7 对抗复审补强（adv-s7f）**：①根锚定 glob（`**/*.ts` 前缀为空）与目录字面量（`src` 覆盖
`src/a.ts`、`src/**` 覆盖 `src`）此前**漏判**，已修 `写集相交`（空基目录 ⇒ 相交；字面-字面加目录前缀；
glob-字面加「字面前缀以字面+/ 开头」）；补 3 条负向判据；②`spec/workflow.md` 的 Out of Scope 原文
「写集冲突检测大罗不做」已与 S7 矛盾，改为「已由 S7 落地（自动加边；仍不做文件级锁）」；③自动边是
**排序**语义，`下游提示` 文案已写明「若只是写集冲突排序边，产出可忽略」；④「b 等 a」补手动闸判据
（不靠微任务序）。

## 演进：改造总清单 S12 — 波次进事件（2026-11-29）

**要什么**：`workflow/start` 带 `waves: string[][]`，宿主进度条能显示「第 N / M 波」，不用自己重跑拓扑；
waves 必须按**加边后的最终图**、且与波间门逐波一致。

**落法**：`computeWaves(spec, maxConcurrency)` 与 `runWorkflow` 的逐批 barrier **同构**——每轮从 `ready`
取前 `maxConcurrency` 个成波，结算后按 `dependents` 顺序补就绪下游；所有 node 视为成功（这是计划的
分母）。批次按 **`nodes` 声明序**（不是结果回显用的码点序）——别拿 waves 与 `results` 直接逐项对齐。工具在 `workflow/start` 前算好并写入（并发取 `deps.maxConcurrency ?? 8`），schema 加可选
`waves`（老日志零迁移）。**orchestrator 层末波不评门**：判据比对 `waves.slice(0,-1)` 与真实 gate 调用序列；**工具层**另有末波终态裁决（见四个边界收口）。

**判据**：`workflow-orchestrator.test.ts`「波次计划」3 条（并发 2 切批 / 写集自动边改变波次 /
waves 与 gate 逐波一致）；`workflow.test.ts`「workflow/start 带 waves」。

## 演进：改造总清单 S13 — workflow 断点续跑（2026-11-29）

**要什么**：`runWorkflow(spec, execute, { resumeFrom?: WorkflowResults })`：已 `completed` 的 node 不重跑，
但它们的产出仍喂下游 `upstream`（否则下游拿到空上下文）。

**落法**：播种 `resumeFrom` 里 status=completed 的结果进 `results`，并把它们的下游 indegree 减掉；
`ready` 过滤掉已有结果的 node；fill 循环再加 `有结果(id) => skip` 兜底。failed/skipped/unverified
的条目忽略（重跑）。工具面 `WorkflowDeps.resumeFrom?: () => WorkflowResults | Promise<WorkflowResults>`
（宿主从上一份 `workflow/end` 读结果），透传 `runWorkflow`。

**判据**：orchestrator 2 条（completed 不重跑且 upstream 非空 / 非 completed 被忽略重跑）+
工具层 1 条（completed node 不派子代理、产出进下游 prompt）。

## 演进：改造总清单 S14 — `WorkflowDeps` 契约补齐（2026-11-29）

**缺口**：`runSubagent` 的声明只有 `{prompt, logFile, tools?, sessionId?, origin?}`，实现里却靠对象展开
传了 `signal`（TS 多余属性检查绕过）；宿主照类型实现就会**漏掉中断**。`cwd` 缺席还堵死 worktree 隔离。

**落法**：契约补 `signal?` / `cwd?` / `roleModel?` / `messageInbox?`；`WorkflowDeps` 增 `cwd?` /
`messageInbox?` 并透传（signal/roleModel 已在 S8/S3 接线）；runner 装配时把会话 cwd 与 messageInbox
传进 deps。`cwd` 让每个 node 能跑自己的 worktree（S7 的第三层强隔离）。

**判据**：`workflow.test.ts`「cwd / messageInbox 透传」；typecheck 覆盖宿主实现面。

**S8/S11 对抗复审补强（adv-s8s11）**：
- **重试日志命名**：把 attempt 拼进字符串 id 会让 `a` 的第 2 次与 node `a#attempt-2` 的第 1 次撞名
  （复刻 ④）。改为 `nodeLogFileName(id, attempt)` 对 `JSON.stringify([id, attempt])` 哈希；补判据。
- **真实中断语义**：真实 runner 在 abort 时是**优雅返回**（不是抛），子日志已有部分事件 ⇒ 证据门会判
  completed。现在 run 返回后先看**合并 signal**：已 abort ⇒ failed（不再重试）；补「优雅中止」判据。
  重试判断同时看 workflow 级 signal；复现记录按 node 只留最后一次尝试。
- **直跑退出码**：S11 把零证据改成 unverified 后，CLI 只认 failed ⇒ 从「非 0」回归成「0」。抽出
  `packages/cli/src/workflow-exit.ts`，failed/unverified 都算未完成；补 3 条判据。
- **spec 分叉**：⑥ 与证据门判定表里「零事件 ⇒ failed」已改为 unverified（S11/D3）。

**S12/S13/S14 对抗复审补强（adv-s12s14）**：
- **S13 生产入口**：`RunInput.resumeWorkflow` + CLI `--resume-workflow`；runner 用
  `续跑结果自日志`（本会话最后一条 `workflow/end` 的 completed）构造 `resumeFrom`。
- **resume 集校验**：只播种「依赖也全部 completed」且 `result !== undefined` 的条目——不向下闭合的
  集合会把下游与待重跑的上游同批执行；无 result 会饿死下游。
- **S14 契约修正**：`resumeFrom` 只属 `WorkflowDeps`（曾误入 `runSubagent` 入参）；
  **不把父 `messageInbox` 透传给 node**（会抢父 steer；node 用自己日志的缺省收件箱）；
  `cwd` 是**会话级/统一指定**，不是 per-node worktree（spec 措辞已改）。
- **S12 消费方**：`trace-tree` 的 workflow span 记 `attrs.waves`（进度条分母）；补 diamond + 并发 1
  与门逐波一致的判据。


## 演进：四个已知边界收口（2026-11-29）

1. **只落会话骨架 / stopReason**：`inspectNodeEvidence` 增 `hasActivity`（除 `session/created` 外是否有
   message/tool 事件）与 `stopReason`。只有骨架 ⇒ `unverified`；有活动但 `stopReason` 非空 ⇒ `unverified`；
   **例外 `verification-missing`** 仍交给证据门判 `failed`（failureKind=evidence-missing）。
   判据：证据门 3 条 + 工具层骨架/budget-turns 各 1 条。
2. **平铺 DAG / 末波 verify**：工具层在 run 后对「本轮执行过、声明 verify、从未被门评估且 completed」的
   node 补跑 `evaluateWaveGate`；**按命令归属**，只把声明失败命令的 node 终态判 `failed`（不整波连坐）；
   resume 播种的 node 不重跑上一轮 verify（否则上游翻红、下游已跑完）。父 run 已中止则不跑。判据：
   平铺 DAG 失败/通过、**不同命令一红一绿只翻红**、resume 上游不翻红 各 1 条。
3. **fatal 半截轨迹**：`runWorkflow` 的致命错改为抛 `WorkflowFatalError`（携带已产出的部分结果，未跑
   node 标 skipped「编排致命错误」）；工具把 `resumeFrom` + run + 末波门包进同一个 try，catch 里补一条
   `workflow/end` 再返回 error——**不吞异常**（G5-42 不变），只是把轨迹收完整。判据：orchestrator
   partial + 工具「start → end」+ resumeFrom 抛错也补 end 各 1 条。
4. **判据强度 / 多进程**：barrier 用例的固定 30ms 睡眠改为「一个微任务 + 一个宏任务」——barrier 下不存在慢机假失败，
   滑动窗口突变会在微任务内起跑、必被抓到。**多进程**：workflow node 经 `runSubagent` 在**同进程**执行，
   `串行写` 与 fileState 都是进程内；跨进程编辑器不在 workflow node 场景内，其外部写由写前 mtime/size/hash
   CAS 兜（存在 read→stat 的跨进程 TOCTOU 窗口，未加跨进程锁，如实记为边界；不做压力验证——没有对应
   生产拓扑）。
5. **如实记的残余**：`hasActivity` 对真实子 run 近乎恒真（最小日志必有 message/user），所以它主要抓
   「截断/手改到只剩骨架」的日志；边界① 的实质收益来自 `stopReason`。`verification-missing` 例外依赖
   mutation 检测（只认 write/edit/multiedit，**bash 改文件仍是既有洞**）。末波门对「非验证形状 / 带管道」
   命令只留痕不执行（`unverifiable` 非 blocking），这类 verify 仍不会真跑。

## 演进：工具身份层收口（2026-11-29，发版前）

**病根**：把「身份」编码进字符串、又在四处各写一份归一化——路径（process cwd vs 会话 cwd、绝对/相对、
`\`/`/`、`.`/`..`/尾斜杠）、glob（字面前缀/基目录/否定）、结果状态（status vs 魔法前缀）。拼写错误只是
表象；真正的失败是「同一个东西在不同层有不同写法」。

**① 路径/写集唯一归一化**（`packages/core/src/agent/path-identity.ts`）：
- `normalizePath(raw, cwd)`：会话 cwd → 绝对、`/` 分隔、消 `.`/`..`、折叠斜杠；幂等。
- `normalizeWriteGlob` / `writeSetsIntersect`：写集归一与相交（根 `**`、目录字面量、字面 vs glob）。
- **消费方**：`tool-dispatch` 的 `filePaths` 在进门之前归一（gate/readSet/fileState/工具用**同一个键**，
  修 S1 的 multiedit 相对路径 miss）；`validateWorkflow` 的写集加边调 `writeSetsIntersect`（S7 单一来源）。
- 判据：`path-identity.test.ts`（幂等/`..`/`\`/glob 相交）+ `file-path-gate.test.ts`（相对 edits + 会话 cwd
  ⇒ gate 命中绝对 readSet；旧实现键不一致会误拒）。

**② 报告裁决唯一入口**（`packages/core/src/session/subagent-report.ts`）：
- `reportVerdict(event)`：**有 `status` 用 status**；老日志没有 status 才按 `__evidence_unverified__` /
  `__evidence_missing__` / `__verify_not_reproduced__` / `__subagent_error__` / `__verifier_error__` 回退。
- `trace-tree` 等展示消费方只调它，不再各自 `startsWith`。正常回复恰好带前缀但 status=completed ⇒ completed。
- 判据：`subagent-report.test.ts` + trace-tree 的老日志前缀映射。

**③ `WorkflowDeps` seam 矩阵**（谁生产 / 谁消费 / 为什么可选）：

| 字段 | 生产方 | 消费方 | 可选理由 |
|---|---|---|---|
| `annotate` | 宿主装配 | 所有事件 | 无（必填） |
| `runSubagent` | 宿主装配 | 每个 node | 无（必填） |
| `subagentTools` | 宿主装配 | 工具子集解析 | 缺省=继承全部 |
| `runCommand` | 宿主（既有 bash） | 波间门/复现门/末波门 | 缺省=门不跑（逃生阀） |
| `definitionsFile` | runner（projectWorkflowsFile） | 注册表动作 | 缺省=注册表动作返回「未装配」 |
| `maxConcurrency` | runner（RunInput/env） | `runWorkflow` | 缺省=内核 8 |
| `nodeSignal` | 宿主（SDK） | 每次 node 尝试 | 缺省=只有 workflow 级 signal |
| `cwd` | runner（env.cwd） | 子 run env | 缺省=子 run 继承 runner 默认 |
| `resumeFrom` | runner（`RunInput.resumeWorkflow`） | `runWorkflow` | 缺省=全量重跑 |
| `runSubagent.signal` | workflow 合并 signal | 子 run | 宿主实现需支持 |
| `runSubagent.roleModel` | node.model | 子 run 模型 | 缺省=子代理缺省模型 |
| `runSubagent.messageInbox` | **契约保留，默认不透传** | 无（避免 node 抢父 steer） | 可选；要 node 级收件箱需独立 inbox |

**残余（如实记）**：`messageInbox` 仍只有契约没有默认生产；S13 resumed 节点仍跳过证据/复现门（信任宿主）；
S3 零工具仍只是「零装配目录」不是最小权限。这些需要产品决策/新接缝，不在本次发版内顺手改。
