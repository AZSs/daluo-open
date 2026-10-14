# A3 子代理/多 agent（并行探索执行）

> 状态：**accepted（实现验证 2026-09-09）**。roadmap 阶段 A A3——主 agent 派子代理并行探索不同文件/方案，汇总结果完成任务。
> 侦察结论（2026-09-08）：**机械基础已就位**——EventLog 独立文件（子代理=独立 session）、AgentRunner.run async 纯函数（Promise.all 并行跑多个子代理）。缺的核心：**subagent 工具**（主代理调子代理跑子任务）+ **契约 subagent 事件**（主会话记录发起与结果）。

## Problem Statement

当前 agent 只能自己一步步做事——面对"探索多个文件/对比多方案"的任务，它串行 read/edit，慢且视野窄。需要**子代理**：主 agent 派 N 个子代理并行探索各自范围，汇总结果继续。锚点（roadmap）：主 agent 能派子代理并行探索不同文件/方案，汇总结果完成任务。

## Solution

**最小落地**（非大架构重写——基础已就位）：
1. **subagent 工具**：主代理调它，输入子任务（prompt）+ 子工具集 → 复用 `AgentRunner` 跑**独立 session**（独立 logFile）→ 返回子代理最终 reply 给主代理。
2. **契约 subagent 事件**：主会话 append `subagent/start`（发起子代理）→ `subagent/report`（子代理结果回主）——主会话日志完整记录子代理生命周期（演进法则加入，可审计可重放）。
3. **主代理 fork 决策** = 它自主决定调 subagent 工具（工具即决策，无需专门决策点）。

### 领域语言

**子代理（subagent）**：主代理派出的独立 agent——独立 session（独立 EventLog）+ 复用 AgentRunner 跑子任务，返回结果给主代理。
**fork**：主代理调 subagent 工具发起子代理。
_Avoid_: 子代理共享主会话状态（独立 session——隔离；结果经 subagent/report 回主）。

## User Stories

1. 作为主 agent，我想调 subagent("探索 a.ts", {tools:[read,grep]}) 派子代理并行探索，以便不串行拖慢。
2. 作为核心，我想子代理跑独立 session（独立 logFile），以便隔离不污染主会话。
3. 作为核心，我想主会话 append subagent/start + subagent/report 事件，以便子代理生命周期可审计可重放。
4. 作为主 agent，我想拿到子代理最终 reply 继续，以便汇总结果完成任务。

## Implementation Decisions（敲定）

### 1. subagent 工具（工厂——依赖注入 + 装配在 AgentRunner.run）

subagent 工具要跑子代理（AgentRunner）+ 落主会话事件——这些依赖（llm/decision/主 log）只在本 run 内齐全，工具纯 input 拿不到。故：
- **工厂依赖注入**（同 read-first 门由 dispatch 装配的模式）：`createSubagentTool(deps)`，deps 为
  `{ runSubagent, annotate, subagentTools? }`——**不直接吃 llm/decision**：
  - `runSubagent({prompt, logFile, tools?})`：跑子会话。装配方注入复用 AgentRunner 自身 run（解 subagent→runner 循环依赖：subagent.ts 不 import AgentRunner，仅 type-only import RunOutput）。
  - `annotate(event)`：向主会话落 subagent 事件。装配方注入，串行补 sessionId/seq/ts。
  - `subagentTools`：子代理可用工具全集；工具 run 内按 `input.tools` 名字子集过滤（缺省全 subagentTools）。
- **装配在 `AgentRunner.run`**（非 daluoTools 静态数组——subagent 不是纯工具，依赖 llm/decision/主 log 运行时才有）。RunInput 加 `enableSubagent?: boolean`（**默认 false**）→ 主会话（CLI run/chat）设 true。**嵌套防线即默认位**：子代理 run（subagent 工具内部发起）不传 enableSubagent → 子代理工具集无 subagent → 天然单层防递归，无需在工具集里手剥。

```ts
// runner.run 内（toolsMap 建立后）
if (input.enableSubagent) {
  toolsMap.subagent = createSubagentTool({
    annotate: makeAnnotator(log),          // 串行 append 到主 log
    subagentTools: input.tools,            // 子代理继承主工具集（不含 subagent——装配动态加，不在此列）
    runSubagent: ({ prompt, logFile, tools }) => this.run({
      prompt, sessionId: `sub-${Date.now()}`, logFile,
      llm: input.llm, decision: input.decision, tools,
      ...(input.autoCompact ? { autoCompact: input.autoCompact } : {}),
      // 注意：不传 enableSubagent → false → 子代理无 subagent 工具（单层）
    }),
  })
}
```

- 子代理复用主代理的 llm/decision/policy（装配传同一份），独立 session（持久 `SUBAGENTS_DIR/<subagentId>.jsonl`，对齐异步 subagent 的 session 目录——**子会话真相（完整事件流）保留可审计**，进程死即灭由 OS 清理 tmpdir，不 mkdtemp+rm 丢弃）。
- 子代理工具集缺省主代理全部（装配 `subagentTools: input.tools`）；LLM 可在调用时以 `input.tools` 名字子集进一步限定。
- 返回子代理最终 reply（AgentRunner.run().reply）；error 路径回 error result 由主 LLM 决策。

### 2. 契约 subagent 事件（演进法则加入）

```ts
// schema.ts SessionEvent union 加：
// subagent/start: { subagentId, task }         — 主代理发起子代理
// subagent/report: { subagentId, result }      — 子代理结果回主
```

- **落盘时机**：subagent 工具 run 内经 `annotate` 落——run 子代理前 append subagent/start（发起即留痕：子代理中途崩溃也可审计），run 后 append subagent/report（成功 result=子 reply；灾难失败仍落 report 带 `__subagent_error__` 摘要——保 start/report 成对）。
- **串行化（关键）**：`executeCall` 并行跑多个 subagent 工具时，各 run 内直接 `log.append` 会并发读 `snapshot().length` 算 seq → 撞 EventLog seq 单调。故 `makeAnnotator(log)` 用 **promise chain** 串行——seq 在排队后按最新末尾计算。dispatch 的 append 段在段1（Promise.all 工具执行）后才算 seq 基，二者不相交。
- **fold 投影**：subagent 事件**只记日志不投影**（主会话 messages 不需要子代理中间态，结果经 report 文本回主）。fold case = 忽略（返回 state 原样）。契约演进防线：union 加成员 fold never 收窄 → 已加 case，测试断言不投影。

### 3. 主代理 fork 决策

工具即决策——主代理在任务中自主决定调 subagent（对并行探索有好处时）。无需专门决策点/step。

## Testing Decisions

- **测什么**：subagent 工具跑独立 session + 事件顺序 + 主拿结果 + 契约事件 + 单层防线。
- **在哪测**：
  - `packages/core/test/agent/subagent.test.ts`（6 用例）：
    ① 单元（注入 stub runSubagent/annotate）：start 先于 run、report 后于 run、success 返回子 reply；
    ② 单元 error：runSubagent 抛错 → 仍落 report（错误摘要，成对可审计）+ error result；
    ③ input.tools 子集只把命中工具传子代理；
    ④ makeAnnotator 串行：并发 annotate 同 log → seq 单调连续不抛（EventLog.append 校验 seq——落成即证未撞车）；
    ⑤ E2E（AgentRunner enableSubagent + mock LLM 四段主/子）：主调 subagent → 子真实 AgentRunner 跑 read_file → 主 log 事件序列
       `created/user/assistant(subagent 调用)/subagent/start/subagent/report/tool/result/assistant`，subagentId 成对一致，子任务文本只进子 log（独立 session 隔离）；
    ⑥ E2E 单层：子代理调 subagent → error「未注册」（enableSubagent 不继承）。
  - `packages/core/test/session/event/schema.test.ts`：subagent/start + report parse + 缺 subagentId fail loud。
  - `packages/core/test/session/fold.test.ts`：subagent/start+report 不改变投影（忽略 case）。
  - `packages/core/test/agent/subagent.smoke.test.ts`（skipIf !DALUO_LLM_API_KEY，同 llm.smoke 门控）：真 LLM 主代理引导下调用 subagent → 主 log 记 start/report + 主回复引用子代理读到的内容（防糊弄：非"工具存在但主代理不用"）。
- **mock LLM 主/子共享无需分流**：子代理 run 阻塞主代理（工具 run await 子），fetch 天然按序——sequencedLlm 响应序列即主/子交错时序。
- **seam 确认**：createSubagentTool 依赖注入（runSubagent/annotate 可独立 stub）+ 契约事件 fold。

## Out of Scope

- **嵌套子代理**（子代理再派子代理——v1 单层：enableSubagent 默认 false，子代理工具集无 subagent）。
- 子代理并行上限/编排（主代理自主调几个——LLM 决定，不强制）。
- 子代理共享内存/共享状态（独立 session 隔离）。
- 子代理专门配置（不同 model/prompt）——**已作废（2026-09-19，R9）**：见 `spec/subagent-roles.md`
  （具名角色：persona + 工具白名单 + 可选 model；装配方声明，模型只能按名选，不能改内容）。
- 子代理会话目录的清理/归档策略（v1 持久在 OS tmpdir 的 `SUBAGENTS_DIR`，进程死即灭由 OS 清理；CLI 级归档/按龄清理后续）。

## Further Notes

- **A3 最小落地关键**：AgentRunner 复用 + 契约事件——不引入子代理运行时/池/编排框架（基础已够）。防糊弄：真实冒烟验证主代理派子代理并行探索（非"工具存在但主代理不用"）。
- **与 A4 记忆衔接**：子代理结果经 subagent/report 回主会话——主会话可积累子代理知识（A4 显式项目记忆的候选来源）。
- hack 边界（A2 教训）：子代理也可能为完成任务走捷径——子代理 run 复用 AgentRunner → request-step 自动加 AGENT_SYSTEM_PROMPT（验证行为基线），子代理继承系统指引。
- **装配点归属**：subagent 不在 daluoTools 静态数组（非纯工具），由 runner.run 按 enableSubagent 动态装配——核心能力完整交付，CLI 一层只是开启位。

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

## 演进：嵌套运行的进度转发（2026-09-15）

**问题（真跑实测）**：子代理与验证者的嵌套 run **不转发** `onToolCall`/`onToolResult`——只有 peer 转发
（`runner.ts` 里 peer 那一支早就接了）。后果是长嵌套跑（验证者实测 16–37 分钟）期间 CLI **一片空白**：
用户只看到父级停在 `⚙ verify_work`，不知道里面在干什么。

**决策**：两处都转发（`runSubagent` 与验证者 run），**与 peer 同一做法**——不新增回调、不发明前缀，
就是同一条进度流（父级自己的工具调用与嵌套的混在一起，如 `⚙ read_file …`）。
成对信息也照旧：`onToolResult` 带成败（失败不静默）。

**为什么不加「来自子代理」的前缀**：CLI 的进度行是「正在做什么」的实时提示，不是审计（审计在事件日志：
`subagent/start|report`、`verify/verdict`）。加前缀要改回调契约与所有消费方（TUI/server），
换来的只是视觉区分——**先不做**，真嫌混再按现场证据加。

## 演进：**子代理的 worktree 隔离**（`isolation: 'worktree'`，2026-09-22，G5-07，`8c5cbdc`）

> 原语在 `spec/workspace-worktree.md`（`G3-26`）：`createWorktree` / `listWorktrees` / `resetWorktree` /
> `removeWorktree` + 八类具名错误。本节只说**接线**与**生命周期**。

**为什么**：并行委派的两个子代理会互相覆盖文件——父仓里两笔改写都「成功」，**没有任何东西拦得住**。
上游口径：claudecode 把 `isolation: "worktree"` 做成子代理的一等参数，**结束回传 worktree 路径**
（`.scratch/agent-gap-research/G-cc-codex-opencode.md` §3#30）。

**怎么接（本笔先查清的约束，别照抄成「传个 cwd 就完了」）**：
- `read/write/edit` 收的是**绝对路径**、**不消费 `cwd`**；真正的 `cwd` 消费者是 **bash / terminal /
  git-commit**，而它们的 `cwd` 由 **policy 在 pre-execute 里注入（父仓 cwd）**。
  ⇒ 只把 `env.cwd` 传给子运行**不够**：子代理的 `pwd` 还会是父仓。
- 故加一层 `withIsolatedCwd(tools, wt)`：在 dispatch 之后、工具真正执行之前把 `cwd` 覆盖成 worktree。
  这是**唯一**不必改 policy/装配链条的地方（`policy` 实例是全 run 共享的，给它做 per-subagent cwd 要动装配面）。
- `runSubagent` 额外把 `env.cwd = wt` 传进子运行——**只带 `cwd`、不继承父的 `gitStatus`**
  （那是父仓的事实，抄过来就是假的；runner 见到 `env.cwd` 且无 gitStatus 会按新目录重算）。
  这一半管的是「**子代理以为自己在哪里**」（动态 context 块的 `工作目录：<cwd>`），
  与工具层那一半（「它实际在哪里」）**必须同时成立**，否则两者分裂（有判据钉这条）。

**生命周期（谁删、何时删——这条最容易出事）**：
- **跑完干净 ⇒ 自动删**（不留空壳）；
- **有改动 ⇒ 保留**并**回传路径**（`[隔离工作树：<path>] **有改动，没有丢东西**——看一眼后
  `daluo worktree remove <id> --force` 清理`）。**绝不自动删有改动的 worktree**——那等于静默丢掉
  子代理的全部产出。
- **失败也收尾**（脏了就保留）：失败不等于产出可以丢。
- 后台路径同款，收尾说明写进 reply（`task_list` 查得到）；启动文案里就先给出路径。

**fail loud，不静默降级**：要隔离却隔离不了（不是 git 仓库 / 建不出来 / 装配方没给工作区根）⇒ 返回
`{kind:'error'}` 且**不把子代理跑起来**。悄悄「不隔离地干」正是隔离要防的事。

**判据 7 条 + 变异 5 条**（`core/test/agent/subagent-isolation.test.ts`；与 `workspace-worktree.test.ts`
的 16 条分开数）：
- 判据：★建出 worktree + `runSubagent` 收到它的 cwd + **干净则自动删** / ★**真跑**隔离子代理里的一条
  bash 写出的文件落在 worktree、父仓没有（有改动则保留 + 回传路径）/ ★不是 git 仓库 ⇒ error 且没跑起来 /
  不带 isolation ⇒ 行为不变（不传 cwd、不建 worktree）/ ★后台：启动即回传路径、跑完干净自动删 /
  ★后台 + 有改动 ⇒ 保留 / ★**端到端**（真 `AgentRunner` + 真请求体）：子代理那次的 `工作目录：`
  是它的 worktree，**不是父仓**。
- 变异（退出码均 1）：**M1** 工具层不覆盖 cwd ⇒ **3 红**（并在仓根留下 `probe.txt`/`bg.txt`
  ——「不覆盖 cwd 就写进父仓」的实证，已清理）；**M2** 收尾改成 `force` 删 ⇒ **2 红**（产出被丢）；
  **M3** 不做收尾 ⇒ **3 红**；**M4** 隔离失败静默退回 ⇒ **1 红**；
  **M5** 不传 `env.cwd` ⇒ **1 红**。
  **如实记**：**M5 首版 0 红**——当时只钉了工具层那一半，「子代理以为自己在哪里」无人看管（自审教训①
  的原样复现）；补了上面那条端到端判据之后才红。

**诚实边界**：只隔离**文件工作**（bash 的 cwd + 提示词里的工作目录）。**不隔离**：MCP/网络、
LLM 请求（子代理共享父的 `decision`/llm 配置）、`SUBAGENTS_DIR` 下的会话日志（仍写 tmpdir）。
两个隔离子代理**同时**改各自的 worktree 是安全的；但它们的产出**不会自动合回**——回传路径 + CLI 清单
就是合并入口（本版不做自动 merge/cherry-pick）。

## 演进：**G5-01 收口——「独立 worker 会话」三骨架的核验**（2026-09-23）

> **起因**：`TODO.md` 的 `G5-01` 长期挂着「现状：有（深）D§10 跑真实 AgentRunner/EventLog/持久 JSONL」，
> 却停在未勾项里；路线图给的建议是「**开工前先勘察到底缺什么**，很可能只差一两处，别照名目重造」。
> 本节就是那次勘察的结论与取证——**先证明它已成立，再如实记它没覆盖的三处**（不做「照名目重造」）。

### 上游骨架（三句，逐条带出处）

- `C§10.11`（`.scratch/agent-gap-research/C-competitors.md:837`）：8/9 产品的共同骨架 =「**独立上下文窗口、
  独立工具集、返回汇总结论而非中间输出**」。
- `C§1.5`（`C-competitors.md:48`）：子代理「从空上下文开始」；「继承不到的：output style、主对话 auto
  memory、**上下文窗口大小（由子代理自己的模型决定）**。子代理的上下文窗口按自身模型尺寸计」。
- `C§4.5`（`C-competitors.md:300`）：「每次调用都在**全新上下文窗口**里运行；有独立系统提示、模型偏好与
  工具策略；可限制为只读、只编辑或精选工具集；**返回单条最终消息，除非父代理转述，否则用户看不到**」。
- `A§4.1`（`.scratch/agent-gap-research/A-docs.md:257`）：「①子代理以**独立 worker 会话**形式承载
  （不是同会话内换角色）；②读写分权……；④子代理可按任务类型路由到不同模型」。

### 核验（实测，不是读注释）

手段：真 `AgentRunner` 跑一轮「主代理派子代理」，把**两侧请求体**与**两侧事件日志**摊开逐条比
（探针一次性，结论已固化成判据）。「解析函数返回了什么」不算证据——**被消费的那份数据**才算。

| 骨架 | 本仓实现（`文件:行号`） | 实测结果 |
|---|---|---|
| **独立上下文窗口** | 子 run 自带 `sessionId`（`runner.ts:578`）与自己的 `logFile` = `SUBAGENTS_DIR/<id>.jsonl`（`subagent.ts:391-392`）；独立轮次预算 `DEFAULT_SUBAGENT_BUDGET`（`runner.ts:581`；`budget.ts:65` = maxTurns 200） | 子的**首次请求** `messages` = [system, 委派任务, `context:date`]，**不含**父的 user 提示（父任务原话不在子里）⇒ 不与父共享上下文 |
| **独立工具集** | 工具面 = 装配目录 ∩ 角色白名单（`subagent.ts:87-99`，`child()+restrict()`）或名字子集（`subagent.ts:274-277`）；`subagent`/`verify_work` 等工厂工具**不在装配目录**（决策 5，`runner.ts:623-627`） | 子的请求 `tools` 里**没有** `subagent`/`subagent_stop`/`subagent_send`/`verify_work`，父的有 ⇒ 单层防递归在**请求体**上可见（不是只写在注释里） |
| **只回最终结果** | 前台回 `result.reply`（`subagent.ts:419`）、后台进 registry 的 reply（`subagent.ts:372`）；`subagent/start\|report` **只记日志不投影**（本文件「实施决策 2」） | 父跑完后的**下一轮请求**里只有 `tool: "<子的最终 reply>"`，**没有**子的中间 `tool/result` 与中间 assistant ⇒ 中间产物只在子会话 |

**判据**：`packages/core/test/agent/subagent-worker-session.test.ts`（★4 条，全部钉在**请求体 / 事件日志**
这两份真被消费的数据上）；变异 3 条全真红（记录见 `TODO-archive/2026-09.md`）。

### 如实记：三处**没覆盖**的（本片不修）

1. **窗口尺寸不随子模型走**（唯一落在三骨架里的一处真缺口）：角色声明了别的模型（`runner.ts:587` 换
   `llm`）时，子 run 仍**原样继承父的 `compact`**（`runner.ts:592`）⇒ 子模型窗口更小时压缩触发过晚、
   可能撞提供方 400。上游明说「上下文窗口按自身模型尺寸计」。**已登记 `TODO.md` 的 `G5-57`**，
   并写明须先拍板的约束：**复用 `compactBudgetForModel` 那张「模型→窗口」表，不新造第二张表**。
2. **子代理没有专属系统提示**：实测子的 system = 父的 system **减去两条工厂能力指引**（capability 投影
   按注册工具算，`request-step.ts:86-97`），**没有**「你是子代理、不与用户对话」这一段——只有声明了角色
   （R9）才有 persona 进 `extraSystem`。这与 `TODO.md` 的 `G5-09`（子代理禁止提问 / 遇阻塞回报）**是同一处**，
   留给那一条落，本节不重复做。
3. **skills 不继承**：`input.skills` 未传给子 run（成员那一支传了，`runner.ts:760`），与 `C§1.5` 的
   「`skills` 字段预加载的 skill 正文」有差。影响小（skill 本就是按需加载的），先记账不做。

### 为什么值得收口，而不是把它留在未勾项里

三骨架中「**只回最终结果**」是最容易被后续改动破坏、且破坏后**没人会发现**的一条：把子的中间产物
（或子代理任务本身）投影进父会话，父的上下文就被静默污染。既有判据只钉到两处——`subagent.test.ts`
的「父**日志**事件序列」与 `fold.test.ts` 的「subagent 事件不改变投影」——**没有一条钉在「父真正发出去的
那份请求体」**上。本节的 4 条判据补的就是这个位置。

## 演进：**子代理继承权限通道 + 请求带来源**（2026-09-24，`S-06`）

**实测缺口**（真 Runner + 脚本化 LLM + 记录型 `askPermission`，探针在 `.scratch/s-06-2026-09-24/`）：
子代理命中 `ask` 规则时 `askPermission` **调用 0 次**、两个日志里**都没有 `ask/requested`**，
子日志只有 `{error:"权限拒绝：无交互通道，已拒绝——fail-safe（…）"}`。

⇒ 本文档「Solution」此前只说了 subagent 工具与 start/report 契约，**没有一句提权限**；而实现里
`runSubagent` 调 `this.run` 时没传 `askUser`/`askPermission`/`sessionGrants` —— 子代理因此**没有通道**，
命中 `ask` 的调用被静默改判成「拒」。这与团队 peer 那一支（`runner.ts:769-772` 显式继承）**不对称**，
且**不是有意的决策**（仓内只有「主运行无通道」的 fail-safe 判据，没有一条钉子代理）。

本片把它对齐：**继承**（决策 1）+ **请求带来源**（决策 2/3，落成 `ask/requested.origin`）。
完整口径见 **`spec/permission-provenance.md`**（Problem / 参考语义 / 四个决策 / 边界 / 判据）。

---

## 演进：子代理**回报纪律**（`G5-09` 真改动）+ 子代理面九条（2026-10-14 第 112 批）

### `G5-09` 遇阻塞**回报**，不向人提问 —— 工具面与**纪律**两半都要有

**缺口**：子代理没有提问工具（`askQuestion` 不继承 ⇒ `ask_user_question` 不在它的工具面里 —— 本片判据
用「主代理有、子代理没有」的对照钉住）。但**「没有工具」本身不说话**：模型可能去猜一个答案，或者停在半路。
`G5-01` 收口时如实记过这条（「子代理无专属系统提示」）。

**落法**：新增 `SUBAGENT_CHILD_PROMPT`（`agent/system-prompt.ts`），在**子 run** 装系统提示时**永远附在最后**
（角色 persona 在前、纪律在后 —— 纪律是硬约束，不该被 persona 的措辞盖过去）：

> 子代理回报纪律：你**不向人提问**（环境不向你提供提问工具）——遇到只有人才能决定的阻塞时**不要停下等、
> 也不要自己拍一个**，把它写进最终回报：①阻塞是什么 ②你已经确证了哪些事实（带 `文件:行号` 或命令输出）
> ③可选的下一步各自的影响。父代理会带着你的回报去问人、改方向或换人。

**这是分工不是禁用**：父代理与人的通道（`askUser` / 权限确认）**不受影响**（`S-06` 明确让子代理继承
权限通道 —— 那条讲的是「要不要人批」，与本条的「问人拿主意」不是一回事）。

**判据 +1**（`core/test/agent/subagent-roles-wiring.test.ts`，打在**被消费的请求体**上）：
子代理那次请求的系统里含回报纪律与三个要点、**角色 persona 仍在**；**主代理那次没有**这条纪律；
并且对照断言 `ask_user_question` **在主代理工具面里、不在子代理工具面里**。
**变异 2/2 真红**（不附纪律 / 把提问通道也继承给子代理）。

### 子代理面九条（`G5-02`/`03`/`05`/`06`/`08`/`10`/`11`/`12`/`13`）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G5-02` 子代理嵌套深度可配（0/1/2/3 + env） | **不做**：单层是**硬约束**（防递归），而不是「没来得及做」——放开层级要同时给每层**预算 / 权限域 / 日志归属 / 谁来收尾**四件事，缺一层就是无人看管的野进程。**触发条件**：真出现「一层装不下、必须两层」的实例（那时连同上面四件事一起设计） |
| `G5-03` 明确禁止嵌套（且「即使给 `*` 通配也看不到其它 agent」） | **已在**：子代理的工具面取自**装配目录**（`input.tools`）而**不是整张 registry**；`registry.child() + restrict()` 只能在目录里选 ⇒ 工厂工具（`subagent`/`workflow`/`team`）**根本不在可及范围**。白名单里写目录外的名字 ⇒ **此刻抛**（fail loud，不静默少给）。判据：`subagent-worker-session.test.ts`（子请求工具清单）+ `subagent-roles-wiring.test.ts`（白名单外**真的调不动**） |
| `G5-05` 上下文传播粒度（fork_turns = none/all/N） | **形态不同**：本仓**没有**「把父对话 fork 进子」这条路（`G5-01` 实测：子的首次请求不含父对话）⇒ 没有 none/all/N 这个旋钮；传给子代理的是**任务文本 + 角色 persona + 回报纪律 +（可选）extraSystem**。**触发条件**：真出现「子代理必须看到父对话某一段」的实例 ⇒ 那时先定**带哪一段、按什么口径截**，而不是开一个 N |
| `G5-06` 子代理会话可续跑（task_id 续同一子会话） | **已在（形态不同）**：异步子代理有**持久 logFile**（`SUBAGENTS_DIR/<id>.jsonl`）；`subagent_send` 在**已完成**子代理的上下文上续写（`agent/tools/agent-message.ts`），`subagent_stop` 停（`agent-query.ts`），`task_list task=subagent:<id>` 查。**边界如实记**：`subagent_send` 只对**本进程内**记录在案的子代理有效（进程退出后报「不存在或已随进程退出」）；**跨进程**续跑走子会话日志本身（`daluo chat --resume <子日志>`） |
| `G5-08` 子代理输出扫描（prompt-injection 形状检测） | **不做**：子代理产出走**工具结果管道**进入父上下文（与任何工具输出同一处置），父代理的动作仍受 policy/guardian/文件门约束 —— 「形状检测」是**启发式**，且上游自己就明确「不判断恶意性」。**触发条件**：真出现「子代理把仓库里的注入文本原样带回来、父代理当指令执行」的实例 ⇒ 那时做**只标注不判恶**的形状提示（同 `G4-08` 之外的另一件事） |
| `G5-10` 子代理模型暴露给 hook | **不做**：本仓没有通用 hook 体系（成本/策略拦截走**事件日志 + 预算闸 + policy**：模型名在 `message/assistant.usage` 与请求事件里可查）。**触发条件**：真引入 hook 时（那时一并定「hook 拿得到什么、在哪一层执行」） |
| `G5-11` 工具隔离作为架构级特性 | **已在**：`registry.child() + restrict()` 的**跨链相交**语义（`spec/subagent-roles.md` 决策 4）——工具面是**子注册表**，不是「过滤一份全局表」；MCP/插件工具与内置工具同一处收窄 |
| `G5-12` 内置子代理的设计动机成文 | **形态不同**：本仓**没有内置命名子代理清单**（`subagent` 是通用派活工具；具名角色由**装配方**声明：`subagentRoles` 的 name/persona/tools/model）。**触发条件**：真内置一组具名角色（例如 explorer/implementer/reviewer）时，逐个写「为什么这个操作适合被隔离」 |
| `G5-13` worker / validator 双角色 + 分别指定模型与推理档 | **半在**：**双角色与模型**已在 —— 角色可声明 `model`（施工与审查跑不同模型，同议会席位的先例），验证者那条走 `verify_work` + `verifyBudget` + `requireIndependentVerification`（「自己写的自己验不算」）。**推理档（reasoning effort）这个旋钮本仓不存在**（LLM 层没有该参数）⇒ 如实记。**触发条件**：真需要「同一模型不同推理档」的实例 ⇒ 先给 LLM 层加参数（`G7-03` 的生成参数面是它的落点） |

---

## 演进：异构模型下的**压缩预算**（`G5-57` 真改动）+ 编排面六条（2026-10-14 第 114 批）

### `G5-57` 换了模型就按**子模型的窗口**算压缩预算

**缺口**：子运行可以换模型（子代理角色声明的 `model`、团队成员、议事会席位 —— 「同模型自审等于没审」），
而**上下文窗口是模型属性**：沿用父的窗口有两种错配 —— 子模型窗口更小 ⇒ 压缩触发过晚、撞提供方 400；
更大 ⇒ 每轮白压（`G1-31` 的窗口分档正是为这个存在）。`G5-01` 收口时就把它如实登记成缺口（「窗口尺寸不随子模型走」）。

**落法**（三条路径都接上，**不新造第二张表**）：
- 核心多一个**解析器**入口 `RunInput.compactForModel?: (model) => ContextBudget & { keepMessages }`，
  合并逻辑抽成纯函数 `childCompactBudget(parent, roleModel, resolve)`（`session/context-budget.ts`）：
  没换模型 / 装配方没给解析器 ⇒ **原样继承父的**（逐字等价于改动前）；换了 ⇒ 用解析器覆盖窗口与保留条数，
  并**保留父那份的其余旋钮**（如 `enableLlmSummary`）；
- **子代理**路径（`runSubagent`：subagent 工具 + workflow node）与**成员/席位**路径（`runPeer`）各一行调用；
- **装配面**：服务端是唯一把 `subagentRoles` 接进 runner 的地方 ⇒ 服务端用**同一次已取到的**提供方配置
  建解析器（`compactForModelResolver(provider, compact, env)`，与「本 run 预算」同一张表、同一套回落：
  模型级 > 提供方级 > 装配时那份）。

**判据 +3**（都打在**真事件**上，不是断言「我们传了参数」）：
①`subagent-roles-wiring.test.ts`：角色声明 model + 解析器给 1,000 token 窗口 ⇒ **子会话日志里出现
`compaction/reclaim` 裁决**（拒也留痕）；对照（不给解析器）⇒ 那条事件一次都不出现；
②`team-e2e.test.ts`：`spawn_teammate … model:'small-model'` + 解析器 ⇒ **成员会话日志**里同样出现裁决；
③`subagent-roles-server.test.ts`：服务端解析器的四级回落（模型级赢 / 没说过的落提供方级 / 关掉的模型不算数 /
没提供方 ⇒ 原样回落）。**变异 4/4 真红**（子代理路径不重算 / helper 不换窗口 / 成员路径不重算 /
服务端解析不看模型表）。

### 编排面六条

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G5-16` 异步 registry 生命周期（淘汰、上限、进程重启后的结果可查） | **半在**：**上限**已有（并发上限 20 + `DALUO_MAX_CONCURRENT_SUBAGENTS`，超限抛具名错误；槽位只由 running 占、终态自动释放 —— `G5-04`）。**淘汰**没有（已完成的任务记录留在内存里）；**进程重启后**：子会话日志在盘上（`SUBAGENTS_DIR/<id>.jsonl`）⇒ 结果**可查**（`daluo chat --resume`），但在案查询（`task_list task=subagent:<id>` / 续写）只对**本进程**有效。**触发条件**：真出现「长驻服务里后台子代理跑得多、内存涨」或「重启后要在案查」的实测 ⇒ 那时给终态记录加上限 + 淘汰，并把「从日志重建在案表」做成显式动作（不是自动扫盘） |
| `G5-17` 异步子代理结果落自己的日志并在 resume 时重建 | **一半已在**：**结果落自己的日志** ✓（每个子代理有持久 logFile，`subagent/report` 也落父日志，两侧可回放）。**resume 时重建在案表**不做（同 `G5-16` 的触发条件：重启后在案查询失效，但结果本身没丢） |
| `G5-34` 定时自唤醒（会话内 `after_seconds` / `at` / `every_seconds`） | **排低（不做）**：本仓的「定时」在**产品壳**层（cron/schedule 在 `spec/compat-sirius.md` 的排低清单里），会话内自唤醒要引入**长时间挂起的会话**（进程、锁、日志增长、谁来收尾），而收益（「等我 10 分钟再继续」）可以用「用户回来续跑」覆盖。**触发条件**：真出现「必须在某个时刻自动继续」的实例 ⇒ 先定「进程在哪活、死了怎么办、日志怎么收」 |
| `G5-35` 外部事件入站（webhook：可信规则 → 起新会话） | **排低（不做）**：它要**网络入口 + 信任规则 + 起会话的鉴权**（本仓的 HTTP 面已有 launch token / 授权账本，但「外部系统按事件起会话」是新的一条写入路径）。**触发条件**：真出现「CI/告警要直接起一次 agent 会话」的实例 ⇒ 那时复用既有 `/chat` + 授权账本，不另开一条通道 |
| `G5-36` 多 agent 协调模式（coordinator）与并行批处理 skill | **形态不同**：本仓的编排形态是**三种、各管一类** —— `subagent`（派活拿结果）、`team`（长期并行 + 任务板 + 收件箱）、`workflow`（声明式 DAG 并行 fan-out + 依赖 join）、另有 `council`（多视角对抗评审）。上游的 coordinator 是**另一种产品形态**（一个总协调者在多 agent 间做路由）。**触发条件**：真出现「三种形态都表达不了」的编排实例 ⇒ 先写清它缺的是哪一维（拓扑？共识？路由？），再决定是加形态还是扩既有形态 |
| `G5-37` 子代理成本可见性（按子代理分别统计 token 与花费） | **账本来就在，缺的是一次 run 内的汇总视图**：每个子代理的 token / 花费在**它自己的子会话日志**里（`message/assistant.usage` 逐轮），`daluo usage <子日志>` 就能算它 —— 决策 3 的「按规范名寻址」让 `subagent/start` 的 id 与子日志一一对应。**不做**的是「父 run 结束时报一张按子代理分组的成本表」（今天没有消费方会读它）。**触发条件**：真出现「一次 run 超预算、说不清是哪个子代理烧的」的现场 ⇒ 那时在 `daluo usage` 里按 `subagentId` 分组汇总（数据现成） |

---

## 演进：编排与交付形态十五条（`G5-14`/`15`/`24`/`25`/`26`/`27`/`39`/`40`/`41`/`44`/`53`/`55`/`58`/`59`/`60`，2026-10-14 第 116 批）

④ 的第四批收口：这一族问的是「上游的编排/交付形态我们有没有」。逐条核下来，**四条是「已在」**
（而且本仓那半常比注记写的深），其余是**形态不同或排低**，各带触发条件。

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G5-14` 远端执行作为一等模式（`-ox` / runner / in-cloud / 云端 agent） | **排低（不做）**：本仓是**单机进程**产品 —— 沙箱、文件门、worktree、快照都建在本地 `cwd` 上；远端执行要先解决**三件事**：谁持有凭证、日志归谁（「模型可见 ⟺ 已记录」在哪台机成立）、沙箱边界在哪台机器上。**触发条件**：真出现「必须把一次 run 放到别的机器上」的实例 ⇒ 那时先定上面三件，而不是先加一个 `--remote` |
| `G5-15` Mission Mode（多 agent 编排入口，需高自主级别） | **形态不同**：本仓的编排入口是 **Lead + 三种形态**（subagent / team / workflow）+ 议会；「高自主级别」在这边对应**权限档**（read-only / workspace / danger-full）+ goal 模式 + plan 模式，而不是另起一个 Mission 入口（多一个入口就多一套「它默认什么档」的解释）。**触发条件**：真出现「现有档位不够用、需要一个更高自主档」的实例 ⇒ 先看现有 profile 差在哪一维 |
| `G5-24` 阶段间契约（单一 schema 源 + 每角色一个输出契约 + 三层降级解析，失败带 rawPreview） | **已在（形态不同）**：`parseStructured` 就是**三层**（剥围栏 → JSON → zod 校验），失败回 `{ ok:false, 原因, 原文 }`（`原因` 带字段路径、`原文` 截断到能直接进日志的 `SNIPPET_MAX` —— 即 rawPreview 的对应物）；**每调用方自带 schema**（guardian / auto-memory / verifier / 议会各一份）⇒ 不需要「单一 schema 源」这种集中登记。判据：`llm/structured` 的纯函数族 |
| `G5-25` `degraded` 信封（status ok/degraded + spans）而非 throw | **形态不同**：本仓的「降级」是**显式标注**而不是信封 —— 压缩侧 `summarySource` 四态（`rule-degraded` 与常规 `rule` 分得开）、席位失败档闭集（`seat_error`/`malformed_json`/`timeout`）、`failures` 列表；**抛不抛由调用方按自己的 fail 语义定**（guardian fail-closed、auto-memory 有意吞）。**触发条件**：真出现「阶段之间需要机器可读的 ok/degraded 信封」的实例 ⇒ 先看现有事件面够不够（大概率够） |
| `G5-26` 工具调用级 guard（角色白名单 + zod 入参校验 + 自定义规则链，首条拒绝即返回 reason） | **已在（形态不同）**：dispatch 的**段3 innermost = `parametersToZod` 入参校验**（且**改写后的输入先过同一份 schema** —— 不抄第二套）；角色白名单在**装配层**（`registry.child() + restrict()`）；「规则链」= policy（bash 规则 DSL + 文件门 + 路径门）；「首条拒绝即带 reason」= deny 优先 + `denial.ts` 的具名理由。**触发条件**：真需要「用户可自定义的规则链」时（今天规则是产品内置 + 项目规范文件） |
| `G5-27` 确定性 host 校验 + LLM 兜底提取 + 重校验闭环 | **不做**：本仓的判据是「解析**要么成立、要么如实失败**」（`{ok:false}` + 原文），**不引「叫模型再抽一遍」的兜底路** —— 那会多一次调用，而且**失败仍然要判**（兜底不消除「两次都不行」的情形）。**触发条件**：真出现「模型输出形态漂到解析器接不住」的实测 ⇒ 那时先改**指令/枚举**，再谈兜底 |
| `G5-39` 运行内冻结（技能/钩子在每条消息开始时取用一次并冻住） | **形态不同**：本仓的「冻结」落在**静态前缀**（会话初冻结：system / 工具定义 / 项目规范 —— `G1-01`/`G1-10` 那族），而**技能目录走动态块**（每轮重算 + 整块去重 ⇒ 变化被看见、进日志、且**不动前缀**）；「一条消息里重复取用」这个场景在本仓不存在（装配面一次定型）。**触发条件**：真出现「同一轮里两次取到不同的技能目录/规格」的现场 |
| `G5-40` 多通道路由（pre-init / macro / conversation / fast，按工作区状态分派） | **形态不同**：本仓是**单入口 + 模式**（goal / plan / 权限档 + 按在场工具装配的行为模块）；没有「按工作区状态把消息分派到不同通道」这一层（多通道的代价是「同一条消息走哪条路」要靠状态猜）。**触发条件**：真出现「不同来源的消息必须走不同处理链」的实例 |
| `G5-41` 引擎侧扇出并行（因模型侧 subagent 串行，只能引擎侧并行；每轮独立 abort key） | **已在**：引擎侧并行 = workflow 的滑动窗口（并发上限 8，`maxConcurrency` 可配）+ 每 node 一个子 run；**独立中断**也齐 —— 后台子代理各自 `AbortController`、团队成员有**专属中断信号**（决策 19，可单独叫停而不牵连 Lead）、workflow 现在也把 signal 透给每个 node（第 113 批）。判据：workflow 并发/波间门测试族 + team 的中断测试 |
| `G5-44` `ask` / user-question 全生命周期 | **已在（比上游多一处）**：`ask/requested` + `ask/answered`（`reason` 闭集 `user`/`timeout`）都落日志，`pending = requested − answered` 是 **fold 的纯函数**；**一条决定只用一次**（重复应答 409、错 id **不变成接受**）；超时 **fail-safe 按拒绝**收尾；**允许多条 pending 并存**（各按 id 应答）—— 比「来新的先拒旧的」更宽且不丢决定；落盘与注册之间的窗口由 `settled` 表兜住（防「日志说批了、运行按拒走」） |
| `G5-53` 只读 / 可写代理分权 | **已在（有深）**：角色解析出**工具白名单**（`subagentRoles[].tools`）+ `registry.child() + restrict()` 的**跨链相交**语义；验证者按 `readOnly` 挑工具面（`toolsForSubject`）；plan 模式的只读约束落在 **dispatch 的 `mode`** 与 policy（不改工具表）。判据：`subagent-roles-wiring.test.ts`（白名单外**真的调不动**）+ plan 的 kick 判据 |
| `G5-55` 子代理独立模型路由（按任务类型选模型） | **形态不同**：本仓按**声明**选模型（角色/席位/成员的 `model` 字段），**不做按任务类型自动路由** —— 自动路由要先给「什么算同一类任务」下定义，错了还很难查（而声明式的错一眼能看见）。**触发条件**：真出现「同一批派活里不同任务类型该用不同模型」的实测 ⇒ 那时路由规则要**可审计**（谁按什么规则选的） |
| `G5-58` 多 agent 交付的合并门（missionGate：把「能不能合」变成一组具名判据） | **不做（登记）**：本仓的「能不能合」由**三道具名门**（证据门 / 波间门 / 复现门）+ 任务板**回执**（`task_report`：结论 + 证据 + 度量）+ `git_commit` 工具承担；missionGate 那套（review 轮次上限 + 与 tip 绑定）是上游 kimi `tower` 的形态。**触发条件**：真出现「多 agent 的产出合并时无据可依」的实例 ⇒ 那时把缺的那条判据加进门族（而不是引一整套） |
| `G5-59` turn 级共享预算账本（主循环 + workflow 共享，只记 completion） | **不做**：本仓预算在 **run 级**（turns / tokens / cost / time）；workflow 与 team 的每一环各自跑 run ⇒ 「一轮的总账」要新造一个**跨 run** 账本（而账本一多，「哪个数才是权威」就要重新解释）。**触发条件**：真出现「一轮里把预算花在哪儿说不清」（与 `G5-20` / `G5-32` 同源）⇒ 先量：把现有 run 级账按 `subagentId` 聚合看够不够（`G5-37` 已确认数据现成） |
| `G5-60` 子代理结果 schema 化（schema 工具 + nudge，不用 forced `tool_choice`） | **不做**：本仓子代理**只回文本**、父代理自己读；上 schema 的前提是「主代理真的需要**机器读**子代理结论」，而解析失败的处置又要一套（同 `G5-25` 的边界）。**触发条件**：真出现「父代理必须机器读子代理结论」的实例 ⇒ 那时走**可选的结构化输出通道**（`G5-29` 的触发条件同源），不改成全局强制 |

