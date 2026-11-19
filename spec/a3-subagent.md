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
    **串行链的失败边界**（issue #53）：单次 `append` 失败只 reject **那一次**调用，不许毒化整条链
    （`makeAnnotator` 用 `chain.then(run, run)`）——否则一次写盘失败之后，本会话所有 `goal/set` /
    `todo/update` / `subagent/start` 都会静默失败，而调用方通常 `.catch` 后继续，现场很难发现。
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

> 这一节已迁出（2026-11）：正文见 `a3-subagent-history.md`（同名小节）。

## 演进：嵌套运行的进度转发（2026-09-15）

> 这一节已迁出（2026-11）：正文见 `a3-subagent-history.md`（同名小节）。

## 演进：**子代理的 worktree 隔离**（`isolation: 'worktree'`，2026-09-22，G5-07，`8c5cbdc`）

> 这一节已迁出（2026-11）：正文见 `a3-subagent-history.md`（同名小节）。

## 演进：**G5-01 收口——「独立 worker 会话」三骨架的核验**（2026-09-23）

> 这一节已迁出（2026-11）：正文见 `a3-subagent-history.md`（同名小节）。

## 演进：**子代理继承权限通道 + 请求带来源**（2026-09-24，`S-06`）

> 这一节已迁出（2026-11）：正文见 `a3-subagent-history.md`（同名小节）。

## 演进：子代理**回报纪律**（`G5-09` 真改动）+ 子代理面九条（2026-10-14 第 112 批）

> 这一节已迁出（2026-11）：正文见 `a3-subagent-history.md`（同名小节）。

## 演进：异构模型下的**压缩预算**（`G5-57` 真改动）+ 编排面六条（2026-10-14 第 114 批）

> 这一节已迁出（2026-11）：正文见 `a3-subagent-history.md`（同名小节）。

## 演进：编排与交付形态十五条（`G5-14`/`15`/`24`/`25`/`26`/`27`/`39`/`40`/`41`/`44`/`53`/`55`/`58`/`59`/`60`，2026-10-14 第 116 批）

> 这一节已迁出（2026-11）：正文见 `a3-subagent-history.md`（同名小节）。


## 演进：前台子代理运行中中断 ⇒ **转后台继续**（`P1-b`，2026-11-19）

**问题**：前台子代理是**内联 await** 的。父 run 被中断（用户 Ctrl-C / 父级 abort）时，信号一路传进
子运行 ⇒ 子代理当场被 abort，它已经干完的工作**全丢**（连 try/catch 的收尾都走不完全）。若存的
`run_agent.py` 用「前台→后台交接」解决同一问题：取消前台不代表取消工作。

**做法**（`agent/tools/subagent.ts` + `agent/async-agent.ts` 的 `adoptInFlight`）：
- 前台子代理的信号链改成 **看门狗 + 交接控制器**，**不再合并父级信号**——父级中断只停止「等待」，
  不停止「工作」。看门狗自己的中止仍照旧（卡死判死是真中止）。
- 父级中断时：把**同一条在飞的 run** 交给后台 registry（`adoptInFlight`），父级立刻返回
  `已转后台 … task=subagent:<id>`；之后 `TASK_LIST task=subagent:<id>` 查最终 reply、
  `SUBAGENT_STOP` 停止、`SUBAGENT_SEND` 续写。
- **不写 `subagent/report`**（交接路径）：父 run 此刻正在收尾，跨 run 写父日志会撞 seq——与
  `run_in_background` 的既有纪律同源（start 已落，report 由查询面/子日志承担）。
- **不变量**：①交接**不占**「自由名额」——后台并发上限照旧（超限 ⇒ 交不出去，**真中止并如实说**
  「无法转后台」，不假装继续）；②`subagent_stop` 对交接来的任务照样有效（交接控制器进 registry）。

**边界（如实记）**：
- 交接发生在**父级中断**这个时点；中断后父 run 的 tool result 可能已无人消费——agentId 因此同时出现在
  返回文案与后台任务表里，下一次 run 用 `task_list` 即可发现（不额外写父事件）。
- `isolation: 'worktree'` 的收尾（干净就删 / 有改动保留）在**后台完成时**才跑，说明随最终 reply 返回。
- 交接是**进程内**的（registry 豁免语义）：进程退出后后台子代理也消失——与 `run_in_background` 一致。

**测试**：`test/agent/subagent-handoff.test.ts` 7 例（adopt 完成/stop/容量/重复 id；工具路径：中断 ⇒
返回 agentId + 子运行**未被 abort** + 完成可查 + 只写 start / 后台满 ⇒ 真中止如实说 / 无中断行为不变）。

## 演进：续跑前校验身份摘要（`P1-c`，2026-11-19）

**问题**：`subagent_send` 的续跑是「同 logFile 恢复会话再接着跑」——而子代理的**身份**（工作目录、工具面）
只活在**发起那一刻的装配**里，子日志没有。同一个 logFile 换了 cwd/工具集再续跑时：上下文还是那个上下文、
能力面却换了（模型以为「上次能用的工具这次还在」；隔离工作树到期后 cwd 变了，历史里的绝对路径指向另一个
目录）。这类错误**没有观测面**——续跑照常回 reply，只是结果不对。若存的做法就是「续跑前校验身份」。

**做法**（`agent/subagent-identity.ts` + `agent-message.ts` + `async-agent.ts`）：
- **身份摘要** = `sha256(JSON {cwd(绝对路径), 工具名排序})`（工具声明顺序不构成身份）。只覆盖两件
  **会改变能力面**的事；模型/persona 不在其中（那是角色声明的事，续跑本来就该同角色）。
- **记录**：①随 `subagent/start` 落主日志（可选字段 `identity`，旧日志零迁移）——审计/回放能回答
  「这次子代理以什么身份跑的」；②记在后台任务上（`AsyncAgentTask.identity`，进程内运行态豁免语义）。
- **校验**：`subagent_send` 续跑前用装配方给的「当前身份」比对；不一致 ⇒ **结构化拒绝**
  （直说 cwd 从哪变到哪、工具面摘要前后），且**在调用 `runSubagent` 之前返回** ⇒ 子日志**一个事件都不新增**。
- **零迁移**：旧任务没有 identity ⇒ 跳过比对（「不知道」不等于「不匹配」）；`createSendMessageTool`
  不传 identity 的路径（判据/兼容）不校验。

**边界（如实记）**：
- 身份记在**发起方**（父会话的 `subagent/start` + registry），不进子会话日志——子日志是会话真相，
  身份是发起方的事实。
- 角色子代理（`subagentRoles` 收窄过工具面）**不能**用 `subagent_send` 硬续：`subagent_send` 拿不到角色
  声明，当前身份按主工具面算 ⇒ 摘要不一致 ⇒ 拒绝。这是有意的（续跑不重建角色 = 换能力面），
  要接着干就重派一个同角色子代理。
- 隔离工作树（`isolation:'worktree'`）同理：续跑会在主 cwd 上下文里，摘要不一致 ⇒ 拒绝。
- registry/任务表是**进程内**的：进程重启后续跑入口本来也不存在（`task_list` 重启即灭），身份校验无需冷恢复。

**测试**：`test/agent/subagent-identity.test.ts` 8 例（摘要确定性/顺序无关/cwd 归一；不匹配文案；
`subagent/start` 带身份可 parse、旧形态可 parse、坏 digest 拒；spawn 落身份到事件+任务；一致 ⇒ 正常续跑；
cwd 变 ⇒ 拒绝且 `runSubagent` 未被调用；工具面变 ⇒ 拒绝；旧任务无身份 ⇒ 跳过比对照常续跑）。
