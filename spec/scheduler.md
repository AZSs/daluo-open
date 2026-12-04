# 声明式 steps 调度器（v1）

> 状态：**accepted（已实现，typecheck 0 错 + scheduler 单测 19 用例全绿）**。三原则③「执行用声明式编排」的实现：主循环是 steps[] 步进调度器。**CLAUDE.md 红线：禁止在 loop 里硬编码 overflow/compaction/fork/textLoop 分支——它们是 Step，不是 if。**
> 本 spec 是对前两代（sirius 主仓 agent.ts 1297 行单 for 循环、sirius-base agent.ts 957 行）技术债的结构性根治。
> 实现落 `packages/core/src/session/scheduler/`。

## Problem Statement

前两代的主循环是**一个巨型 for/while + 无数 if 硬编码**：overflow 恢复、textLoop 检测、compaction、fork 全用计数器和 if 塞在循环体里。结果：任何一个新分支都只能继续往 if 里塞，循环体无限膨胀（1297 行），分支间隐式耦合（计数器在循环顶部声明、在深处判断）。

daluo 要的是：主循环**没有分支关键词**，一切执行分支是**显式的 Step**，它们能组合、能被独立测试、能被替换。

## Solution

一个 outcome 驱动的步进调度器：`steps: Map<StepId, Step>` + 当前游标。调度器每轮只做一件事——取当前 step run，看它返回的 outcome 指向哪，把游标移过去；outcome 说 end 就停。**循环 = 游标回归**（某 step 返回指向早期 step 的 outcome），不需要 for/while。分支 = 某 step 在 run 里检测到条件、返回不同 outcome。

### 领域语言（续）

**Step**：声明式执行单元 `{ id, run }`。run 决定本次要发什么事件、改什么、以及 outcome（下一步）。
_Avoid_: 把 step 写成 if 分支（step 是编排单元，不是条件）。

**outcome**：step run 的返回，声明「下一步去哪个 step / 结束」。是 step 间唯一通信通道。
_Avoid_: 全局跳转/隐式共享游标。

**游标回归（loop-as-cursor-return）**：重复执行 = step 返回指向自己的 outcome。textLoop 恢复后回到 request step，就是 request step 再次成为游标。
_Avoid_: `for (let turn = 0; ; turn++)` 外层计数。

## User Stories

1. 作为核心，我想用 `{ id, run }` 声明 step、把一组 step 注册进调度器，以便循环体本身零分支。
2. 作为核心，我想 step 返回 outcome（next step id / end）驱动游标，以便分支在 step 的返回值里表达、不经 if 硬编码。
3. 作为核心，我想某 step 检测到条件后返回指向早期 step 的 outcome，以便 textLoop/overflow 恢复是游标回归而非计数器。
4. 作为核心，我想调度器暴露「当前 step / 为何停」的可观测状态，以便调试多步流程。
5. 作为核心，我想一个 step 能发事件进 EventLog（append）并读 fold 态做判断，以便真实 agent 循环（发请求、收结果、检测重复）能由 step 组合。

## Implementation Decisions

### 1. 类型

```ts
type StepId = string

interface StepOutcome {
  next: StepId | 'end'
  /** 可选：调试/审计用原因 */
  reason?: string
}

interface Step {
  id: StepId
  /** run 里经 ctx 做决策点、append 事件、读状态；返回 outcome 决定下一步。 */
  run(ctx: StepContext, log: EventLog): Promise<StepOutcome>
}

interface StepContext {
  // 决策点拦截口：经 ctx（cordis）——本 spec 只定义存在，具体决策点随各 step 落地
  // v1: overflow 触发信号注入（模拟 LLM context-overflow 返回；真 LLM 是 transport 替换点）
  overflow?: { triggered: true } | { triggered: false }
}
```

- `run` 拿 `EventLog`（append 事件 + 读 state/snapshot）——事件驱动循环。真实 agent 的「发 LLM 请求」会是某 step 内部经 ctx 调 transport，transport 模块后接。

### 2. 调度器

```ts
class Scheduler {
  constructor(steps: Iterable<Step>, initial: StepId)
  register(step: Step): void
  async run(log: EventLog, ctx?: StepContext): Promise<RunResult>   // 从 initial 起逐 step，outcome 驱动游标
}
```

- `run`：`let current = initial`；`while` 内（这是**唯一的**调度层 while，不含业务分支）取 steps.get(current).run(ctx, log)，得 outcome；`current = outcome.next`；outcome.next === 'end' 则停。ctx 缺省 `{}`（无注入信号时走未溢出路径）。
- 防死循环：step 数上限（`MAX_STEPS = 5000`）——不是业务分支，是调度器护栏。超限 throw。
  **约束（2026-09-14 修正，不可退让）**：它必须**远超任何业务闸**，否则背板会先于业务闸开火。
  实测事故就是这条被违反的形态：链 5 步/轮 × 产品缺省预算 200 轮 = 1000 步，旧值 **1000** 恰好
  卡在业务上限上 → 打转会话不是「预算优雅停」而是「步数护栏抛异常」，产品崩、调用方拿不到 stopReason
  （复现见 spec/budget.md 决策 6 / spec/repeat-reminder.md 决策 8）。故抬到 5000（≈1000 轮，留 5 倍余量）。
  回归用例：`test/agent/repeat-guard.test.ts`「产品缺省预算下打转也不崩」——**把 5000 改回 1000 即转红**
  （实测 `Scheduler: 超过 1000 步仍未结束`，退出码 1）。
- 注册校验：初始 step 必须存在、outcome 指向的 step 必须已注册（否则 throw，fail loud）。

### 3. 分支 = 检测 step 返回不同 outcome（无 if 硬编码）

前代的 textLoop/overflow 恢复在 daluo 的**设计形态**上表达为具名 step（无 if 硬编码）；当前装配见 §5：
- `request` step（run：读 fold 态 → 决定请求内容 → append assistant → 返回 outcome；无 tool_calls → `textNext`（缺省 end；完成契约时为 completion-guard），tool_calls → tool-dispatch）。
- `detect-text-loop` step：读 fold 态里最近的 assistant 消息，检测重复文本模式（纯函数，可从 EventLog snapshot 判断）→ 命中返回 `{ next: 'recover-text-loop' }`，未命中 end。
- `recover-text-loop` step：append 一条 user 纠正消息（`[system 纠正]` 前缀，非污染式注入）打破重复 → 返回 `{ next: 'request' }`（游标回归）；计数超上限放弃 end（防无限回环）。
- 溢出同理：`detect-overflow` 读容量信号 → `{ next: 'compact' }` → `compact` step → `{ next: 'request' }`。

> 上述 detect/recover/overflow/compact 是**具名 step 的设计形态**——机制与纯函数先行（测试台验证）。
> **演进（2026-09-09）：overflow 恢复已接真实主链**——真实触发源 = LLM context-length 类 400（token 估算偏松时超长会话返回，此前直接抛致 run 崩）；request-step catch 置 `ctx.overflow` 并路由 `detect-overflow`，`compact` step 跑真 `compactSession`（规则摘要，保留窗口逐次减半）后游标回归 request 重发；**熔断已改判为优雅停**（2026-09-14，阈值 3，见 `spec/compaction.md` 演进节——原为 fail-loud throw）。compact 折叠后**重置自动记忆去重/预算**（镜像发送前预算压缩路径——否则溢出请求已注入的记忆 fact 重发被滤掉）。已知边界（自审记档）：极短会话（消息数 ≤ keep）折叠不缩反增一条摘要，真实溢出多为长历史故影响窄，不特判。
>
> **演进（2026-09-14）：textLoop 的 detect/recover 已接真实主链**（决策改判，见下节「为何改判」）。原记「不装配」的理由是「v1 单轮生成即停，结构上无 ≥3 条连续文本源」——**该前提已被证伪**。「没有一行 overflow/textLoop/compaction 的 if 出现在调度器或主循环里」约束不变——接线走 step 非 if。

### 3.1 textLoop 接入（2026-09-14 决策改判）

**为什么改判**（原判「不接」的两个理由都不成立了）：

1. **前提被证伪**：`completion-guard` **缺省开启**，且它会把文本出口**回归 request** 并 append
   `[system 纠正]`（`completion-guard.ts:512-523`，默认最多 2 次 —— `completion-guard.ts:44`）。
   纠正循环本身就造出连续多段 assistant 文本，**「单轮生成即停」不再是事实**。
2. **缺口真实存在**（实测）：mock LLM「改文件但不验证 + 每次回同一段文本」→
   `LLM 调用 4 次 / assistant 段数 4 / 纠正消息 2` —— 连续 4 段相同文本越过阈值 3，
   而当时**无人检测**，只能等 `maxNudges=2` 耗尽。

**跨轮误伤（旧顾虑）是否仍成立**：**条件是真实的，但可以精确划界**。判据不是「要不要跨轮比较」，
而是**回合边界**：

| 情形 | 是否算循环 | 为什么 |
|---|---|---|
| 同一用户回合内（含 `[system 纠正]` 介入）连续重复 | **算** | 纠正链上每段仍是「同一句话再说一遍」；`[system 纠正]` 是 harness 在同一回合内继续，不开新回合 |
| 用户把同一问题问两遍、答复逐字相同 | **不算** | 真实用户消息是**重复许可**——重复提问得到同样答复本就合法 |
| 多段 tool 循环中间轮的文本 | 一般不连续 | 中间轮文本随 tool_calls 一并落盘、`content` 只在文本出口出现（`request-step.ts:266-269` 只 append tool-call 块） |

故 `extractTextRuns` **只提取当前用户回合**的文本段（起点 = 最近一条**非** `[system 纠正]` 的
user 消息之后；`text-loop.ts`）。若不做这一步，原「跨轮误伤」顾虑在 completion-guard 语境下
**同样成立**——只是它现在有确定的解，不再是「所以干脆不接」。

**装配形态**（`runner.ts`）：装在 request 的**文本出口**，未命中才交给完成契约——
`request → detect-text-loop →（未命中）completion-guard /（命中）recover-text-loop → request`。
两处 id 常量化（`DETECT_TEXT_LOOP_STEP_ID` / `RECOVER_TEXT_LOOP_STEP_ID`），避免 runner 字面量与
step 定义各写一份而漂移。`detect` 的 `nextOnMiss` 按 `completionGate` 取 `completion-guard` 或
`end`——**detect/recover 无条件装配**（重复文本本身就该被打破，与完成契约是否开启无关）。

**有界**：recover 计数超上限（默认 2）→ `{next:'end', reason:'text-loop-abandoned'}`，
防 `detect→recover→request` 无限回环。两条闸各司其职、不互相顶替：E2E 里 textLoop 的纠正
（换措辞）与完成契约的纠正（点名缺什么）都会出现。

### 4. 验证不靠真 LLM（关键）

textLoop 检测是纯函数（给定 assistant 消息序列判断重复）；overflow 信号 v1 经 ctx 注入（调度器单测用）。**演进**：真实链里 overflow 信号由 request-step 在 catch context-length 400 时置 `ctx.overflow = {triggered:true}`，不再是「transport 替换点」的预留。调度机制、游标回归、textLoop/overflow step 的**调度行为**用 EventLog 事件 + 注入信号真跑验证；overflow 恢复的端到端（400 → compact 折叠 → 重发成功/熔断）用 mock LLM 在 AgentRunner 真跑验证。

### 5. 模块化边界与 v1 落地

**已落（文件，真实循环装配于 AgentRunner）**：
- 调度器机制（scheduler.ts）+ 检测纯函数（steps/text-loop.ts）。
- `request` step（agent/request-step.ts）：dispatch before/request → 真调 LlmClient → append assistant（tool-call 或 text）。**无 tool_calls → textNext**（缺省 `end`：单轮文本回复即停；真实装配指向 `detect-text-loop`——2026-09-14 起文本出口先过 textLoop 兜底，再由它交给完成契约）；tool_calls 路径 → tool-dispatch。
- `completion-guard` step（steps/completion-guard.ts，**2026-09-12 接入，2026-09-13 增验证核验 + 动作即须声明**）：request 的文本出口不再直接 `end`，先过闸——①~~**本轮调用过非只读工具却没有本轮的完成声明** → harness 自动立目标（`g-auto-*`）并要求表态~~（**2026-09-16 改判删除**：不再代建，见演进7）；②**目标模式开着**（用户显式开启，缺省关）且有活跃目标（`state.goal.status==='active'`）且不在计划模式 → 要求显式 `goal update status=completed`/`blocked`；③**本轮改过非文档文件却无成功通过的验证命令** → 要求补跑真实验证；④**交付文本自述「未验证/未实测」而本轮一次成功通过的验证都没跑** → 要求去跑或写明不可验证的原因（A2b-4：自述未验证不是免责）；⑤**改过非文档文件却没有独立验证**（`verify_work` → verified，取最后一次改动之后的结论）→ 要求起独立验证者复检（A2b-5；只在工具真注册时要求）。命中则 append `[system 纠正]` 并**游标回归 request**；提醒有上限（默认 2），超限如实结束（runner 据同一判据补 `stopReason:'goal-incomplete'` / `'verification-missing'`）。嵌套运行（子代理/peer）装配处传 `requireGoalCompletion:false` 豁免**表态**；验证核验**仍继承**（两块标志相互独立，2026-09-16 拆开）。见 `spec/a2-plan-goal.md` A2b / A2b-2 / 演进7。
- `recover-text-loop` step（steps/recover-text-loop.ts）：**2026-09-14 已接真实主链**——append user 纠正消息（`[system 纠正]` 前缀）打破重复 → 回 request；闭包计数超上限（默认 2）放弃 end（`text-loop-abandoned`）。由 `detect-text-loop` 命中后进入。
- `detect-text-loop` step：**2026-09-14 已接真实主链**——装在 request 的文本出口（`textNext: DETECT_TEXT_LOOP_STEP_ID`），命中 → recover，未命中 → `completion-guard`（未装完成契约时 `end`）。判定读**当前用户回合**的文本段（回合边界见 §3.1）。
- `detect-overflow` / `compact` step：**已接入真实循环**（2026-09-09）——detect 读 request-step 置的 `ctx.overflow`；compact 跑真 `compactSession`（session/compaction.ts 规则摘要 + 保留窗口逐次减半 + 熔断 maxCompactions=2 fail-loud）。装配于 AgentRunner 主链（runner 无条件加两 step）。
- `tool-dispatch` step（agent/tool-dispatch.ts）：消费 pendingCalls 执行并行 + append 串行。

**on/error 接线（已落地）**：request step 的 `llm.complete` 错误经 dispatchErrorPoint（on/error 决策点）——plugin 可拦/吞（handled → 结束本轮）/放（propagate 默认上抛）。见 spec/decision-points.md。**演进注**：context-length 400 属内置恢复，request-step 在 on/error 之前就路由 detect-overflow，不经 on/error（plugin 不拦内置自愈）；熔断耗尽的 compact throw 也绕开 on/error（step 自身错误，CLI classify 打原文）。

（textLoop 自愈接线已于 2026-09-14 落地，见 §3.1——不再是 Out of Scope。）

## Testing Decisions

- **测什么**：调度器的推进机制 + step 组合行为，不测 LLM。
- **好测试的样子**：①注册 steps + initial → run 从 initial 逐 step 推进到 end；②step 返回 next 指向另一 step → 游标转移；③textLoop 命中：detect 返回 recover → recover 返回 request → 游标回归（执行序 detect→recover→request→detect，steps.test.ts）；④textLoop 未命中：跳过 recover 直达后续；⑤overflow 信号注入 → compact step → 回 request 且 request 再次执行（requests===2，overflow.test.ts）；⑥outcome 指向未注册 step → throw；⑦循环护栏超限 → throw；⑧step 可经 EventLog append 事件（run 后 log.snapshot 反映）。
- **在哪测**：`packages/core/test/session/scheduler/` 下 6 文件——`scheduler.test.ts`（推进/校验/护栏）、`text-loop.test.ts`（检测纯函数 + 边界 + **回合边界**）、`text-loop-step.test.ts`（两个 step 直测：命中/未命中/未命中去向可配/纠正落盘/超限放弃）、`steps.test.ts`（detect/recover/回归组合）、`overflow.test.ts`（overflow/compact + 注入信号）、`completion-guard.test.ts`（完成契约：判据纯函数 + 放行/回归/有界放弃；E2E 在同层 `test/agent/goal-completion.test.ts`）。**真实接入的 E2E** 在 `test/agent/text-loop-recovery.test.ts`（真 AgentRunner + LLM mock：重复文本被兜底 + 每轮不同文本时静默）。
- **seam 确认**：只测 Scheduler.run 的推进 + step 的 run 返回，不测内部游标实现。

## Out of Scope

- 真实 LLM transport（后续模块，v1 注入信号）。
- compaction 引擎 / fork / 真实工具执行。
- 决策点体系的具体拦截实现（各 step 落地时经 ctx 加）。
- 与 CLI 的装配。

## Further Notes

- **本 spec 是 daluo 与前两代的最大背离点**：前代 1297/957 行单循环 + if；本 spec 是零分支主循环 + 具名 step。验证判据 = grep 调度器/**主循环**无 overflow/textLoop/compaction/fork 关键词（step 内、request-step 的 outcome 路由不算违规——分支以 step 表达，检测逻辑在 step 的 run 里）。
- 护栏上限是「调度器不信任 step 会停」的保护，非业务逻辑；与 seq 上限/契约校验同理，属 fail-loud。

## 演进：红线③**机械化** + 判据口径细化（2026-10-15）

> 这一节已迁出（2026-11）：正文见 `scheduler-history.md`（同名小节）。

## 演进：回合让出 `waiting`（`P2`，2026-11-19）

**缺口（研究结论）**：后台任务（bash `run_in_background` / 异步子代理）此前只能靠模型**反复调
`task_list` 轮询**——每次轮询 = 一次工具往返 + 一次 LLM 请求，任务越慢烧得越多；而"等 5 秒"这件事
模型根本没有阻塞手段，只能空转。若存的 `TaskWait` 让出回合、由后台事件唤醒。

**做法**（回合是 steps 链的一段，所以是**新 step** 不是 if）：
- **工具** `task_wait`（`agent/tools/task-list.ts` 的 `createTaskWaitTool`）：进程内**阻塞等**
  目标后台任务出现终态（25ms 轮询 registry，**零 LLM、零工具往返**）；等到 ⇒ 直接带回终态摘要
  （bash 输出尾行 / 子代理 reply）；`timeoutMs`（缺省 60s，上限 10min）到点仍未完 ⇒ 结果带
  `{status:'timeout', pending:[...], daluoWait:{yield:true}}`；`yield:false` 时不带标记（普通结果）。
  `task` 省略 = 等所有在跑的任务；`timeoutMs: 0` = 只看一眼。registry 是**进程内运行态**
  （原则①豁免），不进日志。
- **步骤** `wait`（`session/scheduler/steps/wait.ts`）：tool-dispatch 之后检查本批结果里有没有
  `daluoWait.yield` 且 pending 非空 ⇒ `ctx.waitStop = {pending}`、`next:'end'`、`reason:'waiting'`；
  否则照常回 repeat-guard（链顺序不变，分支在链上可枚举/可单测）。
- **收尾**：`RunStopReason` 增 `'waiting'`（**有意收尾，不是失败**；`STOP_REASON_EXIT_CODES` 里
  与 `plan-submitted` 同为 0），runner 把 `describeWaitStop()` 写进 reply/notice：
  「已让出本轮等待后台任务（…仍在跑）——任务完成后重新发起一轮，用 `task_wait` / `task_list` 取结果
  （会话上下文都在日志里，不会丢）」。

**边界（如实记）**：
- **v1 不做自动续跑**：宿主/用户在看到 `stopReason:'waiting'` 后决定何时继续（chat/TUI 可提示；
  CLI 单次 run 退出码 0 但语义是"等"）。自动唤醒需要宿主持久监听 registry，属产品层接线，未做。
- **进程内**：registry 进程死即灭——`waiting` 只对**同一进程内**的后台任务有意义；进程退出后
  任务不存在，"继续"也只是重新提问（与 `task_list` 的运行态语义一致）。
- `waiting` 只由 `task_wait` 的显式让出触发；普通 `task_list` 轮询行为不变（模型仍可轮询，只是不再需要）。

**测试**：`test/agent/task-wait.test.ts` 4 例——task_wait 等到终态带回摘要（含输出尾行）；
超时带 pending + `daluoWait.yield` 且 `yield:false` 不带标记；不存在/无在跑/省略 task；
**runner 接线**：首轮 `task_wait` 超时 ⇒ `stopReason:'waiting'`（记 reply 说明），后台任务完成后
再跑一轮 ⇒ `task_list` 结果里能取到 `WAITDONE`、同一会话两条 user 事件（上下文不丢）。

## 演进：调度器不再吞掉 outcome 的 `reason`（中断要能自证，2026-12-04，外部审计 `agent-loop.md`）

**问题**：`request-step` 在 LLM 请求期间撞上外部 abort 时返回 `{ next: 'end', reason: 'aborted' }`，
而 `Scheduler.run` 只认 `next`，把 `reason` 丢了。`end` 只说明「停」，不说明「停得对」——于是
`RunOutput` 上「用户中断」与「模型答了个空」完全同形（`reply:''` + `stopReason:undefined`）：
直接调 `run()` 的库/headless 调用方无法区分，编排器与评测会把中断记成完成。CLI/TUI/acp 各自用
**自己的** signal 兜了这一层，但核心产物本身在撒谎。

**决定**：
- `RunResult` 增 `endReason?: string`——调度器**不认识**这些原因（它们是 step 的词汇），但把结束那一步
  的原话带出来，不替调用方解释；
- `RunStopReason` 增 `'aborted'`；
- runner 据 `endReason === 'aborted'` 出 `stopReason:'aborted'`，且**优先于其它所有信号**：中止是本轮
  其它信号（没跑完的闸、没表态的目标）的解释，报成别的会把「人按了停」误归因成「它自己坏了」；
  `notice` 留空（中断不是故障，不追加「未完成」文案）。

**判据**：`runner.test.ts`「请求期间被 abort ⇒ `stopReason='aborted'`」——fetch 挂起直到 abort，撤回
runner 接线 ⇒ `expected undefined to be 'aborted'`。

**边界（如实记）**：`Scheduler.run` 的 step 之间仍无取消门、`tool-dispatch` 一批工具仍会全部跑完——
那是 `spec/session-runtime` 侧另一条审计项，未在此修。

### 补：中断判据还要直接读信号（同日第三轮对抗）

上面那笔只认 `endReason === 'aborted'`，而 `reason` **只在 `request-step` 的 LLM catch 里产出**。
中断落在别处就没有它，最典型的是 `task_wait` 让出：工具在等人时被 abort，`task-list` 如实返回 pending，
`wait` step 给出 `reason:'waiting'` —— 那是**成功档**（`STOP_REASON_EXIT_CODES.waiting = 0`），
于是「用户按了停」被记成「主动让出本轮」，退出码 0。

**决定**：`被中断 = endReason === 'aborted' || input.signal?.aborted === true`。信号是这一轮唯一不会撒谎的
事实（`边界段` 早就在用它跳过自动记忆提取）。优先级不变：中断仍排在其它所有 stopReason 之前。

**判据**：`runner.test.ts`「abort 落在让出等待的路径上也要自证」——工具返回让出标记并在返回前 abort，
改前 `expected 'waiting' to be 'aborted'`，改后 10/10。
