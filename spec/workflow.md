# workflow 声明式 DAG 编排（工具对齐批次 6）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 dsh agent-team（声明式任务 DAG + `blockedBy` 依赖边 + `foldTeam` 回放）、Tianshu（依赖失败合成 skipped 不静默丢弃）。契约演进加入 `workflow/start` + `workflow/end` 事件。

## Problem Statement

agent 面对「多个独立子任务 + 依赖关系」时，串行 subagent 慢、LLM 手动协调依赖易错（上游 claudecode/codex 的「并行靠模型自觉」已证不可重放）。需要 workflow：**声明式 DAG**（nodes + dependsOn），确定性调度器并行 fan-out + 依赖 join + 失败传播。

## 关键决策

1. **编排结构 = 纯数据 DAG**（`WorkflowSpec`：nodes + dependsOn），非脚本（dsh workflow 的「模型写 JS」= 命令式，否掉）、非硬编码状态机（Tianshu starflow 违反三原则③）、非 LLM 隐式决策（claudecode/codex 不可重放）。对齐三原则③「声明式编排」。

2. **确定性调度器**（`agent/workflow/orchestrator.ts`，纯函数可单测）：`validateWorkflow`（node id 唯一 + 引用存在 + **无环**，环 → fail loud）→ 就绪队列 + 并发上限驱动的**滑动窗口**批量派发（每轮 `Promise.all` 跑一批；node 一就绪即补位）→ 每轮结束 join → 下一轮。**失败传播**：node 失败 → 依赖它的 node 合成 `skipped`（不 execute），结果保留（绝不静默丢弃——Tianshu 的 join 语义）。
   > ⚠️ **2026-09-23 更正**：本条原文写「拓扑分波（每波 = 依赖全完成的 node）→ 波内并行 → barrier join → 下一波」，
   > **与实现不符**——实现是**滑动窗口**（`orchestrator.ts:111-157`）：`ready` 队列里谁就绪谁补位，
   > **批次不保证等于拓扑层**（`maxConcurrency=8` 时一波的剩余 node 会和下一波的就绪 node 混在同一批）。
   > 所以「波」在实现里 = **每轮批次**，波间门（见下方演进节）就挂在这个边界上；
   > 要做真正的**严格拓扑分波**是另一件事（`TODO.md` 的 `G5-52`「波次执行」那半）。

3. **事件溯源（可回放）**：`workflow/start`（DAG 完整定义）+ `workflow/end`（完整结果含 skipped）进日志；node 执行复用 `subagent/start` + `subagent/report`（`subagentId = \`${workflowId}/${nodeId}\`` 规范名寻址关联）。fold 对 workflow 两事件 **case 忽略**（对齐 subagent——只记日志可审计、不投影主 messages；结果经 `tool/result` 返回 LLM）。调度器自身的拓扑队列/当前波是**进程内运行态**（豁免——崩溃重跑 workflow，已完成 node 结果仍在日志）。

4. **workflow 工具工厂注入**（对齐 subagent 的 deps seam）：`createWorkflowTool({ runSubagent, annotate, subagentTools })`。单层防递归：`enableWorkflow` 默认 false（子代理工具集无 workflow，同 subagent 防线）。

6. **主动引导**（对齐 subagent 的 capability 机制）：workflow 工具标 `capability: 'workflow'`，request-step 检测后装配 `WORKFLOW_PROMPT`（「多独立任务 + 依赖关系用 workflow 一次声明 DAG，比逐个 subagent 更确定」）——否则 LLM 只从 tool description 被动发现，不会主动想起声明式编排（形同虚设）。配套 workflow.smoke 真 key 验收（主代理自主调 workflow，防糊弄）。

5. **硬闸（codex 三重硬闸启示）**：node 数上限 100 超限 fail loud（编排错误 fatal）；波内并发上限 8 = **软节流**（排队，非报错——防一波大量 node 打爆并行度）；`maxConcurrency < 1` fail loud。

## 契约影响

`workflow/start` + `workflow/end` 事件（schema + fold case 忽略 + spec/session-event.md + 测试同 commit）。

## Testing 判据

拓扑分波正确（无依赖并行 / 有依赖串行）；环 fail loud；依赖失败 → 下游 skipped；node 数超限 + `maxConcurrency<1` fail loud；并发上限软节流（排队）；workflow 工具真跑「2 并行 + 1 依赖」事件序列 `workflow/start → subagent/start|report ×N → workflow/end`；单层防线。

## Out of Scope

条件/循环（脚本式，回到命令式）；异步续轮 / 进程崩溃 resume（v1 foreground await）；workflow 嵌套（单层）；写集冲突检测（codex 靠 prompt 自觉，大罗不做）；持久 roster（v1 一次性 DAG 执行）。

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
| `G5-52` 波次执行 + 逐波验收 | **已收口（形态已更正并落定）**：调度器是**滑动窗口**（`ready` 队列谁就绪谁补位，`maxConcurrency=8`），所以「波」在实现里 = **每轮批次**；**逐波验收** = 波间门（`8216457`）挂在这个边界上：主控在波边界**真跑**该波 node 声明的 `verify`，不过则余下未运行的 node 全 `skipped`（不静默放行）。**严格拓扑分波不做**：它换不到新能力（门的语义已由「每轮批次」承载），只多一层调度复杂度。**触发条件**：真出现「批内含跨层 node 导致门语义不对」的实例 |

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
- `[]` = 显式零工具 ⇒ error（不可执行；要继承就别声明）；
- 未知工具名 ⇒ error 并点名 + 列出可用工具；
- 非字符串/空名 ⇒ error（不再静默丢掉那一项）；
- 装配方没给 `subagentTools` 却声明了 tools ⇒ error（不假装「继承全部」）；
- 合法子集按**声明顺序**取（重复名去重）。

### ⑥ 证据门：零事件不是「只读交付」

**缺口**：`nodeDeliveryVerdict` 用 `if (!evidence.mutated) return completed` 把「只读 node」与
「日志一个事件都没有」并成一条分支；`EventLog.restore` 对 ENOENT 返回空日志不抛。且 `workflow.ts`
读的是工具自己拼的 `logFile`，忽略 `runSubagent` 返回的 `RunOutput.logFile`——注入方写别处时，
证据门/复现门读到空日志，三道门同时失效且不报异常。

**落法**：
- `inspectNodeEvidence(events, logFile?)` 返回 `eventCount` 与 `logFile`；
- `eventCount === 0` ⇒ `failed`，理由点名「子会话日志没有任何事件（路径）」；
- `workflow.ts` 一律读 `RunOutput.logFile`（子 run 自报的落点）作为证据来源；
- 有事件但无文件改动 ⇒ 仍按只读 node `completed`（不误伤探索型 node）。

**判据**（`workflow-orchestrator.test.ts` / `workflow.test.ts` / `workflow-evidence-gate.test.ts`）：
①toString 的级联 skipped / 中断收尾 / 波间门三形态各有自有结果；`__proto__` 报自有错误而非「有环」；
⑤空数组 / 错名 / 非字符串 / 无工具面四形态都 error 且不落 `subagent/start`，合法子集按声明顺序；
⑥返回不存在的日志 ⇒ node failed 且下游 skipped；返回别处坏日志 ⇒ 读的是返回值（报 corrupt，不是 completed）。
