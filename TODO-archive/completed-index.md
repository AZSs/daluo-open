# 已完成（commit 索引）· 归档

> 2026-09-23 从 `TODO.md` 切出（逐字保留，未改写）。
> 这是**已完成项的总索引**（按主题分组，每条带 spec 名 + commit hash），用于「这事做过没有 / 在哪一笔」。
> 活跃待办见 `TODO.md`；同月逐笔的落地记录见 `TODO-archive/2026-09.md`。
>
> **2026-09-24 追加**：文件末的「**批条目落地索引**」（S 批 / P0 / G 族 / 自审追加）是**派生视图**，
> 由落片 skill 的 `scripts/refill-completed-index.mjs` 从 `TODO.md` 生成 —— 改 `TODO.md` 后重跑即可（幂等），
> 别手改那一节；它的边界（哪些区域不在射程）写在该节自己的引言里。

## 已完成（commit 索引）

### 工程基座
- [x] 工程基座（skeleton）— `spec/engineering-skeleton.md`，commit `4861d8a`
  - npm workspaces monorepo（packages/*）；@daluo/cordis + @daluo/cosmokit 改名 + 15 fork 文件 @ts-nocheck
  - 单一 tsconfig.base；husky pre-commit；.gitignore；wayfinder 地图归档 `79bf656`

### 事件契约（三原则① · 会话真相 = 事件日志）
- [x] SessionEvent 契约 v1 — `spec/session-event.md`，commit `fec42a6`（schema 18 用例）
- [x] fold 投影 v1 — `spec/fold.md`，commit `5f2641c`（8 用例，确定性纯函数 + fail loud + never 穷尽）
- [x] JSONL 存储层 v1 — `spec/jsonl-store.md`，commit `71fc5e0`（9 用例，版本头 + 事件本体行）
- [x] EventLog 拼接层 — `spec/event-log.md`，commit `d22af9a`（append→落盘→fold 闭环 + 等价测试）
  - H1 修复：孤儿 tool/result 前置拒收保等价恒成立

### 声明式编排（三原则③）
- [x] steps 调度器 v1 — `spec/scheduler.md`，commit `24fec1b`（19 用例）
  - outcome 驱动游标；循环=游标回归；grep 判据零业务分支关键词

### 决策点（三原则②）
- [x] 决策点可插拔 v1 — `spec/decision-points.md`，commit `2bee928`（8 用例）
  - cordis 原生 waterfall 事件 + Events augmentation；before/request + before/tool + on/error
- [x] **Guardian LLM 审查** — `agent/guardian.ts`（对齐 codex guardian）：高风险工具（edit/write/multiedit/bash）执行前只读 LLM 审查，三态 approve/deny/review + 断路器 fail-closed
  - 挂 tools/execute（async around，policy pre-execute 是同步短路无法 await）；CLI run/chat/tui applyGuardian 装配
- [x] **escalation 权限升级** — `agent/escalation.ts`（对齐 sirius）：ProfileEscalation（只能升不能降）+ escalate 工具（ask 审批）+ policy getProfile（可变 profile）
  - DALUO_PROFILE 低档起步（read-only/workspace），agent 需要更高权限时 escalate 工具请求升级；CLI chat/run/tui 接线
- [x] **重复工具调用提醒** — `spec/repeat-reminder.md`（对齐 dsh `dsh-repeat-tool-reminder`）：连续相同调用（同工具+规范化同参数）阈值 `[3,5,8]` 逐级提醒（gentle→detailed），advisory 不否决
  - RepeatCallTracker 纯逻辑（canonicalize 深层 key-sort + include/exclude 通配 + fail loud 校验）；tool-dispatch 观测 → request 下一轮注入 context 块

### LLM transport
- [x] LLM transport v1 — `spec/llm-transport.md`，commit `3f18d47`（11 用例 + smoke）
  - env 配置（zod）+ 非流式 chat.completions；真实冒烟通过（hub/v1 + deepseek-v4-flash）；reasoning 不进日志

### Agent 会话
- [x] **auto 档：进 plan 模式的确定性判据（缺省 auto）** — commit `a81d70c`；`spec/plan-mode.md` 演进节
  - **先纠正前提（六家实读）**：并不存在「大多数 agent 默认 auto」——claudecode/opencode/sirius 是「用户选模式 + 模型可调进入工具」、dsh 纯用户 `/plan`、**codex 明确禁止自动进入**（`turn_input.rs:61-65` *Automatic work may neither leave an existing Plan mode nor enter it*）；**只有 Tianshu 有 harness 自动判据且只是 advisory**（其注释明说*绝不直接改 plan mode*）
  - **为什么不照抄 advisory**：本仓实测劝导五次零效果、机制立刻生效 ⇒ daluo 的 auto **直接定档**（与 `--plan` 同一机制路径）
  - **判据**（`agent/auto-plan.ts`，循环开始前定）：改动意图（中英动词）+ 工作区非琐碎（文件数 ≥ **200**，有界扫描跳过 node_modules/.git/.daluo）；`DALUO_PLAN_MODE=off|auto|always`（缺省 auto，非法值 fail loud）；`--plan`（=always+只要计划）/`--no-plan`（=off）按次覆盖；**五入口同源接线**（run/tui/chat/mcp 经 `setupSession`、server 用选项）
  - **为什么必须循环前定**（实测，探针 11）：大仓库 + 改动型任务、无 `--plan`，两次真跑 24 轮/44 次调用、31 轮/61 次调用，**两次都从未发生任何改动**——「等首次写操作」的信号根本不会出现
  - **`planOnly` 细化 `concludesTurn`**：`--plan` → exit **结束整个 run**（reply=计划）；其他（含 auto）→ 只结束**计划阶段**、回合继续 ⇒ 对齐 claudecode「批准后 start coding」的形态（此前一律结束 run，等于把 auto 变成「只给计划不干活」）
  - **实测（探针 12，无任何 flag）**：进入 **2/2**、提交计划 **2/2**（此前靠自觉是抽奖）；**但提交后改动调用 = 0**（40 轮/73、77 次调用）
  - **自我更正（用户当场反驳「你现在不也是这个模型吗」——成立）**：首版写「**这个模型**在大仓库不出手改」是错的；同一模型在 ZCode 里整场都在改本仓（4000+ 文件）⇒ 能力不是问题，**有证据的表述只是「这几次 run 里它没动手」**，差异在 harness/提示词/任务形态
  - **严格核验（改按结构化字段判；首版测量宽松：把 `2>&1` 当写模式、把 grep 出的文件内容里的 `error` 当错误）**：4 次 run 写类工具 **0**、bash 真写模式 **0**（测度成立）；但**被拒 5/5/7/5 次**，其中 plan 模式两次有 **4 次 / 2 次是「plan 只读门拒掉只读 bash」**（`ls A; echo; ls B`、`find … | head` 这类复合/管道命令）
  - ⇒ **下一件该做的改成「修 plan 只读门」**（原记档的待办，且对 auto 档是直接削弱：auto 让改动型任务先进计划模式，而计划模式里 `ls; ls` 都被拒）：放宽到「按段判、每段 program 都安全」+ **把 cwd 逃逸门补回 plan 分支**（安全前置）
  - 测试 +10（auto-plan 9：判据四种组合/中英动词/有界扫描/env fail loud + 既有用例按 `planOnly` 语义更新 2 处）
  - **闸必红过（含退出码，全 1）**：①`shouldAutoPlan` 恒 false → 2 例红；②**忽略 `planOnly`（一律收尾）→ 「交计划后继续」用例红**；③`planOnly` 恒真 → 同一断言红；④env 解析不 fail loud → 该用例红 ⑤新增策展导出 → api-surface 快照门红（208 导出）→ 更新后绿
  - **顺带修闸抖动**：`chat.test.ts` 的中断用例（`vi.waitFor` 默认 1s 在负载下不够，本会话第 4 次负载抖动、单跑 3/3 绿）→ 放宽到 10s
  - `npm run check` 全绿：**1610 passed / 7 skipped**

- [x] **`--plan` 显式入口 + 必查清单（A/B 后如实记档）** — commit `7582844`；`spec/plan-mode.md` 演进节
  - **`--plan`（这轮最实的一件）**：`RunInput.startInPlanMode` + CLI `daluo run --plan`——把「进计划模式」从**模型的自觉**变成**用户的显式选择**（自主进入率实测是抽奖：3/3、1/3、4/4、1/3；**上游六家也都是用户显式切换**：claudecode shift+tab、opencode/codex `/plan`）。入口在 run 启动时 append `plan/mode{active:true}`（**进日志**，跨轮/重放一致；不是进程内开关）⇒ policy 只读护栏、plan-guard 计数、kick、`concludesTurn` 全照常生效
    - **实测（探针 9，任务文本完全不提「计划」）**：进入 **3/3**、提交 **3/3**、GT 文件命中 **4/5、3/5、3/5（均值 3.33）**；对照靠自觉进入的 kick 臂（均值 1.67）。**归因诚实标注**：两臂 prompt 措辞不同，召回差异不能单独归因于 `--plan`
  - **必查清单（A/B 后**不声称**改进）**：kick 说明 + 静态指引加「每步带 `路径:行号` 锚点 / 核不到写『未核实』+ 原因 / 提交前五条自检」→ 同 `--plan` 配置对照 3 次：**锚点 0/0/3 → 5/10/7、带「未核实」段 0/3 → 3/3**（形态**明确改善**），但 **GT 召回 3.33 → 2.33、幻造 0/0/1 → 0/1/2**（**未改善**，差异在 n=3 噪声内）。**保留**（形态改善对消费者有用），**不记为提召回方案**
  - 测试 +8（`start-in-plan.test.ts` 3 / `entry-wiring.test.ts` +2 / 清单断言 2 + 既有 1 按新 tier 更新）
  - **闸必红过（含退出码，全 1）**：①runner 不 append plan/mode → 2 例红；②CLI 不传 `startInPlanMode` → CLI 门红；③kick 说明去掉清单 → 断言红
  - `npm run check` 全绿：**1597 passed / 7 skipped**
- [x] **确定性 kick：收走探索工具一轮 → 首次拿到计划（3/3）** — commit `b605fd3`；`spec/plan-mode.md` 演进节
  - **判断依据（我先前的选择）**：五次「喊话」全无效 + 计划文件也无效 ⇒ 模型永远在 tool_calls 循环里、assistant 文本 0 段 ⇒ 唯一没试过的杠杆是**改变可选动作集**（不是再说一遍）
  - **纠正一条不能引的先例（实读）**：Tianshu 的 `abortCause:'no-tool'` 指「连续**没有工具输出**」（其注释：工具权限/定义与任务不匹配）——**与我们的形态相反**；其 `shouldKick`（`dissipative-kick.ts:52`）自带注释承认判据数学不可达、901 帧**发火率 0.0%**（死代码）。故本机制**不记为对齐上游**，是本仓自己的**确定性分层**
  - **形态**：plan 轮数达 `kickAt`（缺省 16，介于提醒 [8,14] 与止损 20 之间）→ **下一个 request 的工具面收窄到只剩 `concludesTurn` 工具**（`exit_plan_mode`）+ 注入说明；**只 kick 一轮**（消费即清），仍受 20 轮止损兜底
  - **实测（探针 8）**：**3/3 全部提交计划**（各 1 次 `exit_plan_mode`，18–19 轮收尾）；对照此前 **18 次真跑 0 提交**。三次最后一次工具都是 `exit_plan_mode` ⇒ `concludesTurn` 生效（当场收尾、reply = 计划全文、`plan-submitted`）
  - **规划质量首次可评**（对照真实 commit 的 5 个改动文件）：要素（改/文件/步/验证/风险）**3/3 全中**；文件命中 2/5、0/5、3/5；**run3 人工抽验 5 处自称「已核实的现状」逐条属实**（含选对真实 commit 加测试的文件 `test/tool/registry.test.ts` 与 flag 惯用法）⇒ **方向与关键落点对、引用不造假；召回不全**
  - 测试 +5（kick 档 2：置位+说明只一次 / 未到不置；E2E 1：kick 轮工具面只剩 exit_plan_mode + 收尾为文本计划；另 2 为既有用例按新 tier 更新）
  - **闸必红过（含退出码）**：①不置 `planKick` → 2 例红，退出码 1；②request-step 不收窄工具面 → E2E 红（tools 里仍有 read_file），退出码 1
  - `npm run check` 全绿：**1594 passed / 7 skipped**

- [x] **`concludesTurn` 接线：交计划即收尾（第四轮，机制层）** — commit `e5c8365`；`spec/tool-registry.md` 演进节 + `spec/plan-mode.md` 决策 3 改判
  - **动机（实测）**：`exit_plan_mode` 原设计只 append 事件 + 返回 tool_result，**回合照跑** ⇒ 「交计划」在协议上没有任何后果。**上游六家没有一家是「翻个状态继续跑」**：claudecode `ExitPlanMode.checkPermissions → behavior:'ask'`（阻塞问用户）、opencode `plan_exit → question.ask`、sirius/dsh `onApprove`/`userQuestions.ask`、codex 输出 `<proposed_plan>` 后**回合结束**（`turn.rs:2084`）——本仓原 spec 决策 3 写「不做审批」时漏掉了「至少要结束回合」这一半
  - **改判**：`Tool.concludesTurn?: true`（新契约字段，原 spec 把它列为「不定义」）——调用它即结束本回合；`exit_plan_mode` 声明它；dispatch 批内命中 → 执行落盘照常但出口走 `end` + 置 `ctx.turnConclusion`；runner 取**该工具产出**作 `reply`（实测模型全程零文本，不能只靠 assistant 文本）+ `stopReason: 'plan-submitted'`（映射表单一处，用 `names.ts` 常量）
  - **首版漏了一处，真跑里露出来**：notice 链没带结论分支 → 计划提交成功却打「完成未被确认」。已修（成功收尾不追加异常文案）；**并把对应用例改成可证伪**——首版那条断言在 mock 场景里恒真（无非只读调用 ⇒ `incompleteStop` 本就不触发，属「空集上的真命题」），改成先调非只读 stub 再交计划
  - **真跑验收（小任务，带明确指令）**：`exit_plan_mode` 调用 1 次 → **run 当场收尾**（4 轮、无第 5 轮请求）、`plan/mode [false]`、assistant 文本 **0 段**，**reply = 计划全文**（`## 目标 / ## 现状 / ## 验证步骤 / ## 风险`），stderr 无「完成未被确认」
  - **同批发现（重要，另记）**：大仓库上**即便明确要求**「必须调用 exit_plan_mode 提交计划，这是唯一交付方式」，模型**仍然不交**（40 轮撞预算；期间还发生多次 compaction）⇒ 「不交计划」不是指令不清的问题，机制层能保证「交了就有后果」，但**不能让它去交**
  - 测试 +4（契约 1：exit 声明 concludesTurn / enter 与 read_file 不声明；E2E 2：交计划即收尾 + 对照不含该工具的批次照常回 request；另 1 为 plan-guard 对照用例按新语义更新）
  - **闸必红过（含退出码，全 1）**：①`exit_plan_mode` 不声明 → 契约例 + E2E 红；②dispatch 不检查 `concludesTurn` → E2E 红；③去掉 notice 的结论分支 → E2E 红（首版此例恒真、变异不变红，已改成可证伪）
  - `npm run check` 全绿：**1589 passed / 7 skipped**

- [x] **plan 收敛：三轮干预（措辞/语言/交付物）全部证伪 + 计划文件机制落地** — commit `d76b346`；`spec/plan-mode.md` 演进节
  - **第三轮：计划文件（交付物可达性）**——按用户直觉「上游的计划文件是可写的吧」实读证实并改判：上游的 plan file 不是便利设施，而是**收敛机制**（模型用此刻正在做的「调工具」**增量**写出交付物；原文 claudecode `messages.ts:3227`：*with the exception of the plan file* / *build your plan incrementally by writing to or editing this file*）。我们原先 plan 模式**禁止一切写** ⇒ 计划只能一次性塞进 `exit_plan_mode` 参数，**探索与交付物之间没有工具形状的路径**
  - **落地**：plan 模式开**窄例外**——只允许写 `<cwd>/.daluo/plans/*.md`（`write_file`/`edit`/`multiedit` **全路径**判据 + 复用 `isWithinDir` 解析 `..`/符号链接，fail-closed）；动态块告知路径（同上游 `## Plan File Info` 结构）；计划文件是**物化派生**（写它的 tool-call 事件带内容，重放可重建，非第二真相）
  - **我的措辞 bug（记档）**：首版把例外写在「不写文件」之后，而静态指引标着「硬约束（覆盖一切其他指令）」⇒ 模型听最强那句。改成上游写法（**例外嵌在禁令里**）后重跑
  - **实测（探针 7）**：4 次 → **计划文件写入 0 次、`exit_plan_mode` 0 次**（2 次进了 plan）⇒ **该假设也证伪**
  - **累计（14+ 次大仓库真跑，逐层证伪）**：措辞（自写）0 提交 → 措辞（拿来主义）0 提交 → 语言（英文）0 提交且进入率更差 → 交付物（计划文件）0 写入 0 提交；而**小任务 9 轮就自主提交**。⇒ **卡点在控制流**（交计划不产生可感知后果），不在措辞/语言/产出物
  - 测试 +6（安全边界 5：plans 内放行 / src 拒 / `.daluo/other` 拒 / `../plans` 逃逸拒 / multiedit 混合路径拒 + 动态块给路径 1）
  - **闸必红过（含退出码）**：①判据放宽成「含 `.daluo` 或 `.md`」→ 越界 2 例红，退出码 1；②**去掉例外** → 放行例红，退出码 1
  - `npm run check` 全绿：**1586 passed / 7 skipped** — commit `34cbba8`；`spec/plan-mode.md` 演进节「指引层」
  - **做了什么**：按「闸只能兜底，指引要让模型不需要被止损」的思路补三处——静态 `PLAN_PROMPT`（计划要素 + 收敛纪律 + 「超限拿不到计划」）、**动态块带每轮可见的实时预算**（`已探索 N 轮（上限 M）`，轮数复用 `planTurnsSinceEnter` 单一来源）、`exit_plan_mode` 的 plan 参数要素清单。测试 +3（三处各一，含「请求体里真带预算」的行为断言）
  - **实测（探针 4）**：opencode 6095 文件同协议**并行跑 3 次** → **3/3 仍是 plan 轮 20、提醒 2 条、`exit_plan_mode` 调用 0**（全部到上限被停、无计划）；**小任务对照**（2 文件合成项目 + 同一套指引）→ **9 轮自主提交计划**（`plan/mode [true,false]`，含现状/文件/步骤）
  - **诊断（比结论更重要）**：**规模相关，不是措辞问题**。同一指引下小任务自然收敛；大仓库那 3 次 **assistant 文本 0 段**——纯 tool_calls 循环，从不产出文本 ⇒ 所有「想清楚就提交」式劝导都撞在同一堵墙上：**它没有停下来想的那个回合**
  - 三份大仓库 trace + 一份小任务 trace 入库（`.scratch/plan-probe-traces/`，已核验不含凭证值）
  - **第二轮（提示词拿来主义，六家逐字实读后改写）**：按「他们迭代久、想得更细」逐字读六家 plan 提示词并改写——借到三样我们原先没有的：**回合终止不变量**（claudecode `messages.ts:3227` / opencode `plan-mode.txt`：*your turn should only end with either asking the user or calling ExitPlanMode — do not stop unless for these 2 reasons*）、**三段走 + decision-complete**（codex `templates/plan.md`）、只读硬约束措辞（opencode `plan.txt`）。改写而非照抄：我们**没有计划文件**（Out of Scope），故计划写在 `exit_plan_mode` 参数里；每句出处写进 `PLAN_PROMPT` 注释（红线：不伪造血统）
  - **第二轮实测（探针 5）**：同协议并行 3 次 → `exit_plan_mode` **0/3**（1 次进了 plan、21 轮未提交；2 次**连进都没进**、40 轮撞预算），assistant 文本仍 **0 段**
  - **根因（研究给出的、比结论更值钱）**：六家的「交计划」**都不是翻布尔值**——claudecode `ExitPlanMode.checkPermissions → behavior:'ask'`（阻塞问用户）、opencode `plan_exit → question.ask`、sirius/dsh `onApprove`/`userQuestions.ask`、codex 输出 `<proposed_plan>` 后**回合结束** + TUI 确认、Tianshu `plan action=submit` 审批卡。即**exit = 把控制权交回用户/结束回合**；我们的 `exit_plan_mode` 只 append `plan/mode{active:false}` 并把计划当 tool result 返回，**回合照跑、没人被问**（决策 3 当初有意不做审批）⇒ 那句「回合只能以这两种方式结束」在我们这儿是**空指**
  - **待决策（机制层，spec 已给出六家对照表 + 三候选）**：①`exit_plan_mode` 后**结束回合**（run 以计划为产出收尾，`stopReason: 'plan-submitted'`）——**无交互通道也成立**，是最小忠实对齐 ②有 `askUser` 通道时**阻塞问「按这个计划执行吗」**（对齐六家）③对齐 Tianshu 的机制兜底（无工具轮 / kick 阈值 0.2/0.3 / convergence maxTurns 30/50）
  - **未实现、待决策（原三候选）**：①**强制文本轮 kick**（阈值轮不带工具，逼产出文本/计划；参照 Tianshu 的 kick 缓一轮；代价：本仓把 `concludesTurn` 列为不定义，需改 spec + 处理与完成契约的交互）②**产品侧 `--plan`**（显式进入 + 由 harness 发起一次无工具总结请求产出计划；顺带解决进入率——探针 2 曾 30 轮没自主进入）③降 `planMaxTurns`（只更早止损，不解决产出，单独做无意义）
  - 闸必红过：三处任一去掉 → 对应用例红（新增用例先红过才实现）
  - `npm run check` 全绿：**1581 passed / 7 skipped**
  - **第三轮：语言 A/B（假设「英文更遵守指令」——被证伪）**：plan 相关三处（静态指引/每轮动态块/工具描述）全换英文（**上游原句本就是英文**，等于少一层转述），同协议**同条件同时段**各跑 4 次 → **英文 0/4 进 plan 模式**（全 40 轮撞预算）；**中文 4/4 进**（第 1/1/1/3 轮），两臂 `exit_plan_mode` 均 0/4 ⇒ **对 deepseek-v4-flash 中文不劣且进入率更好，不换英文**。次要发现：中文臂进入率历史波动大（3/3 → 1/3 → 4/4），受时段/环境影响，语言非主因
  - **唯一稳定事实：累计 18 次真跑，`exit_plan_mode` 提交 0 次**——瓶颈在机制（exit 缺控制权交回语义），不在语言、不在措辞
  - trace 瘦身：`.scratch/plan-probe-traces/` 只留 **4 份代表性样本**（`run1-no-plan-guard` 事故原始 / `run-zh-1` 中文臂 / `run-en-1` 英文臂 / `run-small-converged` 小任务收敛），1.0MB；判据数字在 spec + 重跑命令（同协议 `DALUO_SESSION_MAX_TURNS=40` + `git archive ed6dc879be^`），其余按需重跑——不留 4.5MB 原始日志在仓里；均核验不含凭证值

- [x] **plan 只读门改判：命令字符串白名单 → OS 只读档（选项 D，2026-09-14）** — commit `4fc504d`；`spec/sandbox.md` 只读档节 + `spec/plan-mode.md` 判据改判节
  - **动机（先说清原判错在哪）**：plan 模式此前把「不许写」实现成**命令字符串判定**（只读程序白名单 + 保守分词）——`tokenizeCommand` 遇 `;`/`|`/`&&` 即取不到 program → ask → 无交互通道 → deny。九跑真实 trace 量到：plan 活跃期 47 条 bash 里 **34 条被自己的门拒**（绝大多数是纯读，形状 `cd <abs> && grep -rn …`）。而六家实读（`spec/compat-guards.md` §5）**没有一家用命令级只读白名单**
  - **改判**：把「plan 期间不许写」交给**我们自己的 OS 沙箱**（`agent/tools/sandbox.ts`）——新增**只读档**：seatbelt `(deny file-write*)`、bwrap workspace 用 `--ro-bind`。判据四步（顺序即优先级）：① 禁命令兜底 ② **逃逸门接回 plan 分支**（此前 plan 分支**绕过** `bash-escape`，是隐藏洞）③ 有后端则**放行任意命令**（写由 OS 拒）④ 无后端（win32）回退严格白名单（记档缺口）
  - **两条只有真跑才暴露的洞（都已修 + 钉测）**：① **只读保证曾挂在 `enableBashSandbox` 开关上**——该开关缺省关（实测只有 `cli-shared.ts:58`/`server.ts:169` 显式开），复用 `bashInput` 会「放行任意命令却不带沙箱」⇒ plan 分支改**强制注入**，与开关解耦；② 真跑里 policy 拒绝如期归零，但 `git log`/`git status` 整条以 `/bin/bash: /dev/null: Operation not permitted` 失败——裸 `deny file-write*` 把 git 写 `/dev/null` 也拒了，**等于把策略层误伤换成 OS 层误伤** ⇒ 加**精确字符设备写豁免**（`/dev/null`、`/dev/stdout`、`/dev/stderr`、`/dev/tty`，四条全在 `/dev`、不含任何可写目录），实测 `git status`/`git log | head` 恢复 rc=0 而 workspace 写仍被拒
  - **确定性重放（比随机 LLM 更能证明「门变了」）**：9 跑 trace 的 plan 内 47 条命令按**原 cwd** 过新判据 → **界内 46 条：拒 34 → 0**；1 条真逃逸（`cd ..` 出界）仍被拒
  - **真跑验收 ×2（auto 档，opencode 6095 文件，`git archive ed6dc879be^`，`DALUO_SESSION_MAX_TURNS=40`，无 flag）**：Run 1 进 plan → 交计划 → 继续实现 → 40 轮预算优雅停。**Run 2（工作区建 `.git`，让 git 读命令真跑）**：进 plan、**提交计划 6375 字**、plan 活跃 17 轮里 **17 条 bash 全部成功**、**策略拒绝 0**、**OS `Operation not permitted` 0**、**plan 阶段写工具调用 0**（全 run 也 0）
  - 测试 +7（sandbox 只读档 4：seatbelt 断言「**所有** `allow file-write*` 只许指向 `/dev/*`」/ bwrap `--ro-bind` / 真跑三断言 / **真跑 git 只读命令可用**；plan policy 5：真实误伤形状放行 + `readOnly` 标记 / 多段纯读放行 / **漏开开关仍只读** / 逃逸仍拒 / 禁命令仍拒 / 无后端回退）
  - **闸必红过（含退出码，全 1）**：① 去掉 `readOnly` 注入 → 2 例红；② 回退旧白名单（撤销改判）→ 3 例红（**真实 trace 形状在 `kind` 上红**）；③ 逃逸门失效 → 1 例红；④ 去掉字符设备豁免 → 2 例红（含真跑集成）
  - trace 入库：`.scratch/plan-probe-traces/run-readonly-plan-submitted.jsonl`（已核验：密钥/端点值命中 0；公开模型名不计）
  - `npm run check` 全绿：**1621 passed / 7 skipped**

- [x] **溢出压缩熔断改优雅停（阈值 2 → 3）** — commit `f9c224e`；`spec/compaction.md` 演进节 + `spec/scheduler.md`
  - **改判理由：判据失效，不是「撞到现场」**。原实现「经 N 次压缩仍超限 → throw」，注释理由是*end 会让 run 无回复静默成功，CLI 拿不到真相*——而这正是本仓后来自己补上的那套机制（优雅停 + `stopReason` + 说明写进返回文本，budget/denial/repeat/plan 四闸同款）所覆盖的。故把**唯一一条会抛异常让 run 崩**的收尾路径收敛成与其余四闸一致的形态
  - **阈值 2 → 3**（三家逐行核过）：claudecode `MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3`（`src/services/compact/autoCompact.ts:70`；到顶 `return { wasCompacted: false }` **不再重试但会话继续**，注释带真实数据：否则每轮拿注定失败的压缩砸 API）/ sirius `MAX_COMPACTION_FAILURES = 3`（`packages/sirius/src/session/compaction-breaker.ts:15`）/ codex 报错后发 turn error 事件再 `return Ok(None)` 优雅结束（`codex-rs/core/src/session/turn.rs:534-544`）。顺带兑现代码里早先记下的边界：阈值 3 时 keep 窗口 8 → 4 → 2，`minKeepMessages=2` 才可达
  - 落地：`ctx.compactionStop` + `{next:'end', reason:'compaction-failed'}` → runner 置 `stopReason: 'compaction-failed'` + `describeCompactionStop` 写进返回文本；**未熔断路径逐字节不变**
  - 测试：+2（单测：熔断 → end + ctx / 默认阈值 = 3）、改 1（E2E 恒溢出：`rejects.toThrow` → 断言 `stopReason` + 返回文本含原因 + fetch 4 次）
  - **闸必红过（含退出码，全 1）**：① 熔断退回 throw → 3 例红；② 默认阈值退回 2 → 2 例红；③ runner 不读 `compactionStop` → 1 例红
  - **一次自纠（记档）**：首轮「闸必红过」我跑的是 `npx vitest run $F`（`F` 装了**两个**路径）——zsh **不做未加引号变量的分词**，vitest 把它当成**一个** filter ⇒ 「No test files found」也退 1。**那不是变红，是空断言**（与「断言先取源」同类失守），已改为显式列路径重测

- [x] **既有 bug：seatbelt 规则顺序写反 → macOS 上 `/Users` 下的工作区 bash 写全被拒** — commit `59f6236`；`spec/sandbox.md` 演进节
  - **怎么发现**：项 3 探针里模型在**非 plan 阶段**探测写权限（`touch .daluo-probe-write` / `mkdir /tmp/daluo-tmp`）却拿到 `Operation not permitted`——非 plan 走的是**可写档**，本不该拒
  - **根因（矩阵实测）**：可写档把 `allow subpath <workspace>` 放在 `deny subpath /Users` **之前**。SBPL 里**两条带过滤的规则命中同一目标时后在者胜** ⇒ deny /Users 覆盖掉了 workspace 的允许。工作区在 `/Users/...` 下（≈所有真实仓库）⇒ **bash 的任何写都失败**（touch/mkdir/构建产物/`git commit`），而 `write_file`/`edit` 不经沙箱故照常——症状极隐蔽：**改得动文件、却跑不动命令**
  - **六例矩阵把语义钉清（spec 有表）**：带过滤规则之间「后写覆盖」（P1 旧形态 DENY vs P2 ALLOW）；**不带过滤的 `(deny file-write*)` 表现为 default，任何显式（带过滤的）allow 都能覆盖它、与位置无关**（P3/P4/P5 均 ALLOW）⇒ 顺带证明**只读档的 `/dev/null` 豁免写在裸 deny 之前本来就是对的**，勿「顺手」重排
  - **为什么一直没抓到**：①单测把**错的顺序当成要求**钉住了（`sandbox.test.ts` 原文「allow 子路径必须在 deny /Users 之前」）；而 spec 的示例块里顺序其实**是对的**（deny 在前、allow 末条）——**注解与示例自相矛盾，实现跟错了那句注解**；②唯一的 seatbelt 写集成测试用 `workspace=/tmp`（不在任何 deny 前缀下），顺序怎么写都通过
  - **修正**：可写档改为 `allow default` → deny（/Users、/etc、/System、/var）→ **末条 allow workspace** → deny network。测试两处同步：单测改钉**正确**顺序（并注明旧锚点是错的）；新增**真跑回归**（工作区建在 `$HOME` 内：区内写必须成功 + 同前缀的区外写仍被拒）——**这条才抓得住本 bug**
  - **enforcement 未变**（仍 `partial`）：修的是**功能错误**（该放行的没放行），不是放松安全边界；区外写逐条断言仍被拒
  - **闸必红过（退出码 1）**：顺序退回「allow 前置」→ 单测 + 真跑回归共 **2 例红**（`expected 28 to be greater than 78`；`expected 1 to be +0`）

- [x] **项 3 收口：实现指令从「上下文块」挪进 tool/result（可观测）+ 重跑探针** — commit `<H6>`；`spec/plan-mode.md` 第二次改判节
  - **为什么必须改机制**：上一版把指令做成 `request-step` 的**上下文块**，而上下文块**不进事件日志** ⇒ 真跑里无法判断「指令没送达」还是「送达了但没用」——6 次真跑的「计划后写 = [0,3,0]/[0,4,0]」**根本不可解释**（1/3 算不算有效都说不清）。**这是测量缺陷，不是结论**
  - **改法**：并入 `exit_plan_mode` 的 **tool/result**（append 前拼 `PLAN_APPROVED_DIRECTIVE`）——① 工具结果天然落日志 ⇒ 投递可观测 ② 与「write/edit 后置诊断注入」同款模式（本仓已有先例）③ 随结果回灌 ⇒ 进对话历史、不再一轮性
  - **顺带简化**：删掉 `ctx.planApproved` 与 `request-step` 注入分支（少一个跨 step 隐式状态、少一条通道）
  - **顺带查到一处漏改（记档）**：被删的那段文案里 `edit` 还是字面量——上一轮「统一歧义名」时我的 replace 锚点是 codemod **之前**的文本，no-op 且没断言 ⇒ 漏了。闸管不住（歧义名），属已知边界内的实例
  - **探针（3 次同协议）= 结论**：run1 交计划 1 次 / **投递 1 次** / 写 0；run2 交计划 1 次 / **投递 1 次** / 写 0；run3 未提交计划。⇒ **投递 2/2 成功而写 0/2**，排除「没送达」这个解释
  - **累计证据**：带指令 9 次真跑（6 次投递未验证 + 3 次已验证）仅 2 次出现写；不带指令对照 4 次全 0。**投递已验证的 2 次是 0 写**——决定性
  - **处置：回退**（删 `PLAN_APPROVED_DIRECTIVE` 与并入逻辑，测试三例同删）。不保留已证伪的指引——留着会暗示「这件事处理过了」，且每轮白占提示词。**净结果比改动前更简单**（改渠道时已删 `ctx.planApproved` 与 request-step 分支）
  - **保留语义不变**：`--plan` 交计划即收尾；非 planOnly 只结束计划阶段、回合继续；差别只是不再追加一句指令
  - **未再尝试的机制类（留给决策）**：批准后**收窄工具面**到写类工具（逼一次真写）——即对「交计划」有效的 kick 机制的同型应用；需单独一轮探针，不因本次证伪而自动成立
  - **闸必红过（含退出码，全 1）**（回退前对并入逻辑做的）：① 不并入指令 → 1 例红；② 无视 planOnly → 1 例红；③ **替换**而非并入（丢计划正文）→ 1 例红
  - `npm run check` 全绿：**1631 passed / 7 skipped**（回退后回到基线计数）

- [x] **工具名不许硬编码（全仓单一来源 + 结构门）** — commit `2a6aa19`；`spec/tool-registry.md` 演进节
  - **起因**：我上一轮加的「计划已提交 → 实现指令」文案里硬编码了 `write_file`/`edit`/`verify_work`，用户裁定「不允许硬编码」
  - **全仓实况**：**97 处**（12 处「按名比较」逻辑 + 85 处字符串文案）。最危险的是 `guardian.ts` 的 `toolName === 'edit' || ...`——工具改名后**静默失效**（高风险工具不再被审查）
  - **修法**：codemod 把**无歧义**工具名的字面量换成常量（29 文件 / ~130 处，含错误文案前缀、工具描述、面向模型的指引），歧义名（`bash`/`edit`/`grep`/`glob`/`lsp`）在散文里的引用手工统一；**注释不在射程**（无法用常量，它们是文档）
  - **结构门**（`test/agent/tools/tool-names.test.ts`）：①「工具名位置」任何工具名不得字面量（`toolName ===`/`available(`/`tools.get(`/`.name ===`）②无歧义工具名不得作字符串字面量（跳过 import/export 与注释）。**判据②只覆盖无歧义子集的原因**：`bash`=shell 路径/TaskKind、`edit`=fileAccess op/team action、`grep`/`glob`=命令行与 rg flag、`goal`/`subagent`/`workflow`/`skill`=capability 值/事件前缀、`lsp`=协议名——字面量闸对这些必然误报，记档为已知边界
  - **同闸加渲染断言**：渲染后的 prompt 不得残留 `${...}`——守住「漏了插值 → 模型看到字面 `${BASH}`」这个 codemod 典型翻车点
  - **闸必红过（含退出码，全 1）**：① `guardian.ts` 重引入 `toolName === 'edit'` → 结构门红（`[位置] edit`）；② 一处插值写回单引号 → 渲染断言红（`渲染后残留插值：${BASH}`）
  - **闸自身三个 bug（记档：闸写错=静默放过）**：①未跳注释（本仓注释大量用反引号 `` `enter_plan_mode` ``）→ 误报 113 处；②未处理**正则字面量**（`const DYNAMIC = /[$`]/` 里的反引号）→ 状态污染；③判据①拿「字面量内容」匹配位置模式 → 永远匹配不上（该判据等于不存在）。三处都靠「先让闸打印违规清单再人工核对」发现
  - **codemod 自身翻车一次（记档）**：import 插入把多行 import 从中间劈开（`request-step.ts`/`team/tools.ts` 语法错）——tsc 立刻抓到，已归位
  - **改完复查（比跑测试更强的检查）**：写了「求值后字面量逐字比对」脚本（把改前/改后的字符串字面量内容取出、已知常量插值还原成值，再按多重集比）→ **29 文件中 25 个逐字一致**；4 个差异全部可解释
  - **查出唯一一处我引入的实质文案变化（已记档、保留）**：三处面向模型的文案 `read/grep/glob/lsp` → `read_file/grep/glob/lsp`（`request-step.ts:204` / `plan.ts:14` / `system-prompt.ts:92`）。原因是我把 `read` 当 `READ_FILE` 的引用替换了——列表里其它项都是真工具名而 `read` 不是，改后更准确
  - **补判据③（未求值插值）**：单/双引号字符串里残留 `${大写常量}` = 插值没生效（模型会看到字面 `${BASH}`，codemod 最危险的静默翻车）。**边界**：扫描器不建模模板串里的 `${}` 嵌套，故收窄到大写常量名（正常嵌套用 `${s}`/`${c}` 小写变量，不误报）
  - **闸自身第 4 个 bug（记档）**：判据③ 首版按**行**记引号类型——一行多个字面量时闭合即清成 `undefined`，判据永不命中（= 该判据不存在）。靠「注入违规样本看它是否真变红」发现（与判据① 的 bug 同型，这是第二次）
  - `npm run check` 全绿：**1631 passed / 7 skipped**
- [x] **复查发现：沙箱 profile 注入（workspace 路径未转义）+ 4 处自纠** — commit `6db43b1`；`spec/sandbox.md` 演进节
  - **漏洞（既有，在被本轮改动的函数里）**：`buildSandboxProfile` 把 `workspace` 直接插值进 SBPL 字符串。路径带 `"))` + 换行 + 完整规则即可注入——**实测**：生成的 profile 被 sandbox-exec 正常接受（exit 0）且注入的 allow 真生效（`touch canary.txt` 成功），可推翻写黑名单（如注入 `(allow file-write* (subpath "/etc"))`）
  - **修法**：`assertSafeWorkspace` fail loud（含 `"` / `\` / 控制字符即 throw）+ **fail closed 已验证**（bashTool 报错且命令不执行，不是回落裸跑）；正常路径（空格/中文/点）不误伤。仅 seatbelt 可写档受影响（只读档无 workspace 规则、bwrap 走 argv 天然免疫）
  - **闸必红过（退出码 1）**：去掉 `assertSafeWorkspace` → 2 例红，其中 fail-closed 那条红在 `expected 'success' to be 'error'`（= 确认无校验时命令真跑了）
  - **另 4 处自纠（都是本轮我留下的）**：①单测**标题**仍写「allow workspace 写前置」——测试名在断言一个错事实（那正是 bug 的成因），已改；②spec 示例块把 `(deny network*)` 放第二、实现放末条 → 对齐实现；③「只注入一轮」措辞不精确——标记由 `exit_plan_mode` **每次调用**置位，探针实测模型会重复调（某跑 3 次），已限定作用域；④**覆盖盲点**：所有「写成功」用例都用 `workspace=/tmp`（不在任何 deny 前缀下）——这正是顺序 bug 藏身处，已补 profile 级 + **工具级**（`$HOME` 下）两条
  - **又一次空断言自纠（记档）**：我加的 fail-closed 用例首版**载荷括号不配对** → profile 语法错 → sandbox-exec 起不来 → 命令「没跑」，于是该用例在去掉校验的变异下**照样绿**。是变异测试抓出来的；改成配对载荷 + **阳性对照**后才真正有牙齿（变异红在行为断言上）
  - `npm run check` 全绿：**1629 passed / 7 skipped**

- [x] **交计划 → 实现指令（`planApproved` 一次性注入）** — commit `a0af682`；`spec/plan-mode.md` 演进节
  - **缺口（真跑量到）**：非 planOnly 的「交计划后回合继续」**机制上成立、效果上不发生**——auto 档真跑里交计划后又跑 **23 轮 / 41 次调用**（26 bash + 15 read_file）、**写调用 0 次**，它继续只读探索、从不落笔
  - **决策**：`tool-dispatch` 在 `concludesTurn` 工具执行后（非 planOnly）置 `ctx.planApproved`；`request-step` **消费即清**、注入一轮 kind `plan-approved` 的实现指令（用 write_file/edit 改码 + 跑验证 + 别重复只读探索）。**产品语义不变**：`--plan`（planOnly）仍只给计划、不注入
  - **为什么不是又一轮提示词**：此前证伪的是「劝它**交**计划」；本次是「交完之后 harness 给一个**后果**」，属机制类（与 guard/kick/强制注入同类）
  - **探针（6 次真跑，两批同协议：auto 档 / opencode 6095 文件 / `DALUO_SESSION_MAX_TURNS=40`）**：计划后写调用 = **[0,3,0]（第一批）+ [0,4,0]（第二批）**；对照此前 4 次 auto 档真跑**均 0** ⇒ **1/3 有写，假说未获支持**（两批都只有第 2 跑写，且那一跑**交计划 3 次**——写与「反复交计划」这一模型行为相关，未必由指令引起）
  - **诚实标注两处**：①`plan-approved` 是**上下文块**、**不进日志**，故真跑里「指令是否真的送达」**未直接观测**（机制由 E2E 单测证明：请求体里确实带、且只带一轮）②第一批探针结果**还被上面那个 seatbelt bug 污染**（模型探测写权限被无关原因拒），故**以第二批为准**
  - **结论与去向**：机制无害且与上游一致（claudecode 批准后也有指令轮），但**不声称它解决了收敛问题**；回退成本=一行（删置位 + 注入 + 2 用例）。**下一步若要继续追**：先让注入**可观测**（把注入的 context 块 kind 记进日志——需动 session-event 契约，单独做），否则每轮探针都只能看行为猜
  - 测试 +2（E2E：指令出现在交计划后的**下一轮请求体**、且**只出现一次** + 对照 planOnly 不注入）
  - **闸必红过（含退出码，全 1）**：① 不置 `planApproved` → 1 例红；② 消费不清（每轮重复注入）→ 1 例红；③ 无视 planOnly → 2 例红

- [x] **缓存 / 思维 token 记账**（usage 持久化的下一步，2026-09-14）— commit `087b8b5`；`spec/session-event.md` 演进节 + `spec/llm-transport.md` 演进节
  - **先探针后定名（不凭空发明）**：真 endpoint 原始载荷 = `{"prompt_tokens":35,"completion_tokens":16,"total_tokens":51,"prompt_tokens_details":{"cached_tokens":0},"completion_tokens_details":{"reasoning_tokens":16}}` → 字段名落实，`usage` 增两个**可选**成员 `cachedTokens` / `reasoningTokens`；**`total_tokens` 接收但不用**（可派生，不存冗余）
  - **解析收敛为单一函数** `parseUsage`（`llm/client.ts`）：非流式与流式**同一来源**——此前两处各写一份映射，加字段必漏一处
  - **流式实测**：不带 `stream_options.include_usage` 也回 usage → **不主动加** `stream_options`（无据改动请求形态）；OpenAI 官方端点流式下需要它，若换 provider 后没账，`daluo usage` 会显示「N 轮无 usage 记录」（`requests`/`withUsage` 分开报正是为此）——届时按现场证据再加
  - **读侧兑现价值**：`daluo usage` 增 cache 命中率与 reasoning 合计——**prompt cache 是否生效的唯一观测面**
  - 测试 +8（`llm.test.ts` parseUsage 3：映射/缺省不伪造/details 缺省不写；`session/usage.test.ts` 3：契约可选+负值拒 / 只在存在时累加 / E2E 真 provider 形态落盘；`cli/usage.test.ts` 1：命中率展示；另 1 条为原有用例扩展）
  - **闸必红过**：`parseUsage` 不解析 details → ★2 条红（单元映射 + E2E），退出码 1
  - **真跑验收**：真 provider 9 轮修 bug 任务 → 9/9 轮带 `cachedTokens`/`reasoningTokens`；`daluo usage` 读出 **`cache 103168 (84%)`、`reasoning 205`、合计 123691 tokens**——**84% 命中说明 prompt cache 在长会话里确实生效**（此前完全不可见，成本无从优化）
  - `npm run check` 全绿：**1578 passed / 7 skipped**

- [x] **usage 持久化 + `daluo usage` 读侧**（dsh 对照产出，2026-09-14）— commit `d4640a2`；`spec/session-event.md` 演进节 + `spec/b1-cli.md`
  - **动机（跨项目实读）**：dsh 把 token 用量持久化在事件负载（`TokenUsage{inputTokens,outputTokens,totalTokens?,cacheReadTokens?,cacheWriteTokens?}`）；daluo 此前只在**进程内**用（预算计数 `request-step.ts:222` + 估算器校准 `:226`），**不落日志** → 「这次 run 烧了多少 token」算不出来，**任何平台接进来也没数据可上报**（这也是「要不要上 Langfuse」那题的真前置）
  - **契约决策（spec/session-event.md 演进节）**：`message/assistant` 增**可选** `usage: { promptTokens, completionTokens }`——字段名与客户端 `LlmResponse.usage` **同源**（不照搬 dsh 的 input/output 命名，避免全链改名）；**provider 未回则缺省不写**（不写 `{0,0}`：「没拿到」与「用了 0」是两回事，伪造 0 会把缺失洗成事实）；**缓存 token 暂不记**（客户端目前不解析该字段，凭空定名会与真实 provider 漂移，已列待办）；符合契约演进法则（加可选字段、老 fixture 仍绿）；**fold 不消费**（记录事实非投影输入）
  - **实现**：`LlmUsageSchema` + `MessageAssistantSchema.usage`（schema.ts）；`request-step` **两条路径**都落（tool-call 路径 + 文本路径——流式聚合也带 usage）；**读侧原语** `sumUsage(events)`（`session/usage.ts`，纯函数、可重算，含 `requests`/`withUsage` 分开报——**如实暴露「有几轮没账」**）
  - **消费侧**（避免又造死字段，本仓有 `Tool.timeoutMs` 前车之鉴）：`daluo usage [<会话文件>]` 只读命令（不需 LLM 凭证，与 ls/config/mcp 同列在凭据引导之前），列每会话「有账轮数/总轮数 + prompt/completion/合计」，损坏文件标 corrupt 不炸整表
  - 测试 +10：`session/usage.test.ts` 7（契约：可选/缺省合法/非法拒绝；`sumUsage` 聚合与「缺 usage 不计入」；**E2E 非流式与流式两条路径都真落盘**）+ `cli/test/usage.test.ts` 3（单文件合计/目录降序+corrupt/目录不存在）
  - **闸必红过（含退出码）**：①`request-step` 两条 append 去掉 usage → ★两条 E2E 红，退出码 1；②`sumUsage` 不累加 token → 5 条红（聚合 + E2E + CLI 读侧），退出码 1
  - **真跑验收**：真 provider 跑一次修 bug 任务（12 轮）→ **12/12 轮全带 usage** 落盘（`{promptTokens:12858,completionTokens:120}` 起、逐轮随历史增长）；`daluo usage` 读出 `12/12 轮有账 prompt 164356 completion 1990 合计 166346 tokens`（exit 0）
  - `npm run check` 全绿：**1571 passed / 7 skipped**

- [x] **长会话压缩预算五入口统一**（2026-09-14 真跑复核后）— commit `387b7ce`；`spec/compaction.md` 演进节
  - **缺口（实读命令级证据）**：`chat.ts:242` 与 `server.ts:125` **各写一份字面量**，而 `run.ts`/`tui.ts`/`mcp-agent.ts` **三处 `grep compact` 皆空**——`daluo run`（跑大项目最自然的入口）**没有主动压缩**，只能撞溢出恢复，而那条路的熔断是 fail-loud throw
  - **做法**：新增共享常量 `SESSION_COMPACT_BUDGET = { contextWindowTokens: 64_000, keepMessages: 8 }`（`session/context-budget.ts`，取值沿用既有产品口径、非本次新拍）→ 五入口引用；CLI 三入口经 `setupSession` 一处装配（对齐 `budget` 的既有防漂移做法）；**库入口不设默认**（`RunInput.compact` 缺省仍不压缩，嵌入方自决）
  - 测试 +2：`session-setup.test.ts`（**行为**：`setupSession().compact` = 共享常量，覆盖 run/tui/chat 的同源装配）+ 新增 `entry-wiring.test.ts`（**结构门**：五入口必须引用压缩预算——装配漂移在本仓已发生多次：escalate 只在 chat、server 手写装配缺 LSP/MCP、本次三入口缺压缩；结构门与行为测试**互补**，其局限已写在文件头）
  - **闸必红过（含退出码）**：①`setupSession` 去掉 compact 缺省 → ★行为用例红（`expected undefined to deeply equal …`），退出码 1；②`run.ts` 不把 compact 传给 runner → ★结构门点名 `run`，退出码 1；③新增策展导出 → api-surface 快照门红（`+新增：SESSION_COMPACT_BUDGET`），退出码 1，`npm run api:surface` 后转绿（count 204→205）
  - **闸健壮性（本轮另一修）**：`vitest.config.ts` 单测超时 5s → **30s**。本套件有一批「重生」用例（各自起 `tsc`：api-surface/sdk-surface；或 spawn 真进程/LSP/MCP），单跑 0.7–4s 但并发下**三次**撞 5s 默认上限（同一批单跑恒绿）——两轮提交被 pre-commit 拦下（第二次拦的是同文件**另一条**用例）。**只放宽超时、断言不放松**：挂死的用例仍会失败，只是晚 25 秒。这也是仓里警告过的「闸太脆 → 逼人 `--no-verify`」的正解
  - `npm run check` 全绿：**1561 passed / 7 skipped**

- [x] **plan 模式收敛压力 + class 档两处修正（真跑驱动，2026-09-14）** — commit `a343efc`；`spec/plan-mode.md` 演进节 + `spec/repeat-reminder.md` 决策 9.1/9.2
  - **起因（真跑，非推演）**：用真需求在 `opencode`（6095 文件）跑「只读探索 + 出计划」，`git archive <feature>^` 取功能前快照到 scratch（原仓库零改动），任务的真实 commit diff 留作 ground truth。**探针 1**：模型第 3 轮自主 `enter_plan_mode`、护栏对（0 次写尝试、方向也对：ground truth 5 个关键文件命中 4 个），但 **60 轮烧完一次 `exit_plan_mode` 都没调**——计划没产出、60 轮文本 0 段。**根因**：所有「该收尾了」的压力都在**文本出口**（completion-guard 只在文本出口），纯 tool-call 循环走不到（与 `f028d16` 同根）
  - **① `plan-guard` step**（`session/scheduler/steps/plan-guard.ts`）：plan 活跃轮数从事件日志推导（最近一次 `plan/mode{active:true}` 之后的 assistant 条数）；8/14 各注入一条 `[system 纠正]` 提醒收敛；20 轮未提交 → `end` + `stopReason:'plan-unconverged'` + 说明写进返回文本（不替模型 exit——计划必须由模型产出）。装配在 `denial-guard → plan-guard → budget-guard`（**`next` 必须显式指**：链由 outcome 驱动，首版漏指导致 plan-guard 被整条跳过，被 E2E 抓到）
  - **② class 档限定 shell**（决策 9.1）：探针 1 里 59 次 `grep` 工具调用（不同 pattern）使 class 最长连续 **13**——只读探索是进展不是打转，故 class 只对 `meta.shell` 计数（非 shell 透明），只读边界交预算兜；并承认先前「照抄 Tianshu」漏了它的 class 作用域本就是 bash 专属
  - **③ program 提取跳过包装前缀**（决策 9.2）：探针 2 里 17 条 bash **16 条以 `cd <绝对路径> &&` 开头** → 首 token 全 `cd` → **16 连 `bash:cd` 误熔断**（它明明在推进）。改为「切段 → 跳包装前缀（`cd X` 的 X 是路径）/flag/赋值 → 取可信 program，允许 `/usr/bin/grep` 形态，取不到即透明」；**用探针 2 的 17 条真实命令做回归样本**（重放最长同类连续：旧口径 16 → 新口径 1）
  - **真跑验收（探针 3，同协议）**：21 轮 / 1.2 分钟（对照探针 1 的 60 轮 / 9.1 分钟）→ **提醒 2 条（8、14 如期）+ 第 20 个计划轮 `plan-unconverged` 优雅停**；class 最长同类连续 = **2**（不再误熔断）、exact = 1、零写入、ground truth 命中 **4/4**
  - 测试 +13：`plan-guard.test.ts` 6（纯逻辑计划轮数 / 说明 / E2E 事故回归：提醒 2 条 + 20 轮停 / 对照：按时 exit 零打扰）+ `repeat-reminder.test.ts` +7（含**真实命令**回归）/ `repeat-guard.test.ts` +3（非 shell 变参 30 次不熔断 + 只读探索 E2E 由预算兜）
  - **闸必红过（含退出码）**：①class 恢复「非 shell 取工具名」→ 3 条红，退出码 1；②`DEFAULT_PLAN_MAX_TURNS` 放大 → ★计划用例红（`expected 'budget-turns' to be 'plan-unconverged'`），退出码 1；③**接线变异**（denial-guard 的 next 不指 plan-guard）→ ★红，退出码 1；④program 提取退回「首 token」→ ★决策 9.2 用例红（`[ 'bash:cd', …]`），退出码 1
  - `npm run check` 全绿：**1555 passed / 7 skipped**
  - **预提交闸健壮性**：本轮的提交**被 pre-commit 拦过一次**——`api-surface`/`sdk-surface` 共 3 条用例「Test timed out in 5000ms」。单跑每条 0.7–2.3s（各自起一次 TS compiler），全量并发 + 机器忙时超默认 5s。**是真抖动不是真失败**（单跑 8/8 绿）→ 给这 4 条重用例显式 `30_000`（**只放宽超时、断言不放松**）。这正是仓里警告过的「闸太脆 → 逼人 `--no-verify`」风险，故按证据修闸而不是绕过
  - **一次操作失误（记档）**：`git add -A` 曾把三次探针的**源快照**（12,299 文件 / 2.4M 行）吞进 commit——未推送时发现，已 `reset` 重做；并补 `.gitignore` 规则 `.scratch/**/src/` 防复发。三次 trace 单独入库（`.scratch/plan-probe-traces/`，已核验不含凭证值：`.env` 里的值 0 命中）
  - **残留（诚实记档）**：两次提醒模型都**没采纳**（仍不收敛）——guard 能把「无边界探索」变有界，但「何时该出计划」的引导不足，属提示词层（见待办）；class 信号仍比 Tianshu 弱一档（缺**错误类**维度——我们观测在执行前拿不到），若再出现第三次误报，正确处置是**把 class 降为只提醒**，而非继续加提取规则
- [x] **dsh「轨迹」对照 + 是否上 Langfuse 的判断** — commit `a343efc`；`spec/compat-guards.md` §5（2 个只读子代理分查数据面/消费面）
  - **dsh 有什么**：会话事件 50+ 类（含 `turn/start|end`、`step/start|end`、`assistant/attempt`、`request/header`、`llm/retry*`）；**usage 持久化在事件负载**（`TokenUsage{inputTokens,outputTokens,totalTokens?,cacheReadTokens?,cacheWriteTokens?}`）；轨迹 UI 是**旁路派生投影**（turn→group→cell + 虚拟滚动），非第二真相；模型可读的 `session_trace`/`session_event_trace` 工具；**人工反馈**（👍/👎 + 分类 + 备注，log-only 不进模型历史）；另有模型可读的会话查询工具
（`session_trace`/`session_event_trace`）——**更正记法（2026-09-15 复核）**：这两个名字只出现在 dsh 的
**快照与归档特性笔记**里（`.agents/notes/archived/feature/2026-07-24-model-facing-session-query-tools.zh.md`、
`snapshots/session/session-query-spill/*`），隔壁那条笔记名就叫 **`session-search-not-shipped-default`**
⇒ **默认不发**。原文此前写作「dsh 有该工具」缺了这个限定词。；SQLite 只读派生索引自述 *disposable*（与 daluo `spec/derived-index.md` **同构**）
  - **dsh 没有**：跨 run 聚合/看板/analytics、成本记账、回放、LLM 评测打分器；上报默认关但**该包内无脱敏**（反面教材）
  - **结论**：①**该抄 usage 持久化**（批阅/成本/跨 run 分析的共同前置，且**与接不接平台无关**——daluo 现在只在进程内用，`request-step.ts:222`）②该抄**结构化人工反馈事件**（让批阅结论落进会话真相）③**不必上 Langfuse**：逐 run 批阅用现有 JSONL 就够（本轮三次探针的批阅全是脚本读日志做的）；跨 run 聚合连 dsh 都没做，属「有真实诉求再说」，现在加是空壳 ④顺带取得一条对齐证据：SQLite「禁当真相、允许只读派生」的划线与业界一致

- [x] AgentRunner 真实会话 — `spec/agent-runner.md`，commit `8c681f6`（5 用例 + CLI）
  - 串起 EventLog/scheduler/transport/决策点；真实整链冒烟（三判据）
- [x] 真实工具集 — `spec/tools.md`，commit `b020124`（11 用例，core 内不独立发版）
- [x] tool 循环 — `spec/tool-loop.md`，commit `3ccdfb1`（24 用例 + 真实 tool 冒烟）
  - transport tool_calls 解析；to-llm 映射；tool-dispatch step；循环=游标回归
- [x] 权限策略 — `spec/policy.md`，commit `db4aa16` + `dc346e2`（10+1 用例）
  - cwd 白名单 + bash 禁命令（DEFAULT_FORBIDDEN）经 before/tool 决策点
- [x] 多轮会话续跑 / daluo chat — `spec/chat-continue.md`，commit `baa5890`（3+2 用例）
  - restore-or-create；fold 态即记忆；chatLoop 解耦 readline 可测
- [x] **无进展打转的优雅收尾（重复熔断 + 产品缺省预算）** — commit `f028d16`；`spec/repeat-reminder.md` 决策 8 + `spec/budget.md` 决策 6 + `spec/scheduler.md` 步数护栏节
  - **缺口（先复现再改）**：mock LLM 永远回**同一个** tool_call（同工具同参数）+ 工具集只有 1 个非只读 stub → `PROBE llmCalls=250 assistantTurns=250 thrown=Scheduler: 超过 1000 步仍未结束（疑似死循环） result=undefined`——**抛异常、run 崩、调用方拿不到 stopReason**。复核补充：**有活跃目标也一样崩**（完成契约只装在文本出口，永回 tool_call 的模型走不到），故原判「无活跃目标才不停」不准确
  - **为何三条防线都够不着**（逐条实读）：repeat-reminder 是 advisory（只提醒不否决）／denial-guard 数的是 `POLICY_DENY_PREFIX` **策略拒绝**（本例零拒绝）／budget-guard 要装配 `RunInput.budget` 才生效——而 **5 个产品入口一个都没传**（`run.ts:128`、`chat.ts:98`、`tui.ts:87,128`、`server.ts:185`、`mcp-agent.ts:107`）
  - **设计（两层 + 背板序）**：①`repeat-guard` step（tool-dispatch → repeat-guard → denial-guard→budget-guard）——连续**完全相同**调用达 12 → `end` + `stopReason: 'repeat-loop'` + 终止说明写进返回文本；低档 `[3,5,8]` advisory 语义原样保留，参数一变即重置（零误伤）②`DEFAULT_SESSION_BUDGET={maxTurns:200}` 覆盖全部产品入口（CLI 三入口经 `setupSession` 一处装配防漂移；server 用 `maxTurns` 选项；mcp 经 env），`DALUO_SESSION_MAX_TURNS` 可覆盖（非法值 fail loud）；**库语义不变**（`AgentRunner` 缺省仍不设预算）③`MAX_STEPS` 1000→**5000**：旧值 5 步/轮 × 缺省 200 轮 = 1000，背板恰好卡在业务闸上（事故形态），必须远超
  - **不采用「无进展」一般化判据**（换参/跨工具交替）：进展无法机检（每次调用都 append 事件，日志恒变；语义进展推不出来），强行加只会误伤正当长任务——这类由预算兜住（spec/repeat-reminder.md Out of Scope）
  - 测试 +10：`test/agent/repeat-guard.test.ts` 8（链长直测／step 直通与熔断／非法 stopAt fail loud／说明文案／**事故回归 E2E：不抛异常 + stopReason + LLM 调用被熔断在阈值附近**／变参打转由预算兜／缺省预算下不撞步数护栏）+ `budget.test.ts` 3（产品缺省/env/非法值）+ `chat.test.ts` 1（入口缺省截断）+ `server.test.ts` 1（HTTP 200 而非 500）
  - **闸必红过（含退出码）**：①`MAX_STEPS` 改回 1000 → ★产品缺省用例红，`Scheduler: 超过 1000 步仍未结束`，**退出码 1**；②熔断阈值 12→100000（牙齿失效）→ ★事故回归用例红，`超过 5000 步…`，**退出码 1**；③`chatLoop` 去掉 env 缺省预算 → ★入口用例红，**退出码 1**；④新增 5 个策展导出 → api-surface 快照门红（`+新增：DEFAULT_SESSION_BUDGET…` 5 处），**退出码 1**，`npm run api:surface` 后转绿
  - **交互修正**：`denial-loop-e2e.test.ts`「从不停手」用例原用**同参数**固定命令（会被新熔断在 12 次先停、reason 变 `repeat-loop`）→ 改为**变参** LLM（`/tmp/d1 → /tmp/d2 …`），回到 spec/policy.md 动机段的形态；两条闸分工写进 spec/policy.md
  - `npm run check` 全绿：**1516 passed / 7 skipped（平台门）**，typecheck 0 错
- [x] **guard 横向实读 + 补三处保护缺口**（2026-09-14，跨 5 个项目实读后按证据落地）— commit `e3430eb`
  - **实读记档**：`spec/compat-guards.md`——5 个只读子代理分仓审计 claudecode/codex/dsh/sirius+sirius-base/Tianshu，「机制 → 文件:行号 + 常量原文 + 默认开关」；本人再逐条复核 20 条吃重论断（复核清单见该文件 §1 末）
  - **结论**：打转熔断/轮次缺省/流式看门狗三项 daluo **已不落后**（claudecode 对重复工具调用**根本无检测**、dsh/sirius-base 纯 advisory、codex 主循环注释明写不担心死循环；claudecode 主循环 `maxTurns` 无缺省、其流看门狗受 env 门控默认关）；真差距是**检测面窄** + `timeoutMs`/批并发两处**死字段**
  - **① class 类指纹 + goal 放宽**（`spec/repeat-reminder.md` 决策 9；形态取自 Tianshu `agent/trace-store.ts:358-372`）：exact 档（12，不变）+ class 档（`classOf`：shell 取命令 program → `bash:rm`，其余取工具名）提醒 12 / 熔断 16；**活跃目标**下 class 放宽到 24（长自主任务里同类操作更正当），**exact 不放宽**（完全相同参数连调 12 次无论有无目标都没新信息）。按 Tianshu 源码注释的约束（class 更粗故阈值必须更高）取值，比其 class `blockConsec` 9–10 略松
  - **② `Tool.timeoutMs` 接线**（`spec/tool-registry.md` 演进节；形态取自 dsh `guard/timeout-policy`）：**只包 `tool.run`**（不包 policy/`askUser`——用户确认思考几分钟正常）；用 `Promise.race` 而非只 abort（`fs/promises` 不认 AbortSignal，只 abort 则 FIFO 那次读永不返回）；只对**声明了** timeoutMs 的工具生效（零回归）。**诚实标注**：初稿理由「防 MCP/LSP 挂死」经实读**不成立**（各自都有 15s 内部超时），真实依据是 **fs 类工具链上无任何超时**——FIFO 探针复现「4s 后仍未返回」（`spec/compat-guards.md` §3）；已给 read/write/edit（30s）、multiedit（60s）、session_search（30s）声明
  - **③ 批并发上限 10**（`spec/parallel-tools.md` 演进节；对齐 claudecode `toolOrchestration.ts:8-11`=10、dsh `constants.ts:6`=10、sirius-base `loop/agent.ts:321`=4）：`mapWithConcurrency` 下标回填**保序**（append 仍按 calls 序 seq 连续），`createToolDispatchStep({maxConcurrency})` 可调、非法值 fail loud
  - **最低优先级**（附理由，非遗漏）：**读写分区**（claudecode 串行非只读）——daluo 批内并发写是**刻意既有语义**（`tool-dispatch-diag.test.ts` 有专门用例），无「并发写出事」证据，不做无证据补丁；**`isConcurrencySafe` 谓词**仍预留；**成本预算/收益递减早停**列后续（见「待办（新功能）」）
  - **阈值重叠的定夺**：被拒调用同时进 repeat 链与 denial 计数 → 「同 program 变参撞拒绝」现由 class 档在 **16** 先停（早于 denial 的 20）——**有意为之**（更早停 + reason 更具体），denial 的止损成为**兜底**（连程序都在换时才轮到）；**不调任何阈值**（抬高 class 会让它对「非拒绝的同程序打转」过松）。划界写进 `spec/policy.md` 分工节 + `spec/repeat-reminder.md` 决策 8；`denial-loop-e2e.test.ts` 改用**变程序** LLM（`DENIED_PROGRAMS` 轮换）测 denial 路径
  - 测试 +21：`repeat-guard.test.ts` 15（class 单测/分档/goal 放宽/两档同到报 exact/零误伤/变参 E2E）+ `repeat-reminder.test.ts` 6（`classOf`/类链独立/class 提醒/非法配置）+ `tool-dispatch-limits.test.ts` 8（超时 3 + 有界并发保序 5）
  - **闸必红过（含退出码）**：①class 档失效（`classStopAt` → `MAX_SAFE_INTEGER`）→ 3 条红，**退出码 1**；②超时失效（`runToolWithDeadline` 直通）→ ★FIFO 用例红并在 **5000ms 测试超时**，**退出码 1**；③上限放大到 100 → ★并发峰值用例红（`expected 100 to be 10`），**退出码 1**（**首版该用例自指被测常量，改常量时用例跟着松、变异不变红——已改为字面量断言 + 另钉常量值**）
  - `npm run check` 全绿：**1537 passed / 7 skipped**，typecheck 0 错
  - **真跑验收（2026-09-14）**：①`npm run test:smoke` **9/9 通过**（真 LLM，44.7s，含 `textloop-notrigger` 真模型多步修 bug 零假纠正）②真 CLI 端到端：`.scratch/guard-check/` 造 bug（`add` 写成减法）→ `daluo run` 真修 + 真跑 `node test.mjs` + 独立验证子代理 verify_work → **exit 0**；会话日志核对：15 轮 / 14 次 tool/result（含「一批 2 调用」→ 有界并发路径被走到）、**`repeat-reminder` 注入 0 次（class 档零误报）**、无超时、无拒绝 ③**per-tool 超时真路径复核**：真 `read_file` 读真 FIFO → **30022ms 返回 error result**（此前永久挂住），但由此暴露新边界 → 见下一条
- [x] **特殊文件快速拒（验证中发现的新边界）** — commit PENDING；`spec/tools.md`「必须是普通文件」
  - **怎么发现的**：跑上面的 FIFO 真路径校验时，探针进程**不显式 `process.exit` 就永不退出**——超时解决了「拖死主循环」，没解决「拖住进程退出」（悬空的 fs 读攥着事件循环；我原先只在 spec 里写了「杀不掉它」，没料到这一层）
  - **另外**：只靠超时兜底要等满 30s 才报错，而这类错本可立刻判定 + 文案更可行动
  - **做法**：文件门（`agent/file-gate.ts`，read/write/edit 共用的确定性阶段）对**已存在**路径要求 `stat().isFile()`，否则 deny 并点名「不是普通文件（目录 / FIFO / 设备等特殊文件不可读写——读取会永久阻塞）」；新文件（不存在）不受影响（write 仍可直接创建）
  - **探针（本人实跑）**：读 FIFO（无写端）4s 未返回；**写 FIFO（无读端）3s 未返回**——两侧都阻塞，故三态都拒
  - 测试 +6（`file-gate.test.ts` 5：FIFO 读/写/目录/新文件/零回归，win32 跳过；`tool-dispatch-limits.test.ts` 1：**真 read_file + 真 FIFO → 秒级 error**）
  - **闸必红过**：去掉 `!isFile` 判据 → 3 条红（`expected 'run' to be 'deny'`），**退出码 1**
  - **改完文件门后再真跑一次**（三态门是每次 read/write 都过的路径）：同任务真 CLI `daluo run` → **exit 0**，真修 + 自验证（修复前 `AssertionError: -1 !== 5` / 修复后 `all tests passed`）+ 独立验证子代理带**证伪意图**复算（含 SHA256 比对文件内容）——普通文件路径零回归
  - `npm run check` 全绿：**1543 passed / 7 skipped**

### 产品
- [x] 产品 v1 范围与迭代路线 — `spec/product-v1.md`，commit `3db3035`

<!-- 批条目索引:begin —— 派生自 TODO.md，由 daluo-landing-slice skill 的 scripts/refill-completed-index.mjs 生成，勿手改 -->
### 批条目落地索引（S 批 / P0 / G 族 / 自审追加）

> **范围**：`TODO.md` 里 `## 安全边界横向实读（S 批）`、`## 对标其它 agent 产品`、`## 自审追加差距` 三区中
> **已勾选**的条目。**派生视图**，不是第二真相 —— 改 `TODO.md` 后重跑 skill 的
> `scripts/refill-completed-index.mjs` 重新生成（幂等，重跑逐字一致）。
> 用途：判「这事做过没有 / 在哪一笔」；一条命中即已落，`落地` 列给出该条的 commit。
>
> **边界（如实登记，不是遗漏）**：更早的区域（阶段 A / Agent Teams / Council / 工具对齐 / 回炉工程 /
> LLM transport 缺口 / CLI·产品）条目**无编号**、且都是 2026-09-13 前的落地，按日期在
> `TODO-archive/2026-09.md` 里；上面那 37 条创世里程碑（工程基座 → 产品 v1）是原「已完成（commit 索引）」节
> 逐字切出的，不在本节重复。

#### 安全边界横向实读（S 批，2026-09-22）

| 条目 | 落地 |
|---|---|
| `S-01` 授权成为可枚举、可逐项撤销的对象 | `74807d0` |
| `S-02` `modify`（改后批准）+ 选项由请求方给出 | `74807d0` |
| `S-03` `riskLevel` 上到 wire（四档，请求方声明） | `d64a4a3` |
| `S-04` bash 命令策略结构化：去壳 + 参数语义分类 + 高危根命令表 | `d4a7dba` |
| `S-05` 把 pi 的两句定性补进本仓文档 | `c6aee1f` |
| `S-07` 环境脱敏（对齐 dsh `scrubbedParentEnv()`） | `becadeb` |
| `S-06` 子代理权限的 provenance 上 wire（parent/child session + toolCallId） | `41783b7` |

#### 对标其它 agent 产品（P0 / G1–G10 / P2 / 待核实）

| 条目 | 落地 |
|---|---|
| `P0-02` 中断恢复：孤儿 tool_call/result 预检修复 + 撕裂 turn 的确定性 synthetic closer | `e67de10` |
| `P0-03` 停顿/死锁治理四件套（静默判死按首字节预算推导 + turn 心跳硬顶 + 看门狗续跑配额 + 超时开枪次序） | `49afc28` `4c0da77` `920e604` +1 |
| `P0-06` 工具结果中段截断（head+tail）+ 截断自证（原始 token 数/总行数） | `544ecc9` |
| `P0-07` 空工具结果注入占位符 | `54a1725` |
| `P0-08` 压缩连续失败熔断 | 复核通过（无需立项） |
| `P0-11` 压缩后「谁重新注入 / 谁不重新注入」的显式清单与上限 | `9a3d91c` |
| `P0-12` 文件状态快照 / rewind（影子 git：独立 --git-dir、scoped 路径、体积上限、选择性 restore） | `f6eafb8` `9eef9b1` `648d022` |
| `P0-13` worktree 隔离（会话级 + 子代理级） | `d68473e` `8c5cbdc` |
| `P0-16` 记忆失效语义落地（forget/invalidate 工具 + 有效性窗口写入口） | `a763d62` |
| `P0-18` 事件存储的格式代际 + 相邻迁移链 + 未知事件类型的方向感知拒绝（ignorable 信封） | `8b14294` |
| `P0-19` durable inbox（输入队列也是事件，可重放重建） | 复核通过（无需立项） |
| `P0-27` 旁路日志的崩溃安全与「先落盘再前进」纪律（header 与首事件同次 append、分片为真相、记录器不抛） | `eb445d3` |
| `P0-28` 反向 JSONL 扫描器（大文件取尾部状态不必全量加载） | `7537e34` |
| `P0-29` 单事件体积上限（按类型可覆盖）+ 事件入队前 JSON 快照 | `5f47922` |
| `P2-11` 死循环检测 doom_loop | 复核通过（无需立项） |
| `G1-04` 缓存断裂归因：逐字段 hash diff 并落盘复盘 | `81fd637` |
| `G1-19` 压缩后「谁重新注入 / 谁不重新注入」逐机制生存表（2026-09-21 已落，见 P0-11） | 见 `P0-11` |
| `G1-26` token 预算来源分级（provider 实测 usage > 估算）+ reserve 模型 | `513ffe7` |
| `G1-32` reclaim 闸：压缩须证明「回收 > 重建热前缀成本」才提交 | `338f277` |
| `G1-50` 重放感知的 token/上下文压力服务（anchored baseline 同路由重新计价） | `9b71417` |
| `G2-14` 中段截断（head+tail 保留）+ 截断自证（原始 token 数/总行数）（2026-09-21 已落，见 P0-06） | 见 `P0-06` |
| `G2-15` 截断附「结论禁区」警告（禁止从残缺输出推断架构）（2026-09-21 已随 P0-06 落地） | 见 `P0-06` |
| `G2-16` 两级预算（单结果 + 单消息聚合 200k）+ 按最大块优先替换（2026-09-21 复核：`spec/result-budget.md` A/B 两级均已实现，见 P0-06 相关实现） | 见 `P0-06` |
| `G2-17` 空工具结果注入占位符（防 prompt 尾部空块触发停序列/整回合零输出）（2026-09-21 已落，见 P0-07） | 见 `P0-07` |
| `G2-20` 命令语义表：exit code 不是布尔（grep exit 1 = 无匹配） | `0400cd8` `909a0cb` |
| `G2-32` 按 token 预算的读工具 + 精确续读坐标与全文 token 数 | `aa069be` |
| `G3-02` 未知事件类型的方向感知拒绝 + `ignorable` 信封（「日志比代码新」这一维）（2026-09-21 已落，见 P0-18） | 见 `P0-18` |
| `G3-04` 撕裂 turn 的确定性修复（synthetic closer：TOOL_NOT_STARTED / TOOL_OUTCOME_UNKNOWN / step-end / turn-end，幂等） | 见 `P0-02` |
| `G3-07` 行级校验和（sha256 前 16，注释解释为何不用 CRC32）+ 首批同步落盘 + 批写窗口 | `2f61217` |
| `G3-08` 原子写（同目录 tmp + rename，0600）+ 崩溃残留 tmp 回收（按 mtime 超时扫 `*.tmp`） | `401f262` |
| `G3-09` 写失败回滚到写前 size，且回滚失败不吞掉原始写错误；torn tail 只容忍最后一行 | `7236b42` |
| `G3-10` 反向 JSONL 扫描器（从文件尾读最后 N 条，不必全量加载） | `7537e34` |
| `G3-12` 文件状态快照 / rewind（「回到某回合的文件状态」是一等公民）（2026-09-21 三片齐，见 P0-12；含 `daluo rewind` 用户入口） | 见 `P0-12` |
| `G3-13` 影子 git 快照（独立 `--git-dir` 不碰用户 .git、scoped 路径、未跟踪 >2MB 不入、per-key 锁） | `8a6047b` |
| `G3-26` worktree 隔离作为会话能力（create/remove/reset + 具名错误） | `d68473e` |
| `G3-30` JSONL 崩溃安全（header 与首个事件写进同一次 append；恢复时以分片为真相、索引只当缓存；三种损坏分别处理并记 notes/repaired） | `aabd254` `7236b42` |
| `G3-31` 「先落盘，失败则内存与 seq 都不前进」 | 复核通过（无需立项） |
| `G3-32` 记录器绝不抛（所有记录方法包 safe()，失败降级 warn） | `eb445d3` |
| `G3-34` 单事件体积上限（按事件类型可覆盖）+ 事件入队前 JSON 快照 | `5f47922` |
| `G3-35` 事件溯源「没有第二真相」（派生索引不被真相路径读取） | `ca84b04` |
| `G3-36` 进程内状态逐条声明豁免（约 20 处「进程内运行态/可丢弃」注释） | `90b0622` |
| `G3-38` 损坏行 fail loud（「一条损坏的真相必须让使用者知道」） | `712e10c` |
| `G3-39` 「会话真相 = 事件日志」的端到端可执行验收（replayFile / renderSession） | `3682d6d` |
| `G4-01` 记忆准入闸：LLM 统一裁决 + 结构性硬闸（必须能回答「可迁移到哪」）+ fail-closed（LLM 不可用宁缺毋滥，不回退正则直写） | `b5a9f3a` |
| `G4-04` 失效标记而非删除（invalidate-don't-delete），且记忆是可授权对象并可撤销 | `a763d62` `9a07587` |
| `G4-19` 溯源即准入（每条记忆挂来源，无源不写入；冲突按来源新旧/置信度裁决） | `3bc1871` |
| `G4-38` 未兑现承诺的账本与断线检测（伏笔状态机：plant/resolve/checkBroken + 阈值告警 + 产出 ops 交编排层） | `ab7e148` |
| `G4-40` 把主观质量变成可计算漂移指标（零 LLM 特征提取 → 归一化 → 1−余弦，超阈值产 critical note） | `61b0ae8` |
| `G5-01` 子代理以独立 worker 会话承载（独立上下文窗口、独立工具集、只回最终结果） | `dc37800` |
| `G5-04` 子代理并发上限与槽位规则（默认 20 + 可配 + 谁占槽谁豁免） | `659941d` |
| `G5-07` worktree 隔离作为子代理的一等参数（isolation: worktree，结束回传路径） | `8c5cbdc` |
| `G5-48` 假绿检测（worker 声明 exit 0 + 0 passed 判为无效验证；只读 worker 跳过码门；环境问题不记模型能力惩罚） | `92d7297` |
| `G7-03` 请求体生成参数（max_tokens / temperature / tool_choice / parallel_tool_calls） | `b8724df` |
| `G7-04` `stream_options: {include_usage: true}`（流式下拿到 usage） | `513ffe7` |
| `G7-05` 类型化 API 错误分类（ContextWindowExceeded / QuotaExceeded / Retryable{delay} / RateLimitExceeded{delay} / ServerOverloaded / CyberPolicy / Misalignment） | `c00cc2b` |
| `G7-08` 上下文溢出的多形态识别（19 条正则 + 400/413 空 body 特例）+ 判定溢出则不重试 | `c00cc2b` |
| `G7-10` provider-probe：写配置前先探测（/models + 最小补全；非 SSE 200 给「缺 /v1?」指引；视觉档用内置 16×16 纯红 PNG 真测） | `df1f1be` |
| `G7-20` 重放感知的 token 计量与计价服务（单一服务同时服务请求前压力与 surface 压力） | `9b71417` |
| `G7-29` 空响应防护（空 tool_result 触发模型零输出的实测记录与占位符修法）（2026-09-21 已落，见 P0-07） | 见 `P0-07` |
| `G8-04` 缓存指标观测（命中率、成本、长任务稳定性导向的排查清单） | `610a3bc` |
| `G8-07` 环境健康检查命令（rivet doctor / codex doctor / cline doctor） | `f2e76c1` |
| `G8-08` 日志落点与日志检视 CLI | `f2e76c1` |
| `G8-24` 记录器绝不抛（旁路日志失败降级 warn） | `eb445d3` |
| `G8-25` 崩溃安全 JSONL 的可观测性（notes/repaired 标志如实披露修复动作） | `aabd254` |
| `G9-02` 结构化输出（JSON / NDJSON 逐行事件流） | `676238d` |
| `G9-03` 退出码规范（含把输入错误 42 与轮数超限 53 单列） | `1211397` |
| `G9-06` 非交互 NDJSON 的输出卫生守卫（包住 stdout，非 JSON 行分流 stderr 并打标记） | `9173287` |
| `G9-10` HTTP API 作为主集成面（serve + 认证 + 事件流端点组） | `3b47caf` |
| `G9-14` SDK 工厂 + 内存 session + 事件订阅（可嵌入的最小面） | `7c399f1` |
| `G9-15` 分层包 + 传输抽象（CBOR 分帧协议 + 传输中立客户端） | `11d839b` |
| `G9-16` 扩展面显式二分：事件只读观察 vs hook 可改执行 | `40e24bf` |
| `G9-17` 会话树 / 分支 / 分支摘要的产品化 | `b54fdc7` |
| `G10-04` 架构守卫测试（可执行的结构约束） | `ad44ad9` |
| `G10-05` 源码预算棘轮（redline 800 行 + 52 个点名巨石 ceiling 只降不升 + note 流水） | `b222fe2` |
| `G10-08` 完整度门（扫「留口/待实现/精简版/stub」标记，声称完成却留口即 FAIL） | `40c80ca` |
| `G10-13` 「规则必红过」（新增闸必须附「塞违规样本 → 变红」记录含退出码） | `2503d35` |

#### 自审追加差距（2026-09-21）

| 条目 | 落地 |
|---|---|
| 闸拒绝没有跨轮冷却（G1-32 自审 M2，实测复现） | `8e83be9` |
| 记忆授权账本没有生产写入方 | `174a63f` |
| 记忆出处是进程级单例 | `b5fa2c2` |
| `origin.seq` 不是当前 tool-call 那条 | `b5fa2c2` |
| MCP 无会话入口的来源与「用户当面要求」不可区分 | `45744ad` |
| 撤销后设置读失败 ⇒ 全放行 | `174a63f` |
| essence gate 的 `rejected.reason` 在生产路径被丢弃 | `854594d` |
| 被 invalidate 的条目会被一次普通写入静默复活 | `846a026` |
| 风格漂移指标的语言维与基线 | `3c05f96` |
| 提醒并进同一个 context 块会让块「改了又改回」 | `b8c4603` |
| 闸拒绝不可见（G1-32 自审 M6） | `b502511` |

<!-- 批条目索引:end -->

## 插件适配（2026-11-02）

- [x] 页面侧插件接缝（同源脚本 / 素材挂载 / 动态 JSON）— `spec/plugin-page.md`，本笔（2026-11-02）
- [x] `packages/plugin-codewave-gateway`（CodeWave 本地网关，host-side）— 本笔，零依赖，39 用例
- [x] `packages/plugin-boot-animation`（启动动画，page-side）— 本笔，54 用例，`source-budget` 已登记 ceiling
- 逐笔落地记录（做了什么/判据/变异/真跑证据/边界）见 `TODO-archive/2026-11.md` ①
