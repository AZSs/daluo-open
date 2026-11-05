# plan 模式（工具对齐批次 4）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 claudecode EnterPlanMode/ExitPlanMode、dsh & sirius-base plan/exit_plan_mode。契约演进加入 `plan/mode` 事件。

## Problem Statement

agent 面对复杂任务时，需要「先只读探索制定计划，用户/自身确认后再动手改」的两阶段工作流。需要一个 plan 模式：活跃时只读（不写文件不改代码），退出时提交计划。

## 关键决策

1. **plan/mode 必须进事件日志**（`plan/mode {active}` → `state.planMode`）：跨回合状态（「第1轮先出计划，第2轮批准」跨 run），同比 todo 理由（ctx 每 run 重建即丢；compaction 会擦「从 tool-call 反推」的路）。
2. **只读约束经决策点（非硬编码分支）**：`ToolPreExecution.mode`（dispatch 从 `log.state.planMode` 镜像）→ `policy` 的 plan 分支：只读工具放行、bash 仅 `SAFE_READONLY_PROGRAMS` 放行（余 ask）、其它有副作用工具 deny。**「只读」= 无外部世界副作用（不写文件/网络/进程）**——故仅 append 会话事件的元数据工具（goal/todo）也放行（在计划模式里照常产出 todo 步骤清单/目标），write/edit/multiedit/remember/subagent 仍 deny。**声明：护栏非安全边界**（bash 重定向等残余，真边界是沙箱/OS 权限）。
3. **工具对**：`enter_plan_mode` / `exit_plan_mode({plan})`（工厂注入 append plan/mode）。
   ~~exit 直接退出返回 plan 文本（不做 askQuestion 审批）~~ —— **2026-09-14 改判：exit 是「结束回合」的动作**。
   原设计的漏洞（实测暴露）：exit 只 append 事件 + 返回 tool_result，**回合照跑**，于是「交计划」
   在协议上没有任何后果（上游六家都是「阻塞问用户」或「结束回合」，没有一家是「翻状态继续跑」）。
   现定义：`exit_plan_mode` 声明 `Tool.concludesTurn`（`spec/tool-registry.md` 演进节）→
   **dispatch 命中即收尾**，`runner` 取该工具产出（计划文本）作为 `reply`，并置 `stopReason: 'plan-submitted'`。
   **仍不做 askQuestion 审批**（那是可选的下一步：有通道时问「按此计划执行吗」）——先做「结束回合」这一半，
   因为它**无交互通道也成立**（headless CLI 没有用户可问）。
4. **指引分两层**：主动引导走静态 system（`PLAN_PROMPT`，`capability: 'plan'` 装配——引导 agent「大改动先 enter_plan_mode」）；状态提醒走动态 context 块（kind `plan-mode`，`state.planMode` 活跃时才注入，不进静态 system——静态前缀字节稳定）。

## 契约影响

`plan/mode` 事件（schema + fold `state.planMode` + spec/session-event.md + 测试同 commit）。

## Testing 判据

enter→exit 投影翻转（含 exit 空 plan 默认文本）；plan 活跃时 write 被 deny（policy 挂载）、goal/todo 放行（会话元数据写非外部副作用）；跨轮 planMode 持久化。

## 演进：收敛压力（plan-guard，2026-09-14 真跑后加）

**问题（真跑复现，非推演）**：拿真需求在 `opencode`（6095 文件）上跑「只读探索 + 出计划」——
模型**第 3 轮就自主 `enter_plan_mode`**（护栏生效：写类调用 0 次尝试、0 次写入，方向也对：
ground truth 的 5 个关键文件命中 4 个），但**到 60 轮预算耗尽都没调用 `exit_plan_mode`**：
**一份计划都没提交**，60 轮里 assistant 文本产出 **0 段**。

**根因**：所有「该收尾了」的压力都装在**文本出口**（`completion-guard` 只在文本出口触发），
而纯 tool-call 循环**永远走不到文本出口**。这与 `f028d16` 修的「只调工具的 run，所有结束闸都够不着」
是**同一个根**，只是这次表现为「计划出不来」而非「run 崩掉」——它撞上的是轮次预算，而不是「你该交计划了」。

**决策：加 `plan-guard` step**（`session/scheduler/steps/plan-guard.ts`，装配位置
`tool-dispatch → repeat-guard → denial-guard → plan-guard → budget-guard`，每批工具结果看一次）：

- **计数从哪来**：`log.state.planMode` 为真时，数**最近一次 `plan/mode{active:true}` 之后的
  `message/assistant` 条数**（从事件日志推导，不新增状态；跨轮/续跑天然正确）。
- **两档提醒 + 封顶**（对齐 `denial-guard` 的既有形态）：`turns === 8` / `=== 14` 各注入一条
  `[system 纠正]`（点名「已 N 轮、仍未 exit_plan_mode，请立刻收敛提交计划」）；
  `turns >= 20` → `end`，`reason:'plan-unconverged'` → `stopReason:'plan-unconverged'` +
  终止说明写进返回文本（对齐 budget/denial/repeat 的优雅停语义）。
- **阈值理由（诚实标注：我们的选择，非抄来的数）**：事故形态是 **57 个 plan 轮不收敛**；
  20 轮 ≈ 40 次工具调用，仍允许充分探索，同时把「无边界探索」变成有界且可解释的停。
  Tianshu 的 `exploration-stall`（只读连续 12 提醒/15 硬拦，`src/agent/exploration-stall.ts`）是相邻参照，
  但它按「只读轮」计、与 plan 模式无关，故不照搬其数值。配置接缝：`createPlanGuardStep({ nudgeAt, planMaxTurns })`。
- **退出即重置**：`exit_plan_mode` 后 `planMode=false` → guard 直通（再次进入才重新计数）。
- **不强制退出**：guard 不替模型调 `exit_plan_mode`（计划必须由模型产出）；它只做「提醒 + 有界止损」。

**指引层：闸不够，还要让模型**不需要被止损**（2026-09-14，探针 3 后补）**

探针 3 的关键事实：`plan-guard` 在 plan 轮 8 / 14 各注入了一条 `[system 纠正]`（文案已写明「立刻收敛…
再有 N 轮仍未提交会被停止且拿不到计划」），模型**两次都没采纳**，最终 20 轮被止损、无计划产出。
即：**闸能兜底，但提示词没给它「够了的信号」**——现有指引只说「怎么进、怎么提交」，没说
**何时算探索够了、计划该含什么**。

故三处补指引（都属「指引」而非新机制）：

| 位置 | 现状 | 补什么 |
|---|---|---|
| 静态 `PLAN_PROMPT`（`system-prompt.ts`，装配 plan capability 时进 system） | 只说「先 enter 只读探索，制定计划后 exit 提交」 | **计划要素**（改哪些文件 / 分几步 / 每步怎么验证 / 风险）+ **收敛纪律**（信息够支撑计划就停；别为完备无限探索；harness 有轮数上限，超限直接停且**计划拿不到**） |
| **动态 context 块**（`request-step.ts`，plan 活跃时**每轮**注入） | 只说「当前处于计划模式：只读探索…」 | **实时预算**：`已探索 N 轮（上限 M）`——每轮可见自己的消耗（比一次性 `[system 纠正]` 显眼；轮数从事件日志算，复用 `planTurnsSinceEnter` 单一来源） |
| `exit_plan_mode` 的 `plan` 参数说明（工具 schema，模型必读） | 「计划内容（要做什么、怎么做、验证方式）」 | 与静态指引一致的**要素清单**（改哪些文件 / 分几步 / 怎么验证） |

**实测结果（探针 4，2026-09-14 晚）：指引层三处都补了，但**没改变行为**——诚实记档的负结果。

| 试次 | 场景 | plan 轮 | 提醒数 | `exit_plan_mode` | 结果 |
|---|---|---|---|---|---|
| 3/3 | opencode 6095 文件（同协议，并行跑） | 20 | 2 | **0** | 到上限被停，**无计划** |
| 1/1 | **小任务对照**（2 文件合成项目，同指引） | 5 | 0 | **1** | **9 轮自主提交计划**（含现状/文件/步骤） |

→ **结论：不是「提示词没说清何时收敛」，而是规模相关**。同一套指引下，探索空间小的任务自然收敛、大的不收敛。
trace 里的结构性事实：大仓库那 3 次**全程 assistant 文本 0 段**——模型一直在纯 tool_calls 循环里，
从不产出文本 ⇒ **任何「想清楚就提交」式的劝导都撞在同一堵墙上：它没有停下来想的那个回合**。
（对照：`spec/compat-guards.md` §1 记过 codex 主循环注释「只要压缩正常就不担心死循环」——业界对「模型自己会停」的假设同样不可靠。）

## 演进：提示词拿来主义 + 一个我们缺的配套设计（2026-09-14，六家逐字实读后）

**做法**：提示词层不再自己憋，**逐字读六家再改写**（`spec/compat-guards.md` 的方法论）。逐字取源与借鉴点：

| 来源（逐字实读） | 借鉴的是什么 | 原文关键句 |
|---|---|---|
| claudecode `src/utils/messages.ts:3227` | **回合终止不变量** | *your turn should only end with either using the AskUserQuestion tool OR calling ExitPlanMode. **Do not stop unless it's for these 2 reasons*** |
| opencode `packages/opencode/src/session/prompt/plan-mode.txt:2,63-67` | 同上（实验路径）+ 阶段化 | *Phase 5: Call plan_exit tool* / *you MUST NOT make any edits…* |
| codex `codex-rs/collaboration-mode-templates/templates/plan.md:1` | **三段走 + decision-complete** | *You work in 3 phases…it must be **decision complete*** |
| opencode `session/prompt/plan.txt:4-9` | 只读硬约束措辞 | *CRITICAL: Plan mode ACTIVE… This ABSOLUTE CONSTRAINT overrides ALL other instructions* |
| Tianshu `src/prompt/volatile.ts:74-139` | 「一鼓作气推进、不要每轮停下来问」 | *推进节奏 — 一鼓作气把计划推到成熟* |

我们**改写**（不是照抄）：合并成「硬约束 + 回合终止不变量 + 三段走（理解→设计→提交）+ decision-complete」，
并**适配差异**——我们**没有计划文件**（本 spec Out of Scope），故计划写在 `exit_plan_mode` 的参数里
（claudecode/opencode/sirius 都是「增量写计划文件」+ `## Plan File Info`，直接抄会指向不存在的文件）。
每句的出处写进了 `PLAN_PROMPT` 的注释（本仓红线：不得伪造血统，参考要标明是参考）。

### 更重要的发现：**六家的提示词都配套一个我们没有的机制**

| 项目 | 「交计划」在协议上意味着什么（逐字实读） |
|---|---|
| claudecode | `ExitPlanMode` 的 `checkPermissions` 返回 `behavior:'ask'`（`ExitPlanModeV2Tool.ts:233-238`，「Exit plan mode?」）→ **阻塞等用户批准**；批准后返回「User has approved your plan. You can now start coding.」（同回合继续） |
| opencode | `plan_exit` 内 `question.ask`（`src/tool/plan.ts:30-44`）→ 选 No 抛 `Question.RejectedError`，选 Yes 注入 `agent:"build"` 消息 → **阻塞 + 切换 agent** |
| sirius / dsh | `ExitPlanMode.onApprove` / `exit_plan_mode` 内 `userQuestions.ask(Approve / Keep planning)`（`sdk/…/plan-mode.ts:76`、`plan-mode/src/index.ts:302-317`）→ **阻塞审批门** |
| Tianshu | `plan action=submit` → 审批卡（`src/tools/plan.ts:246,290`）；批准才解锁写操作 |
| codex | 无 exit 工具：助手文本输出 `<proposed_plan>` 块（`turn.rs:2084` 提取）→ **回合结束**，TUI 侧再弹确认 |

**共同点：调 exit ≠ 翻个布尔值**——它是**把控制权交回用户**（阻塞审批，或结束回合 + 客户端确认）。
而我们的 `exit_plan_mode` 只是 append 一个 `plan/mode{active:false}` 事件、把计划当 tool result 返回，
**回合照跑、没人被问、控制权没转移**（`spec/plan-mode.md` 决策 3 当初有意「不做 askQuestion 审批」）。
这就解释了实测：在大仓库里模型**感觉不到「交计划」是个把这活儿交出去的出口**，于是继续探索。

**第二轮实测（拿来主义提示词，探针 5，同日）**：把上面那张表的句子都合进 `PLAN_PROMPT` 后，同协议并行跑 3 次 →
`exit_plan_mode` 仍是 **0/3**（1 次进了 plan 模式但 21 轮未提交；2 次**连进都没进**，40 轮撞预算），
三次 assistant 文本仍为 **0 段**。即：**提示词层（自写与拿来主义）两轮都无效**——
与上表一致：**我们的提示词缺的不是措辞，是它配套的那个机制**。那句「回合只能以这两种方式结束」
在没有「交回控制权」的 exit 语义下是**空指**。

**第三轮实测（语言 A/B，探针 6，同日）**：假设「英文提示词表达更好、模型更遵守指令，我们也换英文」——
**被证伪**（同协议、**同条件同时段**各跑 4 次）：

| 臂 | 进 plan 模式 | `exit_plan_mode` | 轮次 |
|---|---|---|---|
| 英文（plan 相关三处全换英文，且**上游原句本就是英文**、少一层转述） | **0/4** | 0/4 | 40 / 40 / 40 / 40（全撞预算） |
| 中文（现状） | **4/4**（第 1、1、1、3 轮就进） | 0/4 | 21 / 21 / 21 / 23（plan-guard 在 20 个计划轮止损） |

→ **对当前模型（deepseek-v4-flash）中文不劣、且进入率明显更好**（0/4 vs 4/4 分离）。
故**不换英文**，维持中文提示词。
另一个次要发现：中文臂进入率波动很大（历史三轮：3/3、1/3、本次 4/4），说明**进入率受时段/环境因素影响**，
语言不是主因。**唯一稳定的事实是：累计 18 次真跑，`exit_plan_mode` 提交 0 次。**

**是否补这个机制属独立决策**（改决策 3，且要处理「无交互通道时怎么办」：headless 下没有用户可问，
claudecode 的做法是 `requiresUserInteraction()` 按场景返回 false）。候选形态（**未实现**）：
①`exit_plan_mode` 后**结束回合**（run 以「计划」为产出收尾，stopReason 如 `plan-submitted`）——无审批通道也成立；
②有 `askUser` 通道时**阻塞问「按这个计划执行吗」**（对齐六家）；③对齐 Tianshu 的机制兜底（无工具轮 / kick）。

### 机制层候选（提示词之外，仍未实现）

候选（**未实现，待决策**）：

1. **强制文本轮（kick）**：plan 轮达阈值时，该轮 request **不提供工具**（或只提供 `exit_plan_mode`），
   逼模型产出文本/计划。参照 Tianshu `convergence-detector`：首次直落 L3 会**降级为 kick 缓一轮**（`src/agent/loop.ts:3039`）。
   **代价**：需改 spec——本仓当前把 `concludesTurn`（工具结束回合）明确列为「不定义」（`spec/tool-registry.md`），
   且要处理与完成契约（文本出口）的交互。
2. **产品侧 `--plan`**：CLI 显式进入 plan 模式；探索阶段结束后由 harness 发起**一次无工具的总结请求**产出计划。
   把「交计划」从模型的自愿行为变成 harness 的收尾步骤；顺带解决**进入率**问题（探针 2 曾 30 轮都没自主进入）。
3. **降 `planMaxTurns`**：只更早止损，**不解决产出**——单独做没有意义。

### 机制层第二件：**确定性 kick**（收走探索工具一轮，2026-09-14 加）

**先澄清一条不能引的先例**（实读纠正）：Tianshu 的 `abortCause: 'no-tool'` 指的是「连续**没有工具输出**」，
其注释明说含义是「工具权限/定义与任务不匹配」，**与我们的形态相反**（我们每轮都有工具调用）；
其 `shouldKick`（`dissipative-kick.ts:52`：`momentum < 0.2 && stability < 0.3`）自带注释承认
`stability < 0.3` 在 `doom='none'` 下**数学不可达**、901 帧实测**发火率 0.0%**——即**死代码**。
故本机制**不作为对齐上游**，是本仓自己的设计（差别在**确定性**：按 plan 轮数分层，不依赖模糊分数）。

**形态**：plan 轮数达 `kickAt`（缺省 16，介于提醒档 [8,14] 与止损档 20 之间）时，**下一个 request
不提供探索工具**（工具面收窄到只剩 `concludesTurn` 的工具，即 `exit_plan_mode`），并注入一条
user 说明（「本轮不提供探索工具：请直接产出计划，或用 exit_plan_mode 提交」）。
**只 kick 一轮**（消费即清），之后恢复全工具面；仍受 20 轮止损兜底。

**为什么是这个形态**：实测（14+ 次）显示模型**永远在 tool_calls 循环里、assistant 文本 0 段**——
所有「想清楚就提交」式的劝导都撞在「它没有停下来想的那个回合」。**改变可选动作集**（而不是再说一遍）
是唯一还没试过的杠杆，且判据确定、可测。

**实测（探针 8：kick 版，同日）——** **首次拿到计划**：同协议跑 3 次 →
**3/3 都调用了 `exit_plan_mode`**（各 1 次，18–19 轮收尾，kick 说明各 1 条）。
对照：此前 **18 次真跑 0 提交**。且三次的**最后一次工具调用都是 `exit_plan_mode`** ⇒ `concludesTurn` 生效
（run 当场收尾、reply = 计划全文、`stopReason: 'plan-submitted'`）。

**规划质量评审（首次可评，对照真实 commit 的 5 个改动文件）**：

| 试次 | 计划长度 | 要素（改/文件/步/验证/风险） | ground-truth 文件命中 |
|---|---|---|---|
| 1 | 2964 字符 | 全中 | **2/5**（registry.ts, runtime-flags.ts） |
| 2 | 3636 字符 | 全中 | **0/5**（路径名不匹配） |
| 3 | 2916 字符 | 全中 | **3/5**（registry.ts, session/tools.ts, runtime-flags.ts） |

**run3 人工抽验（本仓「断言先取源」纪律）**：它自称「已核实的现状」的 5 处引用**逐条属实**——
`tool/code-mode.ts:202` 正是 `CodeModeTool = Tool.define(`、`:224` 正是 `Permission.visibleTools(...)`、
`permission/index.ts:216` 正是 `visibleTools` 定义、`session/tools.ts:385` 正是那个**无条件注册 MCP 工具**的循环、
`runtime-flags.ts` 确实没有 `experimentalCodeMode`；它甚至选对了**真实 commit 加测试的那个文件**
（`test/tool/registry.test.ts`）与 flag 惯用法（`enabledByExperimental(...)`）。
**结论**：方向与关键落点对、引用不造假；**召回不全**（5 个真实改动文件常只命中 2–3 个），
个别验证命令仍是「以 package.json 实际键名为准」的现场确认式猜测。

**Testing 判据**：`plan-guard` 在 `turns === kickAt` 置 `ctx.planKick`（其他轮不置、只置一次）；
`request-step` 在 kick 轮把工具面收窄到只剩 `concludesTurn` 工具 + 注入说明，**消费即清**（下一轮满血）；
**E2E**：plan 循环走到 kick 轮 → 该轮请求的 tools 只含 `exit_plan_mode`（不含 read/grep）、含 kick 说明；
mock 回文本 → run 以该文本收尾。**零回归**：非 plan 模式永不 kick。
**变异验证**：①不置 `planKick` → E2E 红；②request-step 不收窄工具面 → E2E 红（tools 里仍有 read_file）。

**Testing 判据**：纯逻辑 `planTurnsSinceEnter`（无 plan/mode → 0；active 后计入；exit 后归零；再次 enter 重新计）；
step（plan 未激活 → 直通；8、14 各提醒一次且不重复；20 → `end` + `planStop`；非法阈值 fail loud）；
**E2E**：mock LLM 进 plan 后无限只读探索 → 提醒落盘 2 条、`stopReason='plan-unconverged'`、
返回文本含「未收敛」；**对照**：进 plan 后按时 exit → 无提醒、无 stopReason。

## 演进：`--plan` 显式入口（2026-09-14，产品侧）

**动机（实测）**：plan 模式的**自主进入率不稳**——历史四轮同协议真跑分别是 3/3、1/3、4/4、本轮 1/3。
即「用户想要计划」这件事，此前**完全依赖模型自己决定进不进**；不进则整条链（只读护栏 / 收敛提醒 /
kick / 收尾）都不生效。**上游六家没有一家靠模型自觉进**：claudecode 是用户切换（shift+tab）、
opencode 是 `/plan` 或 agent 选择、codex 是 `/plan` slash command、sirius/dsh 也一样——
**plan 模式是「用户显式选择的工作模式」，不是模型的自主行为**。

**决策**：加 `RunInput.startInPlanMode?: boolean` + CLI `daluo run --plan`（`--help` 的用法行同步）。

- **语义**：run 启动时由**入口**append 一条 `plan/mode{active:true}`（在 `message/user` 之前）——
  即「用户要求这次先在计划模式下做」。**进日志**（跨轮/重放一致，同既有 plan/mode 语义），
  **不是**进程内开关：`log.state.planMode` 直接为真，policy 只读护栏、`plan-guard` 的轮数计数
  （`planTurnsSinceEnter` 从最近一次 enter 起算）、kick、`concludesTurn` 全部照常生效。
- **不替代**模型的 `enter_plan_mode` 工具（仍可用，重复 enter 幂等）。
- **不改**「退出」语义：仍然靠 `exit_plan_mode`（现在会结束回合）。
- 装配接缝：`run.ts` 传 `startInPlanMode: parsed.flags.has('plan')`；chat/tui 暂不接（需要时再加）。

**Testing 判据**：`startInPlanMode: true` → 日志首事件含 `plan/mode{active:true}` 且
`log.state.planMode === true`；**首个 request 就带计划模式上下文块**（不依赖模型自觉）；
写类工具在 plan 模式被拒（护栏生效）；`--plan` 解析进 flags（CLI）；
**零回归**：不传该位 → 行为与现在完全一致（首事件无 plan/mode）。
**变异验证**：①runner 不 append 该事件 → E2E 红（首请求无计划块）；②CLI 不传该位 → CLI 用例红。

### 实测：`--plan` 是这轮最实的一件（探针 9，同日）

同协议（opencode 6095 文件），**任务文本里完全不提「计划」**，只给需求；三次真跑：

| 指标 | 结果 |
|---|---|
| 进入计划模式 | **3/3**（`plan/mode [true,false]` 三次一致）——此前靠自觉是 3/3、1/3、4/4、1/3 的抽奖 |
| 提交计划 | **3/3** |
| ground-truth 文件命中 | **4/5、3/5、3/5（均值 3.33）**——对照同机制但靠自觉进入的 kick 臂：2/5、0/5、3/5（均值 1.67） |

⇒ `--plan` 同时解决**进入率**与**计划召回**。**归因诚实标注**：两臂 prompt 措辞不同（旧臂写「先只读探索…然后给出计划」，
新臂只给需求），故召回差异**不能单独归因于 `--plan`**。

### 未采纳的改进：必查清单（探针 10，A/B 后如实记档）

**做法**：kick 说明与静态指引加「每步带 `路径:行号` 锚点 + 核不到写『未核实』+ 原因 + 提交前五条自检
（入口 / flag 定义与读取 / 调用方 / 测试 / 未核实项）」。同 `--plan` 配置再跑 3 次对照：

| 臂 | 锚点数 | 带「未核实」段 | 引用仓库路径（真实存在 / 幻造） | GT 命中 |
|---|---|---|---|---|
| 基线 `--plan` | 0 / 0 / 3 | 0/3 | 7/5/6（7/5/5 真，**0/0/1 幻造**） | 4/5、3/5、3/5 |
| 清单臂 | **5 / 10 / 7** | **3/3** | 9/6/12（9/5/10 真，**0/1/2 幻造**） | 3/5、1/5、3/5 |

**结论（诚实）**：清单**改善了计划的形态与自述质量**（有锚点、有「未核实」段、引用更多真实路径），
**但没有改善与真实改动的吻合度，也没减少幻造**；两个 3 次样本的差异在噪声内，**不声称改进**。
**保留该清单**（形态改善对消费者有用：执行者能分辨哪些已核实），但**不记为「提升召回率」的方案**。

## 演进：auto 档——进 plan 模式的**确定性判据**（2026-09-14，产品侧）

**先纠正一个前提**（六家逐字实读）：并不存在「大多数 agent 默认 auto」。真实分布是——

| 项目 | 谁决定进 plan | harness 自动判据 |
|---|---|---|
| claudecode | ①用户（`/plan`、shift+tab、`--plan-mode-required`、config）②**模型工具 `EnterPlanMode`**（其 prompt 里列了 7 条「何时该进」判据）③teammate/config 驱动 | **无**（复杂度判据只在**给模型看的 prompt** 里：`>2-3 files`） |
| codex | **仅用户**（`/plan`、shift+tab） | **无，且反向禁止**：`turn_input.rs:61-65` *Automatic work may neither leave an existing Plan mode nor enter it* |
| opencode | 用户选 `plan` agent；模型有 `plan_exit`（`plan_enter` 实现未核实） | **无**（"何时该进"的判据在 `plan-enter.txt` 给模型） |
| **Tianshu** | ①用户 shift+tab ②模型 `plan action=enter_mode` ③**harness 自动** | **有**：`classifyPlanMethodology()==='full'` → 发 constitutional advisory **建议**模型进入，**明说「绝不直接改 plan mode」**（`plan-mode-advisor.ts:88`）；默认 auto |
| dsh | **仅用户** `/plan`（plan mode 是 *soft guidance*） | **无** |
| sirius | 用户选 plan agent + 模型 `plan_enter/plan_exit` | **无** |

**我们的证据（为什么不能照抄 Tianshu 的 advisory）**：本仓实测——对这个模型，**劝导类干预五次全零效果**
（自写/拿来主义/换语言/计划文件/实时预算），而**机制类立刻生效**（kick 收走工具 → 提交 3/3）。
故 daluo 的 auto 档**直接置位**（不 advisory）：与 `--plan` 同一条机制路径，只是判据来自 harness。

**判据（确定性、循环开始前定）**：`shouldAutoPlan({ prompt, repoFiles })` —— 两条**同时**满足：

1. **改动意图**：prompt 命中改动动词（中：改/加/实现/重构/迁移/修复/新增/删除/替换/接入；英：add/implement/refactor/migrate/fix/change/update/wire）。
2. **工作区非琐碎**：仓库文件数 ≥ `AUTO_PLAN_MIN_FILES`（缺省 **200**，跳过 `node_modules`/`.git`/`.daluo`；有界扫描）。

**为什么是「循环开始前 + 文本/规模」而不是「等它出手改再拦」**：实测（探针 11）——大仓库 + 改动型任务、
不给 `--plan`，两次真跑分别 **24 轮/44 次调用**与 **31 轮/61 次调用**，**两次都从未发生任何改动**（也没进 plan 模式）。
即「等首次写操作」这个信号**不会出现**；并且这也说明大仓库上普通「去实现」任务会**空转**——
auto-plan 顺带把这类任务变成「先出计划、再实现」。

**档位**：`DALUO_PLAN_MODE=off|auto|always`（缺省 **auto**）；CLI `--plan`（= always + 只出计划）
与 `--no-plan`（= off）按次覆盖。阈值与判据**是本仓的选择**（Tianshu 的 `full` 判据依赖它的
task-contract/分支/深度层信号，我们没有那套输入），故按我们的输入定义，并标注**待真跑校准**。

**接线范围（2026-09-18 修）**：这条 env 由 `run`/`tui`/`chat`（经 `setupSession`）与 `mcp` 四个入口同源取；
`serve` 此前**没接**（只传了 `DALUO_PROFILE`，`planMode` 落回 server 的 `?? 'auto'`）——
于是「入口同源」这句在 web 这一口上等于没有：**网页里没有开关、env 也不认**（同一类档位两套待遇）。
已补 `planMode: parsePlanModeEnv(env)`；判据是**真跑**（真起服务 → 真 `POST /chat` → 读会话日志里有没有
`plan/mode{active:true}`；不设该 env 时不许有 = 阳性对照）。

**`planOnly` 与 `concludesTurn` 的关系（本轮细化）**：`exit_plan_mode` 是否**结束整个 run** 取决于
「用户是不是只要计划」——
- `--plan`（`planOnly: true`）→ 结束 run，reply = 计划，`stopReason: 'plan-submitted'`（用户只要计划）；
- 其他（含 auto 进入）→ **只结束计划阶段**，回合继续 ⇒ 模型带着刚提交的计划**进入实现**
  （对齐 claudecode `ExitPlanMode` 批准后 *"You can now start coding."* 的形态；此前我们一律结束 run，
  等于把 auto 变成「只给计划不干活」，产品上说不通）。

### 实测：auto 档解决了「进入」，暴露了「计划→实现」这一环（探针 12/13，同日）

**auto 档验收（探针 12，不给任何 flag，纯缺省判据 `DALUO_PLAN_MODE=auto`）**：大仓库 + 改动型任务 2 次 →

| 试次 | plan/mode | 轮次/工具数 | 提交计划 | **提交后的改动调用** |
|---|---|---|---|---|
| 1 | `[true,false]` | 40 / 73 | ✅ | **0** |
| 2 | `[true,false]` | 40 / 77 | ✅ | **0** |

⇒ **进入问题解决**（两次都从第 1 轮就在计划模式，且都提交了计划——此前靠自觉是抽奖）。
**但「计划 → 实现」这一环断了**：提交后它继续探索到预算耗尽，**一次改动都没做**。

**与普通模式的对照（探针 11，无 `--plan`、纯模型自觉）**：同样的大仓库 + 改动型任务 2 次 →
**24 轮/44 次调用**与 **31 轮/61 次调用**，**两次都从未发生任何改动**（也没进计划模式）。

**结论（2026-09-14 自我更正，重要）**：首版我写成「**这个模型**在大仓库上不做出手改动」——**错的**。
用户当场反驳：「你现在不也是这个模型吗」——**成立**：同一模型（deepseek-flash）在 ZCode 里整场都在
改这个仓（4000+ 文件）。即能力不是问题，**「这几次 run 里它没动手」才是有证据的表述**，
差异只可能在 **harness / 提示词 / 任务形态**一面。

**严格核验（结构化字段判，不按子串——首版测量用了宽松匹配，把 `2>&1` 当写模式、把 grep 出来的
文件内容里的 `error` 当错误，已纠正）**：4 次 run（auto 2 + normal 2）**写类工具调用 0、bash 真写模式 0**
（测度成立）；但**被拒结果 5/5/7/5 次**，其中 plan 模式那两次有 **4 次与 2 次是「plan 模式只读门拒掉
**只读** bash 命令」**（`ls A; echo; ls B`、`find … | head` 这类复合/管道命令——保守分词遇 `;`/`|`/`&&`
即 ask → 无通道 → deny）。

⇒ **下一件该做的不是「再实验」，而是修 plan 只读门**（本节「机制层候选」里那条被搁置的：
放宽到「按段判、每段 program 都安全」，**同时把 cwd 逃逸门补回 plan 分支**）。它对 auto 档是
**直接削弱**：auto 让每次改动型任务都先进计划模式，而计划模式里连 `ls; ls` 都被拒。
「auto → 计划 → 实现」最后一环是否也受影响，等这条修完再量。

**Testing 判据**：`shouldAutoPlan` 纯逻辑（改动意图 × 规模 四种组合；中英动词；问题型 prompt 不触发）；
`countRepoFiles` 有界 + 跳过 node_modules/.git/.daluo；runner：`planMode:'auto'` + 改动型 prompt + 大工作区
→ 启动即计划模式（首请求带计划块）；`planMode:'off'` 或问题型 prompt 或小工作区 → 不进入（零回归）；
`planOnly` 门：`--plan` 场景 exit 结束 run；非 planOnly 场景 exit 后**继续**（有后续实现调用）。
**变异验证**：①`shouldAutoPlan` 恒 false → auto E2E 红；②忽略 `planOnly`（一律结束）→ 继续-用例红；
③`planOnly` 恒真（一律结束）→ `--plan` 语义用例仍绿但 auto 继续-用例红（同一断言覆盖）。

## 演进：plan 模式的 bash 判据改为「OS 只读档 + 逃逸门」（2026-09-14）

**改判**：原实现是「只读程序白名单（8 项）+ 保守分词」——实测误伤 4–6 次/run（纯读的复合命令被拒），
且它把自述「非安全边界」的东西实现成了全场最严的门。**新判据**（plan 分支的 `shell` 分支，顺序即优先级）：

1. **禁命令兜底**（`forbidden` 子串）→ deny（与普通路径同源；fork 炸弹这类**非写**型危险在读只读档里也拦得住）。
2. **逃逸门接回 plan 分支**（此前 plan 分支绕过它）：`inspectBashEscape` 判 `escape` → deny；`ambiguous` → ask。
   它**本身按段判**（`splitSegments`），故 `ls A; cd /etc && x` 里的 `cd /etc` 照样被拦。
3. **有 OS 沙箱后端** → **放行任意命令**，但 `sandbox: { workspace, readOnly: true }`（`spec/sandbox.md` 只读档，
   **强制注入**、不受 `enableBashSandbox` 开关影响）⇒ 写被 OS 拒、读照跑。
   **「零误伤」是有条件成立的**（真跑修正）：首版裸 `deny file-write*` 会把 `git log`/`git status` 写 `/dev/null`
   一并拒掉（`Operation not permitted`）——即把策略层误伤换成了 OS 层误伤。加**精确字符设备写豁免**后才成立。
   故准确表述是：**除字符设备外零误伤 + 零漏检**。
4. **无后端平台（win32）** → 回退**现状严格判据**（只读程序白名单），记档为缺口（无 OS 强制可用）。

⇒ `ls A; echo; ls B`、`find … | head`、`grep -rn` 在 plan 模式下**放行**（darwin/linux）；
`echo x > f`、`sed -i`、`python -c 'open(f,"w")'` 由 **OS** 拒（不是字符串判定）；
`cd .. && …` 仍 deny（逃逸门）。

## 演进：交计划 → **实现指令**（2026-09-14，真跑驱动）

**背景（上一轮已落地的部分）**：`concludesTurn` + `planOnly` 让「交计划」有了两种后果——
`--plan`（planOnly）**结束整个 run**（reply = 计划、`stopReason: 'plan-submitted'`）；
非 planOnly（含 auto 档）只结束**计划阶段**、回合继续，想对齐 claudecode 批准后的 *You can now start coding.*

**真跑暴露的缺口**：非 planOnly 的「回合继续」**机制上成立、效果上不发生**。两轮 auto 档真跑
（opencode 6095 文件）里 Run 2 交计划后又跑了 **23 轮 / 41 次工具调用**（26 次 bash + 15 次 read_file），
**写工具调用 0 次**——它继续只读探索，从未落笔。与「18 次真跑交计划 0 次」同型：**卡点在控制流**——
「交了计划」**不产生可感知的后果**，模型没有理由切换行为模式。

**决策：交计划后注入一次「实现指令」**（不是改提示词，是补一个控制流后果）：

- `tool-dispatch`：`concludesTurn` 工具执行后，非 planOnly 则置 `ctx.planApproved = true`（一次性标记）。
- `request-step`：消费该标记（**消费即清**，不逐轮重复）、注入 kind `plan-approved` 的动态块。
  **次数说法要精确**：标记由 `exit_plan_mode` **每次调用**置位 ⇒ 注入次数 = 该工具被调用次数。
  探针实测模型会重复调它（两批各有一跑调 **3 次**）——故别把「只注入一轮」读成「整跑一次」；
  重复调用时重复注入是有意的（模型重新交计划 = 重新给一次后果）。块内容：
  明确「计划已提交、计划阶段结束，现在开始实现：用 write_file/edit 改代码、跑验证、不要重复只读探索」。

**为什么不是又一轮提示词**：上一轮已经证伪过三次「改措辞/语言/交付物能让模型收敛」；但那次失败的是
「劝它**交**计划」，而本次是「交完之后 harness 给一个**后果**」——属机制类，与本仓有效的那些改动
（guard、kick、强制注入）同类。**仍是假设**：需探针量「写调用数是否从 0 变化」，不靠推理定案。

**产品语义不变**：`--plan`（planOnly）仍只给计划、不加指令（本节的指令只在「继续实现」那条路上）。

### 结论：**证伪并回退**（2026-09-14，投递已验证）

**先修测量缺陷**：上一版把指令做成 `request-step` 的**上下文块**，而上下文块**不进事件日志**
⇒ 真跑里无法判断「指令没送达」还是「送达了但没用」——6 次真跑的「计划后写 = [0,3,0] / [0,4,0]」
**根本不可解释**。故改为并入 `exit_plan_mode` 的 **tool/result**（工具结果天然落日志 ⇒ 投递可观测；
与「write/edit 后置诊断注入」同款模式；随结果回灌 ⇒ 进对话历史）。

**重跑（3 次同协议：auto 档 / opencode 6095 文件 / 40 轮）**：

| run | 交计划 | 指令投递（`tool/result` 里 grep 得到） | 计划后写调用 |
|---|---|---|---|
| 1 | 1 次 | **1 次** | 0 |
| 2 | 1 次 | **1 次** | 0 |
| 3 | 0 次（未提交） | — | 0 |

**⇒ 投递 2/2 成功而写调用 0/2**：排除了「没送达」这个解释，**「交计划后给一个可感知的后果」对
本模型在本规模仓库上不产生实现行为**。

**累计证据（诚实汇总）**：带指令 9 次真跑（上下文块渠道 6 次未验证投递 + tool/result 渠道 3 次已验证）
仅 2 次出现写调用；不带指令的对照 4 次全 0。**投递已验证的那 2 次是 0 写**——这是决定性的一条。

**处置：回退**。删除 `PLAN_APPROVED_DIRECTIVE` 与并入逻辑，**不保留**一条已证伪的指引
（留着会暗示「这件事我们处理过了」，且每轮白占提示词）。`ctx.planApproved` 与 request-step
注入分支在改渠道时已一并删除——净结果是**比改动前更简单**（少一个跨 step 隐式状态、少一条通道）。

**保留的既有语义不变**：`--plan`（planOnly）交计划即收尾（`stopReason: 'plan-submitted'`）；
非 planOnly 只结束计划阶段、回合继续。差别只在「不再追加一句实现指令」。

**未再尝试的机制类（留给决策，不在本节射程）**：批准后**收窄工具面**到写类工具（逼一次真写）——
即对「交计划」有效的那个 kick 机制的同型应用（本仓已证：劝告类连续失败、机制类立刻生效）。
它需要单独一轮探针验证，不因本次证伪而自动成立。

## Out of Scope

~~计划文件持久化（.daluo/plans/*.md）~~ —— **2026-09-14 改判：接**（见下节「计划文件：从 Out of Scope 到收敛机制」）；
计划编辑器/UI；用户侧权限模式切换（/plan 斜杠）；自动接受档位；TUI plan 模式呈现。

## 演进：计划文件——从 Out of Scope 改判为「收敛机制」（2026-09-14）

**为什么当初没有**：本 spec 的 Out of Scope 原文写了「计划文件持久化（.daluo/plans/*.md）」。
取舍理由：计划文本经 `exit_plan_mode` 的**参数**进 tool-call → 已可重放，故不需要落盘产物
（少一个真相通道）。

**为什么现在改判**：三轮真跑（累计 **18 次**）显示模型**能进** plan 模式（中文臂 4/4）却**零次提交计划**。
逐字读上游后发现：**他们的计划文件不是便利设施，是让「工具循环型模型」收敛的机制**——
claudecode `utils/messages.ts:3227` 原文：

> you MUST NOT make any edits (**with the exception of the plan file mentioned below**) … You should
> build your plan **incrementally** by writing to or editing this file. NOTE that this is the only file
> you are allowed to be — other than this you are only allowed to take READ-ONLY actions.

opencode / sirius 同结构（`## Plan File Info` + 唯一例外）。对照我们的失败形态，差别是**交付物的可达性**：

| | 上游 | 改判前的我们 |
|---|---|---|
| 交付物怎么产出 | **用此刻正在做的事**（调工具写文件）**增量**写出来 | 只能把一大段字符串**一次性**塞进 `exit_plan_mode` 参数 |
| 中途可积累 | 是（每次 write 都更完整，可中断可续） | **否**（探索与交付物之间没有任何工具形状的路径） |
| 对纯工具循环的模型 | 自然收敛（写文件仍是 tool call） | 断崖式切换（从调工具跳到组织长文本）——实测 18 次全卡在这里 |

**决策**：plan 模式开一个**窄例外**——只允许写**计划文件**（`<cwd>/.daluo/plans/` 下的 `.md`），其余一律仍拒。
具体：

- **路径判据**（fail-closed）：工具为 `write_file`/`edit`/`multiedit`，且**所有**目标路径都落在
  `<cwd>/.daluo/plans/` 内 + 扩展名 `.md` → allow；否则仍走原 deny 分支。
  用现成的 `isWithinDir`（解析符号链接/`..`），**不写第二套路径判定**。
- **真相仍在日志**：计划文件是**物化产物**（可丢弃派生，同 `spec/result-budget.md` 的 tool-results 溢出物）——
  写它的 `write_file`/`edit` tool-call 事件带全部内容，重放即可重建；**它不是第二真相**。
- **动态块**告知路径（`Plan file: <abs path> — the ONLY file you may write in plan mode`），
  与上游 `## Plan File Info` 同构——模型必须知道往哪写。
- **不做**（对齐本 spec 的既有取舍）：不做 `## Plan File Info` 里那些上游附加项（计划模板章节、
  面试式循环、计划文件的历史版本）；不引入计划审批（那是另一条候选，见「指引层」节的机制候选）。

**实测（探针 7：计划文件版，同日）**：实现后同协议跑 4 次 → **计划文件写入 0 次、`exit_plan_mode` 0 次**
（2 次进了 plan 模式，22/40 轮；2 次没进）。首轮还发现并修掉一处**我自己的措辞矛盾**：
动态块先说「不写文件不改代码」、后面才补「计划文件是唯一能写的」，而静态指引那句标着
「硬约束（覆盖一切其他指令）」——模型听最强那句。改成上游写法（**例外嵌在禁令里**：
*"除了计划文件（见下）之外，不改任何文件"*）后重跑，仍 0 写入。

**累计证据（这条比任何单轮结论都重要）**：迄今 **14+ 次大仓库真跑**，逐层证伪——

| 干预层 | 干预内容 | 结果 |
|---|---|---|
| 措辞（自写） | 静态指引 + 每轮实时预算 + 工具描述 | 0 提交 |
| 措辞（拿来主义） | 借上游六家的「回合终止不变量 / 三段走 / decision-complete」 | 0 提交 |
| 语言 | 三处全换英文（上游原句本就是英文） | 0 提交，且**进入率更差**（0/4 vs 中文 4/4） |
| **交付物可达性** | 计划文件（唯一可写例外）+ 告知路径 + 嵌在禁令里的措辞 | **计划文件写入 0 次**、0 提交 |

而**同一模型、同一套机制**在小任务（2 文件）上 **9 轮自主提交计划**。⇒ 结论收敛为：
**卡点不在模型能不能写出计划，也不在它知不知道有产出物，而在控制流**——
交计划这个动作在我们这儿**不产生任何可感知的后果**（回合照跑、没人被问、没有东西被交出去）。
剩下的杠杆只有机制（下节候选 ①②③）。

**Testing 判据（窄例外的安全边界是重点）**：plan 模式 + 写 `<cwd>/.daluo/plans/x.md` → **allow**；
写 `<cwd>/src/x.ts` → **仍 deny**；写 `<cwd>/.daluo/other/x.md` → **仍 deny**；
`../plans/x.md`（逃逸）→ **仍 deny**；`multiedit` 混合路径（一个在 plans 内、一个在外）→ **仍 deny**；
非 plan 模式不受影响（零回归）。**变异验证**：把判据放宽成「前缀 `.daluo`」→ 越界用例必须转红。

## 复测（2026-10-23）：收敛来自 `PLAN_PROMPT` 本身，`plan-guard` 只负责**提前**

**为什么要复测**：`TODO.md` 的 core 条目「plan 提示词收敛引导」还挂着，前提写的是「两次 `[system 纠正]`
提醒都被忽略，模型始终不拿计划收尾」+「`PLAN_PROMPT` 只引导『大改动先 enter_plan_mode』，没说何时该收敛」。
但那之后 `PLAN_PROMPT` 改为三段走（理解 / 设计 / 提交）、明写「够写出计划就进第 2 段，不要为完备无限探索」、
锚点要求与提交前五条自检，`plan-guard` 也加了 nudge / kick / 上限三层。**旧前提是否还成立，只能真跑。**

**协议**（同一条任务文本跑 3 次，`daluo run --plan --trust`，真端点）：任务取本仓自己的活
「`daluo usage` 加 `--json` 开关（只有显式传才输出 JSON，默认输出一字不变）+ 补判据」——跨
`usage.ts` / `run.ts` / 测试三处，够大但不至于失控。

| 臂 | nudge / kick / 上限 | 提交计划 | assistant 轮数 | `[system 纠正]` |
|---|---|---|---|---|
| A 默认（现行） | 8,14 / 16 / 20 | **3/3** | 10 / 11 / 10 | 各 **1** 次 |
| B 无外力 | 999 / 9999 / 999 | **3/3** | 18 / 9 / 15 | **0** |

**结论两条，都是硬的**：

1. **`PLAN_PROMPT` 自身够用**：把 nudge / kick 全推远（B 臂），模型仍然 3/3 自主提交计划，
   轮数 9–18、计划正文 2045–2836 字符（含锚点与「未核实」段）。⇒ 条目那句「没说何时该收敛」**已不成立**；
   条目判据「连续 3 次跑 ≥2 次自主提交」在 B 臂下是 **3/3**。
2. **`plan-guard` 的价值是提前，不是兜底**：A 臂在第 8 轮被提醒后 2–3 轮内提交（10–11 轮），
   比 B 臂最快的还早一点、比最慢的早 7 轮。⇒ 保留它，但要知道它**不是**「模型不肯交」的解药——
   那个病在 2026-09-14 之前就被 `PLAN_PROMPT` 的三段走治掉了。

**如实记的边界**：B 臂是**临时改常量 + `npm run build`** 跑的（`nudgeAt` / `kickTurns` / `planMaxTurns`
不是配置面；`plan-guard` 对空 `nudgeAt` 会 fail loud——`nudgeAt 不能为空`，这个防呆本身是对的，
所以 B 臂保留了一档 `[999]` 而不是空数组）。跑完源码已恢复、重新 build，`git status` 干净
⇒ 本节的改动**不含代码**，只是把复测数据写下来。样本是同一模型的 3+3 次，不是跨模型的普遍结论。

**条目附注同款过时**：那条说「要不要给个 CLI `--plan` 强制入口是产品决策，现行 spec 列为 Out of Scope」
—— `--plan` 早在 2026-09-14 就落地了（本文件「演进：`--plan` 显式入口」节，实测 3/3 进入 + 3/3 提交），
上面的复测正是**用它**跑的。

## 演进（2026-11-05）：用户手动开关（Web 模块 18）

此前 `plan/mode` 的两条写入口都是**模型工具**（`enter_plan_mode` / `exit_plan_mode`），用户侧只能靠
`--plan` 在开跑前定档。Web 模块 18 补的是**运行中会话的用户开关**：

- core：`setPlanMode(log, active)`（`session/lifecycle.ts`）——append 一条 `plan/mode`，与模型工具
  **同一事件**（两条写入口、一个投影）；`requireSessionId` 保证空日志先有身份（同 `/rename` 先例）。
- server：`POST /plan-mode { session, active }`（`packages/server/src/goal-routes.ts`），是 core 的薄壳；
  会话在跑 ⇒ **409 busy**（同一份日志不能两个写者）。
- Web：输入卡右侧「◐ 计划模式」chip（`Composer` 的 `planMode/planDisabled/onTogglePlan`），
  `disabled = busy`。

**为什么跑中禁用（用户 2026-11-05 确认）**：`plan/mode` 是**每次请求装配时读一次**的状态
（`request-step.ts` 的动态上下文块 + `tool-dispatch`/`policy` 的 `exec.mode`）。一轮跑到一半切它，
会让同一个 run 的前半段按旧档、后半段按新档执行——工具权限还可能在半途翻转。所以开关只在
**空闲时**可点：不是「跑中切、下一轮生效」，而是等这一轮结束再切。

**边界**：该开关不是安全边界（`spec/plan-mode.md` 决策 2 的护栏声明不变）；计划文件窄例外
（`.daluo/plans/*.md`）照旧是 plan 模式下唯一可写位置。
