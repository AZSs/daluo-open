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
