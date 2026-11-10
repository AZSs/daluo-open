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
（`agent/workflow/orchestrator.ts:129-140`）一直在，但**没有任何东西能产出那个 failed**。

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
  `verificationTools` 的构造（`agent/runner.ts:900-915`）取自**同一份常量表**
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
  > **2026-09-23 更新**：那件已作为**下文「node 交付复现门」**落地（`verifiedBy` 就是上游要的「worker 声称的
  > 命令」；上游复用的**记忆化 tsc 机器**在本仓仍无对应物，故本仓只复用**裁决表**，不复用那台机器）。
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

## 演进：波间门（G5-47 第二件，2026-09-23）

### Problem Statement

波与波之间**没有验证兜底**：`runWorkflow` 的每轮批量（`agent/workflow/orchestrator.ts:111-157`）只负责
「依赖满足就派、失败就级联 skip」，**没有任何东西去检查这一波到底留下了什么**。事故形态（上游
`Tianshu-harness/src/agent/wave-gate.ts:2-6` 的原话）：大计划一口气执行，波与波之间没有任何验证兜底，
**等最后一波跑完才发现前面的波早就把功能改丢了**。daluo 现有两门都够不到这里：**完成门**
（`session/scheduler/steps/completion-guard.ts:227-258`）只管**主控自己**改过文件；**证据门**（上一节）管
**单个 node 自己有没有验过**（读的是 worker 的日志）——两者都不是**主控在波边界上跑真命令**。

### 参考语义（逐条带上游真实行号）

| 上游语义 | 出处 |
|---|---|
| 触发点：`executePlan` 完成**一个非末波**后立即评估门禁 | `wave-gate.ts:8` |
| 检查三族：**scoped tsc**（changed files 记忆化）+ **test-presence**（新代码堆到阈值却零测试）+ **该波声明的验证命令** | `wave-gate.ts:8-10`、`:134-157`、`:159-181`、`:183-191` |
| **声明的自由文本不能直接当 shell 跑**：只有能解析成安全 argv 的白名单命令才执行，其余记 `unverifiable` **留痕不执行** | `wave-gate.ts:9-10`、`:43-48`、`:185-188` |
| **`blocking unverifiable`**：tsc 超时/未跑完、零测试 ⇒ **拦下一波**——「没验证过 ≠ 验证通过」 | `wave-gate.ts:27-29`、`:142-150`、`:171-177` |
| 判定公式：`passed = 无 failed ∧ 无 (blocking ∧ 非 passed)` | `wave-gate.ts:195` |
| 失败 ⇒ 存**会话级 store** ⇒ **下一波 dispatch 入口硬拦**（抛错） | `wave-gate.ts:11`、`:50-67` |
| **自愈复评**：被拦时重新评估已存记录（主控可能已直接改好代码），通过则放行并更新 | `wave-gate.ts:12-13` |
| **changedFiles 来自 worker 自报、可伪造** ⇒ 先过**磁盘存在性过滤**，不存在的"测试文件"不许让门放行 | `wave-gate.ts:162-169` |
| 逃生阀：`RIVET_WAVE_GATE=0` 整体禁用 | `wave-gate.ts:14` |

**与上一节（证据门）的分工**（本片存在的唯一理由）：证据门读「**worker 自己**跑过并通过了真验证」；
波间门是「**主控自己**在波边界跑真命令」。若波间门也退化成读日志，就与证据门重复 ⇒ **它必须真的执行命令**。

### Solution

- **波的定义 = 每轮批次**（`orchestrator.ts` 每轮 `Promise.all` 的那一批）。**不新增严格拓扑分波**：spec 原句
  「拓扑分波」与实现（**滑动窗口**——node 一就绪即补位，`maxConcurrency=8` 时批次会混层）本就有口径差，
  那是另一条（`TODO.md` 的 `G5-52`「波次执行」那半），本片只落**逐波验收**那半。
- **命令来源**：`WorkflowNodeSchema` 新增**可选** `verify?: string`（`session/event/schema.ts:441-446`）。
  本波命令 = 该批 node 的 `verify` **去重**。**不声明 ⇒ 门不跑**——这就是本片的**逃生阀**（声明式 opt-in，
  比 env 开关更细粒度；上游用 env `RIVET_WAVE_GATE=0`，daluo **不新增配置面**）。
- **准入 = 形状闸（既有表）**：`isVerificationCommand`（`completion-guard.ts:160-163` 的验证形状表；
  该函数**内部**已先剥引号内容防误命中，`:161`——本仓不重做这一步）。不匹配 ⇒ `unverifiable`，
  **不执行**，留痕——这条直接对上上游「声明的自由文本不能直接当 shell 跑」（`:9-10`）。
- **通过判定也复用既有函数**：`isGenuinePass(output, exitSemantics, falseGreen)`
  （`completion-guard.ts:137-139`，与完成门/证据门**同源**）⇒ 「否定退出码」非通过、「假绿（exit 0 + 0 passed）」
  记 `unverifiable`（既不算通过也不算失败，G5-48）自动落进既有语义；工具返回 `kind: 'error'`
  （未跑完/超时）⇒ **blocking unverifiable**（「没验证过 ≠ 验证通过」）。
- **执行**：经**既有 bash 工具**（`agent/tools/bash.ts`）真跑——**不新造第二套命令执行策略**；且**不传
  `sandbox.workspace`**（`bash.ts:72`：`useSandbox` 只在传了才挂档）——与「只跑白名单验证形状」同语义
  （验证命令不需要沙箱档位，也不需要网络）。
- **判定与拦截**：daluo 版的 `blocking` = 命令**未跑完/超时**（「没验证过 ≠ 验证通过」）。不过 ⇒
  **余下未运行的 node 全部 `skipped`**（理由带门失败摘要），workflow 结束——**不静默放行**。拦截点在
  `runWorkflow` 的「批次完成 → 派下一批」之间（**注入式 seam**，调度器仍是纯函数、可单测）。
- **末波不评估**（对齐上游 `:8` 的「非末波」）：末波之后没有「下一波」可拦，收尾由完成门与证据门负责。
- **自愈复评（有界一次）**：被拦时**立即复评一次**（重跑命令），通过即放行并记「复评通过」。

### 边界（如实记未覆盖）

- **复评退化为「立即复评」**：上游是在**下一次 dispatch** 时复评（主控可在被拦与重试之间**自己把代码改好**）；
  daluo 的 workflow 是一次性 foreground run，**没有那个间隙** ⇒ 复评只对 flaky/环境类失败有效。
- **不做 scoped tsc 记忆化机器**（上游 `typecheck-gate.ts` + `runChangedFilesTypecheckOutcomeMemo`，含 5 分钟预算）：
  本仓类型检查是仓级脚本，按 changed files 收窄 + 记忆化是独立一片。
- **不做 test-presence 门**（上游 `:159-181`）：阈值表与「什么算测试文件」要另行拍板，本片不造第二套。
- **不做独立 gate 事件与会话级 store**（上游 `setWaveGate`/`getWaveGate`/`formatWaveGate`，`:50-67`、`:204-211`）：
  本仓的 run 是一次性的，门结果经**工具返回汇总**与 `workflow/end` 的逐 node 结果已可审计；
  **不为审计性新造事件类型**。
- **门跑的命令不经 tool-dispatch，故不触发 policy**（**已知缺口，如实记**）：`AgentRunner` 手里**没有**
  policy（policy 是 dispatch 步骤的职责，见 `agent/tool.ts:33` 的 `shell` 元数据消费方），所以本门走的是
  「形状闸 + bash 工具本体」，**不过** `DEFAULT_FORBIDDEN` / 档位 DSL 那一层。上游的等效物是
  `parseVerifyCommand` 的 token 字符集 + argv 形状双重校验（`:43-48`）；本仓**不新造独立的命令解析器**，
  该缺口登记待另片（要么把 policy 传进 runner，要么让门的命令也走 dispatch）。
- **不重跑 worker 声称跑过的命令**（那是硬门族另一件「主控侧重跑」，见**下文「node 交付复现门」**）：
  本门跑的是**波声明的**验证命令。
- **形状表是「词边界」匹配 ⇒ 关键词必须落在命令位**（**2026-09-23 写判据时实测出来的口径**）：
  `DEFAULT_VERIFY_PATTERNS` 每条都要求前导是行首/空白/`;&|(`，故 `npx my-test-runner` 这类
  「关键词藏在 `--flag` 或包名里」的写法**不命中**（`make -f <Makefile> verify` /
  `npm run verify …` / `npx vitest run …` 命中）。后果：模型若这么声明，本门判 `unverifiable` 且
  **不执行、不拦**（fail-open）——**但不是静默**：留痕行会随工具汇总回到模型
  （`❓ … 非验证形状命令——不执行`），据此可自重写成标准形态。
  **`node --test` 已收进表（2026-11-10，两门一起拍板）**：它原先是这条口径的典型反例
  （`test` 前导是 `-`），由评测 `eval/suites/real/01` 跑出后果 —— 纯 `node:test` 项目
  （`package.json` 无 `scripts`）**永远拿不到「已验证」**，完成门判 `verification-missing` 且
  提醒模型两次去换命令（实测白烧 5 轮 / 9.7 万 prompt token）。现在它是一条**独立模式**
  （认 `--test` / `--test-only` / `--test-concurrency=1`，不认 `node <脚本>`）。
  这里改的是**共用表**，所以两门一起变 —— 正是上一版写的「若将来要收，须与完成门一起拍板」。
  判据在 `completion-guard.test.ts`（正反两面）与 `workflow-wave-gate.test.ts` ④
  （样本已从 `node --test <path>` 换成 `node <脚本>`，仍钉「形状表不是『声明了就一定跑』」），
  两处都**变异验证过**。

### Testing Decisions

判据钉在**真被消费的那份数据**上：**workflow 工具返回给模型的汇总** + **`workflow/end` 与 `subagent/report` 事件**。
手法：真 `AgentRunner` + 脚本化 `LlmClient`（**不手写事件、不绕过 dispatch**）+ **真 bash 工具**
（不传 `sandbox.workspace` ⇒ 无 seatbelt 依赖，本机嵌套也稳）+ 临时目录里的**真标记文件**
（「命令真跑了」用**可同步观测的副作用**证明，不用"日志里有一行"）。

★ 六条：①★ 本波声明的 `verify` **真跑且失败** ⇒ 余下 node 全 `skipped`（不静默放行），工具汇总可见门失败原因；
②`verify` 通过 ⇒ 后续波正常执行（**正例对照**，防「一律拦」）；③**不声明 `verify` ⇒ 门不跑、不拦**（不误伤）；
④**非验证形状命令** ⇒ 记 `unverifiable` 且**未执行**（副作用缺席）、也不拦——两种都钉：自由文本
（`echo hi > 标记文件`）与**命令里一个验证关键词都没有**（`node <脚本>`；样本原先是 `node --test x.mjs`，
2026-11-10 起它命中了，见上条「边界」）；
⑤**复评**：第一次失败、复评通过 ⇒ 放行（自愈）；⑥拦截理由落到 `workflow/end` 的 skipped node 上（真被消费）。
（判据里的 `verify` 统一用 `make -f <Makefile> verify`：`make` 在**命令位**命中形状表，recipe 真跑真脚本、
真写标记文件、真按 mode 退 0/非 0——「命令真跑了」由副作用证明。）

**契约影响**：`workflow/start` 的 node 增加**可选** `verify` 字段（向后兼容——不声明即旧行为）。

## 演进：node 交付复现门（G5-47 第三件，2026-09-23）

### Problem Statement

证据门判的是「**worker 自己**在日志里跑过并通过了真验证」——但那条通过**是不是可复现的**，没人核。
`inspectNodeEvidence` 取出的 `verifiedBy`（`agent/workflow/evidence-gate.ts:63`）此前**只用于判定**：
它证明了「worker 声称跑过并通过」，而**主控从未亲手跑过它**。上游事故形态的原话
（`Tianshu-harness/src/agent/worker-write-gate.ts:5-12`）：worker 自报 `verification` 元数据、转录审计也查过，
但**主控侧没有任何东西对着 worker 的树真跑一遍验证**。

同时补一个**覆盖洞**：波间门只在**非末波**的波边界评估（`agent/workflow/orchestrator.ts:145` 的条件是
「还有 node 没结果」）⇒ **单 node 工作流（只有一个波、也就是末波）永不触发门**——即使 node 声明了 `verify`，
也**没有主控跑过任何命令**，只剩证据门在读 worker 自己的日志。本门挂在 **node 粒度**（不是波粒度），
因此**自然覆盖末波**。

### 参考语义（逐条带上游真实行号）

| 上游语义 | 出处 |
|---|---|
| 触发：**每个 worker 返回后**（不是波边界），在**worker 自己的树**里 | `hands-session.ts:292-307` |
| 跑的是 **worker 自报的命令** `result.verification.command`（不是计划声明的） | `worker-write-gate.ts:77`、`:84`、`hands-session.ts:307` |
| **复用波间门那台机器**（`evaluateWaveGate({ wave: -1, … })`）——**不新造第二套 runner** | `worker-write-gate.ts:10-12`、`:80-86` |
| **只读 worker（无 changedFiles）⇒ `skipped`，不跑码门** | `worker-write-gate.ts:71-74` |
| 失败 ⇒ 折回结果：`status/evidenceStatus = 'failed'`、证据进 `risks`（交主控裁决） | `worker-write-gate.ts:141-155` |
| `falseGreen` = worker 声称通过但主控门失败（单独记账） | `worker-write-gate.ts:107-114` |
| 上游还配了「**同一个 worker 有界修复一轮**」（`repairCount`）——**本片不做**，见「边界」 | `worker-write-gate.ts:17-19`、`hands-session.ts:309-331` |
| 逃生阀：`RIVET_WORKER_WRITE_GATE=0` | `worker-write-gate.ts:44-47` |

**与已落两门的三轴差**（本片存在的唯一理由）：

| 轴 | 证据门 | 波间门 | 本门（复现门） |
|---|---|---|---|
| 跑不跑命令 | **不跑**（只读 worker 日志） | 跑 | 跑 |
| 跑哪条 | — | **主控事前声明**的 `node.verify` | **worker 自己声称跑过并通过**的那条（`verifiedBy`） |
| 粒度 / 覆盖 | 每个 node | **每波**，且**只非末波** | **每个 node**（**含末波**） |

### Solution

- **数据来源零新增**：`inspectNodeEvidence` 已返回 `verifiedBy`（`evidence-gate.ts:63`）——它就是上游要的
  「worker 自报的命令」。**取出来天然是验证形状**：`successfulVerifications`（`completion-guard.ts:192`）
  已用 `isVerificationCommand` 过滤过 ⇒ **本门不再加第二道形状闸**（重复判是漂移源）。
  这条前提由判据 ④ 钉住（主控真跑的那条 = worker 日志里那条）。
- **裁决与波间门同源**：把波间门的 `verdictOf`（`agent/workflow/wave-gate.ts:36-50`）**export** 后复用
  ⇒「未跑完/超时 ⇒ `failed`」「假绿 ⇒ 拦」「否定退出码 ⇒ `failed`」三条语义自动一致。
  本片对 `wave-gate.ts` 的改动**只有 `export` 关键字**（零位移；理由同 `isGenuinePass` 那次）。
- **判定**：`recheckNodeDelivery({ evidence, runCommand? })` 三态——

  | 实况 | 裁决 |
  |---|---|
  | 没改过需验证的文件（`verifiedBy` 缺失 ⇒ 只读 node） | `not-run` —— **不适用码门**（对齐上游 `:71-74`） |
  | 装配方没给命令执行器 | `not-run` —— 门不跑（逃生阀，与波间门**同一份注入**） |
  | 跑完且裁决 `passed` | `reproduced` |
  | 跑完但裁决非 `passed` | **`failed`** —— 理由点名命令与失败原因 |

- **拦截点**：`tools/workflow.ts` 的 node 执行处、**证据门判定之后**。failed ⇒ 落 `subagent/report`
  （前缀 `__verify_not_reproduced__:`，与 `__evidence_missing__:` / `__subagent_error__:` 同形）
  ⇒ 本 node `failed` ⇒ **下游 node 自动级联 `skipped`**（既有传播机制，无需新逻辑）。
- **留痕**：真跑过复现的节点进一份 **`复现记录`**，与波间门的 `门记录` 一起附在**工具汇总**里
  （模型真读到的那份数据）——过了也留痕，不是静默跳过。
- **执行器复用**：`deps.runCommand` = 调用方装配的**那份 bash 工具**（与波间门同一份，`agent/runner.ts:712-715`），
  **不新造第二套命令执行策略**；**不传 `sandbox.workspace`** ⇒ 无 seatbelt 依赖。

### 边界（如实记未覆盖）

- **不做有界修复一轮**（上游 `worker-write-gate.ts:17-19` + `hands-session.ts:309-331`）：门失败 ⇒ 本 node
  `failed` 交回主控，**不自动重派**。本仓已有 `WorkflowNode.task` 可构造修复 prompt，「无任务书」不再是理由
  ——纯属**切片**（重派要合并两次结果、要定幂等与预算边界），留给下一片。
- **不做 `falseGreen` 单独记账**（上游 `:107-114` 的两个布尔）：本仓没有 `WorkerResult` 那层结构化结果可挂；
  「worker 声称通过但复现不过」这一事实**由失败理由本身承载**（点名命令 + 原因）。
- **不复用波间门的执行结果**（同一波里两条门可能跑到同一条命令）：两次执行的**观测时刻不同**——复现门在
  该 node 返回时跑，波间门在本波**全部** node 跑完之后跑，中间其它 node 可能改了文件 ⇒ **结果不可互相替代**
  （不是冗余，是两次不同状态的观测）。为此付出的成本（同一条命令可能跑两遍）如实记账；上游同样不去重。
- **重跑有副作用，但不扩大风险面**：这条命令**已经**被 worker 在**同一棵树**上执行过一次，主控再跑一遍不引入
  新的执行面——这比波间门干净（波间门的命令是**模型事先声明的自由文本**，此前从未执行过）。代价是**耗时翻倍**，
  逃生阀 = 不注入 `runCommand`（与波间门同一开关）。
- **门跑的命令不经 tool-dispatch，故不触发 policy**：与波间门**同一个已知缺口**（上一节已记），本片不新造解析器。
- **只覆盖 bash 工具走过的验证**：worker 若用 `verify_work`（独立验证者会话）而非自己跑命令，
  `inspectVerification`（`completion-guard.ts:188` 只认 `tools.bashTool`）看不到 ⇒ `verifiedBy` 缺失
  ⇒ 本门 `not-run`。该形态由完成门/证据门的 `requireIndependent` 那条轴管，**不在本门范围**。

### Testing Decisions

判据钉在**真被消费的那两份数据**上：**workflow 工具返回给模型的汇总**（含 `复现记录`）与
**`subagent/report` / `workflow/end` 事件**。手法照上一节：真 `AgentRunner` + 脚本化 `LlmClient`
（**不手写事件、不绕过 dispatch**）+ **真 bash 工具** + 临时目录夹具。

**本节的夹具必须让 worker（子代理）自己先改文件再跑验证**——上一节的子代理只回文本，取不到 `verifiedBy`；
因此这里按**会话**分派回放序列（按请求体里的用户消息是「父任务原话」还是「node.task」来认是谁），
并把「跑了几次」记成**可同步观测的计数器文件**（不靠时序）。

★ 六条：①★ **worker 自报的通过不可复现 ⇒ 本 node `failed` + 下游级联 `skipped`**，理由点名那条命令与失败原因
（不静默放行）；②**可复现 ⇒ `completed`**（**正例对照**，防「一律判死」）；③**只读 node（没改过需验证的文件）
⇒ 不重跑**（副作用计数只有 worker 那一次）；④★ **主控跑的是 worker 自报的那条、不是 node 声明的 `verify`**
——node 声明 `Y`、worker 日志里跑的是 `X`，断言 `X` 被跑两次、`Y` 只被跑一次（**命令来源搞反就会红**）；
⑤**未注入命令执行器 ⇒ 门不跑、不拦**（逃生阀；本条的装配面无法在不摘掉子代理 bash 的前提下只摘主控执行器，
故落为**模块级**判据并如实标注）；⑥**复现那次跑出假绿（`exit 0` 却自称零用例）⇒ 不算复现**，
理由点名「没验到东西」——同时证明本门与波间门**裁决同源**。

**契约影响**：无新增字段与事件类型。`WorkflowDeps.runCommand` 的语义从「波间门的执行器」扩为
「**主控侧所有真跑命令的门共用的一份执行器**（波间门 + 复现门）」；`wave-gate.ts` 的 `verdictOf`
由内部函数变为导出（行为不变）。

---

# 演进（2026-10-14 第 102 批）：「代码模式」今天不做（`G2-25`，只读裁定）

条目是「**代码模式**：模型写一段 JS 代替 N 次工具调用（+ 沙箱与资源预算）」、来源记的是
`codex/codex-rs/code-mode-runtime/src/v8_init.rs` 与 `opencode/packages/codemode`。核对后**不做**，
三条理由都落在本仓已写死的取向上（而且第一条就把卖点抵消掉了）：

1. **上游那两件是独立子系统，不是「薄薄一层」**：codex 那侧是**嵌一个 V8 isolate**（`v8_init.rs`），
   opencode 的 `packages/codemode` 是 **6,436 行**的包。本仓**零依赖**取向（`spec/tech-stack.md`）下，
   「嵌一个 JS 引擎」不是加一层封装，是把一个引擎连它的沙箱语义一起接进来。
2. **它的卖点正好是绕开我们唯一的围栏**：代码模式要「在**进程内**直接调工具」（模型写的 JS 里调
   `callTool(...)`）。而本仓的沙箱是 **OS 级**（seatbelt / bwrap，`spec/sandbox.md`）——模型写的代码
   要碰世界，就必须**过那道围栏**；进程内的工具 API 恰恰是**绕过它**的那条路。这与「不再有第二条
   执行缝隙」这条结构门（`interactiveShell` 那片刚钉过：沙箱只有一处缝隙）直接冲突。
3. **「写一段程序替你干 N 件事」这件事在 OS 围栏里已经能做**：`write_file` + `bash`（`node script.js`）
   就是同一个需求，而且它**如实受档位与沙箱约束**（`read-only`/`workspace`/`danger-full` + seatbelt/bwrap）。
   缺的只是「进程内直接调工具 API」那一层 —— 见第 2 条。
4. **声明式等价物已经在，而且更可审计**：`workflow`（`spec/workflow.md`）就是「一次声明多条操作」的形态 ——
   确定性并行 fan-out + 依赖 join + **事件溯源可回放** + 交付证据门/复现门。它的收益（省往返）与代码模式
   同源，但**可审计、可暂停、可回放**，而模型写的 JS 只有「跑完才知道它干了什么」。

**触发条件**：真出现「工具往返次数成为瓶颈」的现场时再谈 —— 第一步是**量一次**（一个任务的工具轮数、
往返占的 token 比例），然后**扩大 `workflow` 的表达力**（条件分支 / 循环 / 节点间数据传递），
而不是引一个 JS 求值沙箱。**判据**：本条是纯裁定（无代码），判据在它所引用的四处 ——
`spec/tech-stack.md`（零依赖）、`spec/sandbox.md`（OS 围栏）、`interactiveShell` 那条结构门
（沙箱只有一处缝隙）、以及 `workflow` 自己的那组判据（DAG/证据门/复现门）。

---

# 演进（2026-10-14 第 113 批）：依赖边**真的**当数据管道（`G5-18`）+ 中断传播（`G5-21`）+ 编排簇五条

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

两条都属「听起来该做、取证后不该做」那一类。取证口径是**本仓自己的会话日志**（dogfooding 的证据集）：
`<cwd>/.daluo/sessions` 下 **78 个会话文件 / 1090 条 assistant 消息 / 1255 次工具调用**，逐行 JSON 解析统计。

### 使用分布（这是两条结论的共同前提）

| 维度 | 实测 |
|---|---|
| `workflow` 工具调用 | **0 次**（`workflow/start` 事件 0 条、`workflow/end` 事件 0 条） |
| `subagent` 工具调用 | 1 次（`subagent/start` 事件 33 条 —— 异步路径每次调用会多发几条） |
| `verify_work` 工具调用 | **32 次**（`verify/verdict` 事件 32 条） |
| 主力工具 | `bash` 562 / `read_file` 292 / `grep` 62 / `multiedit` 50 |

**注意这不是「工具没装配」**：`enableWorkflow: true` 在 run / chat / tui / server / mcp 五个入口**全都开着**
（`run.ts:401`、`chat.ts:178`、`tui/session.ts:220`、`server.ts:1347`、`mcp-agent.ts:149`），
`createWorkflowTool` 在 `runner.ts:762` 无条件注册。**能力在、工具在描述面里、就是没被用**。
（这一条必须写清：否则下一轮会把「0 次」读成「没装」。）

### `P1-49`（per-node 重试 / journal 缓存 / 精确 resume）—— **不做**

- 《编排簇五条》的 `G5-19` 早就把触发条件写死了：「真出现『一次编排跑一半崩了、重跑要把已完成的
  再烧一遍』的实测」。**这个实测至今为零** —— 一次编排都没跑过，谈不上崩在半路。
- 更重要的是**修法本身有方向性风险**：resume 的正确形态必须是**显式 opt-in**。若按「同 DAG 自动复用
  上一次的 node 产出」，工作区早已变化时会静默返回**基于旧状态的结论** —— 那是本仓最忌讳的失败形态
  （静默给出看似可信的陈旧结果）。而显式 opt-in 的 resume，在没有使用者的前提下只是一条没人走的路。
- 「per-node 重试」同样不做：现在 node 失败会**级联 skipped 并把原因回给模型**，由模型决定重派还是
  改计划 —— 这是比自动重试更诚实的形态（自动重试会把失败的语义盖掉，且每次重试都是一个真子 run 的钱）。

### `P1-55`（确定性 host 校验 + **LLM 兜底** + 重校验闭环）—— **机械那半已足，LLM 兜底不做**

- 机械侧**已经三件**：证据门（`evidence-gate.ts`）、波间门（`wave-gate.ts`）、复现门（`recheck-gate.ts`）
  ＋ 假绿模式表（`false-green.ts`）。
- 条目所谓「LLM 兜底」**其实已经在产品里**，只是挂在另一条路上：`verify_work` 是**独立验证子代理**
  （自己的 session、只读 + shell 工具面、绝不默认通过），真实使用 **32 次**。
- 机械门判红的现场统计：`subagent/report` 里带机械前缀的只有 **1 条**，内容是
  `__subagent_error__: LLM request timeout after 1000ms`（超时，不是门的裁决）；
  `__evidence_missing__` / `__verify_not_reproduced__` 作为**事件载荷**出现 **0 次**。
  ⇒ 没有可观测的**误红**样本 ⇒ 「兜底」没有要兜的东西。
- 方向性：LLM 兜底的作用是「机器判红后请 LLM 再审」。它的收益是救误红，代价是把**确定性判定**
  变成**可被说服的判定**。误红样本为零时，这是纯代价。

### 重估条件（都可机械检索，不靠回忆）

- **`P1-49`**：日志里出现 **≥5 次 `workflow` 调用**，且其中 **≥1 次** 有 `workflow/start` 而无
  `workflow/end`（中断/崩溃）。届时的最小修法是给工具加**显式** `resumeFrom: <workflowId>`，
  从日志读该 id 的 `subagent/report` 当已完成产出 —— **不做自动匹配**。
- **`P1-55`**：出现 **≥1 次**「机械门判 `__evidence_missing__` / `__verify_not_reproduced__`
  但人工核查其实是真绿」。届时也只加**复核**（原判定保留、复核结论并列），不替换机械判定。

---

## 演进：项目级流程注册表（`workflow-defs`，2026-11-09）

### Problem Statement

`workflow` 工具的 DAG 是**单次 run 内的入参**：`workflow/start` 已把完整定义写进会话日志（持久化这层其实具备），
但下一次会话要跑同一套编排，**只能模型重新写一遍 nodes + dependsOn** —— 没有任何入口把「这套编排」存下来、
增删改、按名字复跑。缺的不是「动态定义」（那早已有），而是**复用边界**：编排没有成为可寻址的资产。

对照：mastra 的 Dynamic workflows 走「JSON 定义 → 校验 → 持久化到 `workflowDefinitions` 域 → 重启水合 →
同一执行 API」。取它的**三段式**，不取它的形状。

### Solution

**判据**：「删掉它，agent 还能不能跑完一轮」—— `enableWorkflow=false` / 一条流程都不注册就是这个状态的持续验证。
注册表是**旁路增强**，不是内核责任。

**形状仿 MemoryLog（不是 storage domain）**：

- `cwd/.daluo/workflows.jsonl` 是**独立领域日志**（append-only 事件 `workflow-def/defined` / `workflow-def/removed`），
  当前态由**全量重放 fold** 算出 —— 重启水合零额外机制、不存第二份「当前状态」、可回放审计。
- **独立日志而非会话事件**：注册表要**跨会话**复用，会话日志每会话一份，放进去就复用不了。与记忆日志同一划法
  （`MemoryEvent` 从不是 `SessionEvent`）⇒ 事件词汇表（45 type 双向棘轮）**零影响**。
- **不照抄 mastra 的 `workflowDefinitions` 域**：那层的存在理由是 6 个 store 适配器（mongo/pg/mysql/libsql/spanner/mssql）
  与 sdk 的 CRUD 消费面。本仓单机、无多后端 —— 造 domain 抽象会得到一个 ownerless abstraction。
  `MemoryLog.restore(file)` 就是本仓既有先例：一个文件即全部。

**三段式在本仓的映射**：

| mastra | 本仓 |
|---|---|
| JSON 定义 | `workflow({ action: 'define', name, nodes, dependsOn })` |
| 校验 | 结构（`WorkflowDefinitionSchema`，node 复用 `WorkflowNodeSchema` 并收窄为 trim 后非空）→ 名字（非空 / ≤64 / 无首尾空白）→ 语义（复用编排器 `validateWorkflow`：重复 id / `WORKFLOW_MAX_NODES` / 依赖存在 / 环） |
| 持久化 | `appendEventLine`（`log-io.ts` 同一套纪律：版本头 + 单次 write + fsync + 失败回滚 + torn tail 隔离） |
| 重启水合 | `readWorkflowDefinitions(file)` = `loadEventLines` + fold（无缓存、无迁移） |
| 同一执行 API | `workflow({ name })` 读到定义后走**与内联完全相同**的 `validateWorkflow` + `runWorkflow` |

**工具面不膨胀**：注册表 CRUD 并入既有 `workflow` 工具，`action` 分派（`run` 缺省 ⇒ 既有调用方零改动）。
`name` 与 `nodes` **互斥**：按名跑注册流程 vs 内联给 DAG，二选一（同给即报错，不猜）。

**装配面**：`WorkflowDeps.definitionsFile`（runner 传 `projectWorkflowsFile(cwd)`）。缺省 ⇒ 四个注册表动作
返回明确错误「未装配」，**内联 nodes 不受影响**（不静默假装有注册表）。

**CLI 消费面**（`daluo run --workflow <name>`，细节见 `spec/b1-cli.md` 的同名演进节）：直跑注册流程，
**不经模型** —— `RunInput.runWorkflow` → runner 装配好工具后直接执行（`workflow/direct-run.ts`），
不进 scheduler。日志里只有编排轨迹（`workflow/start` → `subagent/*` → `workflow/end`），没有 `message/user`；
node 失败按日志真相（`workflow/end.results`）给非 0 退出码。

### 边界（如实记未覆盖）

- **只有项目级**，没有全局注册表：流程定义绑定项目的检查/发布命令等，跨项目复用价值未取证；
  重估条件是出现「同一套编排在多个项目里重复注册」的现场。
- **覆盖是显式语义**：同名 define = 新事件（旧版本留盘可审计），返回 `replaced` 让回告区分「更新」与「注册」。
  **不做**原地改写、不做 revision 字段 —— 事件序即版本序。
- **删除是墓碑**：`workflow-def/removed` 也是事件，「删过什么」可审计；`remove` 未知名字报错（暴露记错名字，
  不幂等静默）。
- **条目上限 200**（`WORKFLOW_DEF_MAX`）：新名字超限即拒；**覆盖已有名字不受限**（上限不挡更新）。
- **不引入参数化 / 变量插值 / 条件分支 / 循环**：沿用本文件既有 Out of Scope；注册表只沉淀**纯 DAG**。
  需要按场景变化的编排，仍由模型每次给内联 nodes。
- 读侧坏行沿用 `log-io.ts`：中间坏行 throw（逻辑脏数据必须暴露）、末行 torn tail 容忍丢弃。
- 注册表**不参与**会话回放：它是装配期旁路数据，`workflow/start` 仍记录当次实际执行的 DAG（run-by-name
  也记展开后的定义）⇒ 回放不依赖注册表当前内容。

### Testing Decisions

- `packages/core/test/agent/workflow-registry.test.ts`（10 例）：fold 后写者胜 / 墓碑 / 复活；define → 重读等价
  （水合零机制）；append-only 行数（覆盖不清旧事件）；结构非法**不落盘**；语义校验三条（重复 id / 缺依赖 / 环）；
  名字校验四态；上限（满额拒新名字、覆盖豁免）；remove 墓碑与未注册报错；中间坏行 throw + 末行残行容忍。
- `packages/core/test/agent/workflow-defs-tool.test.ts`（8 例）：`list` 空表引导；define 落盘 → 另一实例（= 新会话）
  `run + name` 真跑注册那份 DAG（断言 `workflow/start` 的 nodes/dependsOn）；同名「已更新」；名字非法不落盘；
  未注册报错；`name`+`nodes` 互斥；`remove` 后跑不到；未装配 `definitionsFile` 四动作全报错且内联不受影响。
- 守卫生效面：`log-io.ts` 的 `JSONL_LOGS` 登记第 4 条（kind `workflow`，七条纪律逐条表态），
  `jsonl-logs.test.ts` 的穷尽守卫会因漏登记而红；CLI `doctor` 的 `collectLogLocations` 同步新增落点。
- CLI 直跑（`daluo run --workflow <name>`）：`packages/cli/test/workflow-cli-e2e.test.ts` 4 例 —— 真跑
  （日志形状 + **主控 0 次请求**）、未注册 42、与 prompt 互斥 42、缺值 42；
  `packages/core/test/agent/workflow-direct-run.test.ts` 3 例（成功透传 / 工具 error 必抛 / 信号透传）。

## 演进：注册表进策展面 —— 宿主侧的 `createWorkflowRegistry`（2026-11-10）

### Problem Statement

上面那节把注册表做成了「可跨会话复用的资产」，但它对**宿主**不可见：`defineWorkflow` /
`removeWorkflow` / `readWorkflowDefinitions` 三个函数在 `internal.ts`（无兼容承诺），
裸签名又是以 `file` 为第一参数——那是本仓的路径约定（`<cwd>/.daluo/workflows.jsonl`）。
于是嵌入 daluo 的宿主只有三条路：①让模型调工具（不确定，它是 LLM）；②自己拼那个路径
（**第二份口径**，还跳过全部校验）；③fork CLI 子进程（丢掉 SDK 的意义）。

`spec/sdk-surface.md` 的策展判据①是「嵌入 daluo 绕不开的」——「自己管理流程资产」正落在这条上：
SDK 的目的是省掉复杂编程，而不是把确定性编排的能力留给模型碰运气。

### Solution

策展面新增一个入口，形状是**按 cwd 拿对象**，不是摊裸函数：

| 导出 | kind | 理由 |
|---|---|---|
| `createWorkflowRegistry(opts?: { cwd? })` | value | 唯一入口：路径是它的实现细节（`WorkflowRegistry.file` 只读暴露用于排查） |
| `WorkflowRegistry` | type | `define` / `remove` / `list` / `get` 四个方法 |
| `WorkflowDefinition` | type | 宿主读写定义的类型 |
| `WORKFLOW_DEF_MAX` / `WORKFLOW_DEF_NAME_MAX` | value | 上限是宿主该知道的（凑满 200 条时它要能自己清理） |

**不复制任何判据**：四个方法全部委托 `defineWorkflow` / `removeWorkflow` / `readWorkflowDefinitions`
——校验（zod → 语义 → 上限）、fold、覆盖语义、落盘纪律只有一份实现。`list` 按名字排序（宿主做
diff/渲染要稳定），`get` 未注册回 `undefined`（与 `list` 一致：读不到不是错误）。

**不做执行**（如实划界）：这里只管资产。跑一套流程要么让会话里的模型调 `workflow({ name })`
（走完整装配：工具面 + 子代理 + 事件记账），要么用 CLI `daluo run --workflow <name>`。
在此处加 `run()` 就要连带背上子代理装配与事件记账，那是**产品装配**（`setupSession` 的职责），
不是契约——同 `spec/embedding-sdk.md` 的 Out of Scope。

**cwd 口径（裂缝已闭合，2026-11-10）**：注册表位置由 `createWorkflowRegistry({ cwd })` 定，会话侧
`workflow` 工具的位置由 `RunInput.env.cwd` 定（`runner.ts` 装配时刻算）。两者**必须一致**，否则宿主会
「注册了、模型却说找不到」。原先只有「宿主自己记住 `run({ env: { cwd } })`」一条路——正是
「别让客户做复杂编程」要消掉的那件事。

现在 `CreateAgentSessionOptions` 有了 `cwd`（缺省 `process.cwd()`）：

- 工厂算一次 ⇒ 会话只读字段 `AgentSession.cwd` ⇒ 每次 `run()` 自动作为 `env.cwd` 透传；
- 宿主把它同一个值交给注册表：`createWorkflowRegistry({ cwd: session.cwd })`，两处无从漂开；
- `env` 是**逐键合并**（`{ ...opts.run.env, ...runOpts.env }`）：`run({ env: { date } })` 不会吞掉
  工厂级 `gitStatus`，更不会吞掉 cwd；
- 显式 `env.cwd` 仍**逐 run 优先**（运行中换目录是既有能力，`working-directory/change` 在边界根内
  切执行基点）；会话字段只是缺省值，不夺走覆盖权；
- 老路仍认：`run: { env: { cwd } }` 的会话会被反向采纳为 `session.cwd`（`opts.cwd` 未给时）。

**为什么是「一个来源」而不是「两处都支持」**：`env.cwd` 在 runner 里有 10+ 个消费点（仓库文件计数、
git 事实、workflow 注册表、技能发现、子代理隔离工作树、权限边界根、系统提示词「工作目录」行、
工具根解析）。宿主漏传一次，就会有一半能力悄悄跑在 `process.cwd()` 上——这种「少了一个参数、产品
照跑」的形态正是本仓最忌讳的。把它收进工厂，宿主只需知道一件事。

### Testing Decisions

- `workflow-registry.test.ts` 追加 2 例：①按 cwd 定位文件（`file` 断言即「宿主不自己拼路径」的判据）
  + define/list 排序/get/覆盖 `replaced`/remove + **与底层读函数同源**（封装层没有自己的投影）；
  ②校验不因换入口而松：成环定义 `ok:false` 且**不落盘**。
- 变异：把 `projectWorkflowsFile(cwd)` 换成 `${cwd}/workflows.jsonl` ⇒ 第①例红（路径口径有分辨力），
  还原后 12/12 绿。
- 结构门沿用：`sdk-surface.test.ts` 第③条（策展面 ⊆ 内部面）要求 `internal.ts` 由「只导纯读函数」
  改成 `export * from registry.ts`；`api-surface.json` 快照 356 → 361（可评审 diff）。

### Testing Decisions（cwd 收口，2026-11-10）

`agent-session.test.ts` 加 4 例，判据都在**真实路径**上：

1. **端到端**：`createWorkflowRegistry({ cwd: dir })` 注册一条流程 → `createAgentSession({ cwd: dir })`
   → 模型调 `workflow({ action: 'list' })` → 从 `tool/result` 的文本里读到「已注册流程（1）」。这是
   「cwd 真到了 `env.cwd`」的行为判据，不是「有没有传」的浅断言。
2. **逐键合并**：工厂 `run: { env: { gitStatus } }` + `run('问', { env: { date } })` ⇒ 入参 env 三键俱全。
3. **显式优先**：`run({ env: { cwd: other } })` ⇒ 用 `other`，且 `session.cwd` 不被改写。
4. **旧行为不变**：不给 cwd ⇒ `process.cwd()`；`run: { env: { cwd } }` 老路仍被采纳。

变异（三处，各自只红对应那条）：

- 去掉 `run()` 里的 cwd 填充 ⇒ 第 1 条红，且实际读到的是「注册表为空」——正是这条裂缝的真实形态；
- `env` 改成整块替换（`runOpts.env ?? opts.run?.env`）⇒ 第 2 条红（`gitStatus` 被吞）；
- cwd 改成无条件覆盖 ⇒ 第 3 条红。

**第一版判据是假的**（如实记）：第 2 条原本只断言 `{ date, cwd }`，把合并改成整块替换仍然绿——
因为 cwd 的填充是独立一步，整块替换后又补回来了。加上 `gitStatus` 这个只存在于工厂 env 的键才有
分辨力。这就是「变异不红先怀疑判据没有增量」的那一类。
