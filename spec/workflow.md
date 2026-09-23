# workflow 声明式 DAG 编排（工具对齐批次 6）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 dsh agent-team（声明式任务 DAG + `blockedBy` 依赖边 + `foldTeam` 回放）、Tianshu（依赖失败合成 skipped 不静默丢弃）。契约演进加入 `workflow/start` + `workflow/end` 事件。

## Problem Statement

agent 面对「多个独立子任务 + 依赖关系」时，串行 subagent 慢、LLM 手动协调依赖易错（上游 claudecode/codex 的「并行靠模型自觉」已证不可重放）。需要 workflow：**声明式 DAG**（nodes + dependsOn），确定性调度器并行 fan-out + 依赖 join + 失败传播。

## 关键决策

1. **编排结构 = 纯数据 DAG**（`WorkflowSpec`：nodes + dependsOn），非脚本（dsh workflow 的「模型写 JS」= 命令式，否掉）、非硬编码状态机（Tianshu starflow 违反三原则③）、非 LLM 隐式决策（claudecode/codex 不可重放）。对齐三原则③「声明式编排」。

2. **确定性调度器**（`agent/workflow/orchestrator.ts`，纯函数可单测）：`validateWorkflow`（node id 唯一 + 引用存在 + **无环**，环 → fail loud）→ 拓扑分波（每波 = 依赖全完成的 node）→ 波内并行 → barrier join → 下一波。**失败传播**：node 失败 → 依赖它的 node 合成 `skipped`（不 execute），结果保留（绝不静默丢弃——Tianshu 的 join 语义）。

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

**起因（真跑观察）**：站点重做时 5 个章节页**互不依赖**，但单跑仍逐章串行——查下来工具**在场**
（`run.ts:160-161` 开了 `enableSubagent`/`enableWorkflow`），是**指引把用途写窄了**：
原 `SUBAGENT_PROMPT` 只说「并行探索不同文件/方案」，`WORKFLOW_PROMPT` 只说「多个独立子任务 + 依赖关系」，
**没覆盖「多工件产出」这一类**（多页面/多文件/多模块文档——各工件彼此独立，正是 fan-out 的形态）。

**补法（两处，各一句话）**：
- `SUBAGENT_PROMPT`：加「**多工件产出**（彼此独立的交付物）也用它 fan-out——每个子代理产一个工件、父级只定约定与验收」，
  并**写明反例**「**单个工件内部的步骤天然串行**，拆出去只会多一层信任跳转，别拆」。
- `WORKFLOW_PROMPT`：加「多工件产出同理：一批独立交付物用 nodes 并行；有依赖的（如总览依赖各章）加 dependsOn 让调度器 join」。

**为什么反面也写**：本章这类「取锚点 → 抽逐字摘录 → 写一页 → 跑闸 → 抽查」是**单工件**，
父级必须自己核每一条引用（独立验证 ≠ 免核验），拆成子代理只多一层信任跳转、省不下核心工作——
所以指引必须同时说清「什么时候该拆、什么时候不该拆」，否则会催生无谓的 fan-out。

## 演进：node 交付证据门（G5-47 第一件，2026-09-23）

### Problem Statement

**node 的 `completed` 此前只代表「子代理那次 run 没抛错」**——`agent/tools/workflow.ts:115-123`
的 `try { await deps.runSubagent(...) ; return {status:'completed'} } catch { failed }` 就是全部判定：
子代理**改了什么文件、改完有没有验过**，主控侧**零核验**。它回传的 `result.reply` 是自由文本，
与「我干完了」这句话之间没有任何可核验的差别。

这与本仓已有的完成门（`session/scheduler/steps/completion-guard.ts:227-258`）**不重叠**：那道门
保护的是**主控自己**（主控改过非文档文件必须有成功验证）；一旦主控把改动**派给子代理**去做，
主控自己没动过文件 ⇒ 那条判据不触发 ⇒ **worker 的交付零门**。上游对这类缺口的措辞很直白：
「nothing on the main side actually RE-RUNS verification against the worker's tree」
（`Tianshu-harness/src/agent/worker-write-gate.ts:5-12`）。

事故形态（上游 `Tianshu-harness/src/agent/wave-gate.ts:2-6`）：大计划一口气执行，波与波之间
没有任何验证兜底，**等最后一波跑完才发现前面的波早就把功能改丢了**。daluo 的
`runWorkflow` 有同样的形状——「node failed → 下游级联 skipped」的传播机制
（`agent/workflow/orchestrator.ts:120-131`）一直在，但**没有任何东西能产出那个 failed**。

### 参考语义（逐条带上游真实行号）

| 上游语义 | 出处 |
|---|---|
| **条件矩阵**：只读 worker（无 changedFiles）→ 跳过码门；门失败 → 同一个 worker 有界修一次；门 blocked（tsc 超时等环境问题）→ 交回主控且**不记能力惩罚**；声明 `exit 0 + 0 passed` → `declaredFalseGreen`，**永不 `passed`** | `worker-write-gate.ts:14-29` |
| **只读 worker 不跑码门**（`result.changedFiles.length === 0` → `outcome: 'skipped'`） | `worker-write-gate.ts:71-74` |
| **失败/阻塞的判定次序**：failed 压过 blocked（真失败是 worker 可行动的；单 blocked 是环境中立） | `worker-write-gate.ts:99-105` |
| **不得换模型、不得换人**（修复复用同一个 runAgent 闭包） | `worker-write-gate.ts:27-28` |
| 「**让"自报通过"无法直接变成交付**」——硬门族的共同目的 | `.scratch/agent-gap-research/E-tianshu-source-map.md:79`、`:233` |

**诚实标注**：E 报告把四件（主控侧重跑 / 波间门 / 证据门 / 归因交付门）并列为「门禁族」，本片
**只落其中「证据」这一件**，且落点是 **workflow 的波间**（见下）。上游 `agent/evidence-gate.ts`
本体的语义是**另一件事**（「agent 产结论前有没有亲手碰过实物证据」的轨迹级模式识别，喂它的
美德结算系统 `virtue-settlement-hook.ts:30,73`）——daluo 没有该底座，**不移植**，避免造空壳。

### Solution

**证据不是 worker 自报的，是主控从 worker 自己的会话日志里机械提取的。**

- **复用同一张表**：`inspectNodeEvidence` 直接调完成门的 `inspectVerification`
  （`completion-guard.ts:227-258`：成功改动 → 最后一次需验证改动 → 其后是否有**真通过的**验证）
  与 `lastMutatedFiles`（`:267-279`）。**不新写一份判据**——那必然与完成门漂移。
  「真通过」同样复用 `isGenuinePass`（`:137-139`：非 error + 无否定退出码 + 无假绿）。
- **工具面同源**：`mutationTools: [WRITE_FILE, EDIT, MULTIEDIT]` + `bashTool: BASH`，与主控侧
  `verificationTools` 的构造（`agent/runner.ts:881-896`）取自**同一份常量表**
  `agent/tools/names.ts`。
- **判定（三态，落在 `agent/workflow/evidence-gate.ts` 的 `nodeDeliveryVerdict`）**：
  | node 实况 | 判定 |
  |---|---|
  | **没改过非文档文件**（只读活） | `completed` —— **不适用码门**（对齐上游 `:71-74`） |
  | 改过 + 其后有真通过的验证 | `completed` |
  | 改过 + 其后**没有**真通过的验证（含只跑出假绿） | **`failed`** —— 理由写明缺什么 + 怎么办 |
- **拦截点**：`tools/workflow.ts` 的 node 执行处。主控**手里就有子日志路径**（`:111` 的
  `logFile`），读完 `EventLog.restore(logFile).snapshot()` 即可核验——**不需要新增跨层接缝**。
  判 failed 时按既有约定落 `subagent/report`（前缀 `__evidence_missing__:`，与旁边既有的
  `__subagent_error__:` 同形），**下游 node 自动级联 skipped**（既有传播机制，无需新逻辑）。

### 边界（如实记未覆盖）

- **不做有界修复一轮**（上游 `worker-write-gate.ts:17-19` 的 ONE bounded repair）：daluo 的 node
  没有 `WorkOrder` 那种可重派的结构化任务书，重跑要重新构造 prompt 并合并两次结果——那是另一片。
  本片只做**核验 + 拦截**（不静默放行），修复由主控看到 failed 后自己决定。
- **不做主控侧重跑**（上游真正 RE-RUN 验证）：本片判的是「worker 自己**跑过并通过**了真验证」，
  **不是**「主控再跑一遍 worker 声称的命令」。差别有意保留：重跑有副作用（耗时长、可能改状态），
  且上游的重跑复用的是它自己的 wave-gate 记忆化 tsc 机器，daluo 无对应物。
- **不做 GREEN/YELLOW/RED 归因交付门**：上游依赖 TaskLedger + OwnershipLedger +
  VerificationAttribution 三本账（`delivery-gate-v2.ts:1-20`），daluo 无此底座。
- **不提供 kill switch**（上游有 `RIVET_WORKER_WRITE_GATE=0`，`:44-47`）：本门的开关就是
  `enableWorkflow` 本身（缺省关，见「关键决策 4」）。

### Testing Decisions

判据钉在**真被消费的那两份数据**上（本仓口径：解析结果不算证据）：**workflow 工具返回给模型的
汇总** 与 **`subagent/report` 事件**。手法照 `workflow.test.ts:107-140`：真 `AgentRunner` +
脚本化 `LlmClient`（**不手写事件、不绕过 dispatch**——2026-09-22 G5-48 那次的教训）。

★ 四条：①node 改过文件却无成功验证 ⇒ **failed 且下游级联 skip**（不静默放行）；
②node 改过文件且跑过成功验证 ⇒ `completed`（**正例对照**，防「什么都不做所以过」）；
③node 没改文件 ⇒ `completed`（不误伤探索型 node）；④failed 时 `subagent/report` 落证据缺失标记。
