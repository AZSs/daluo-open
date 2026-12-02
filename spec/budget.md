# 运行预算（budget）

> 状态：**accepted**。参考实读：**claudecode**（`tools/AgentTool/forkSubagent.ts`、`QueryEngine.ts`、`runAgent.ts`）、**sirius**（`packages/sdk/src/engine/agent.ts`）、**codex**（`ThreadGoal` 协议 schema）。三家的共同语义：**预算是「优雅停 + 可解释终止原因」，不是崩溃**。

## Problem Statement

成员/子代理跑的是**完整 LLM 会话**，此前**没有任何上限**。真实事故（2026-09-11 第 4 次组队重跑，非推演）：`daluo-auditor` 成员连续工作 **24 分钟、213 次工具调用**（read 36 / grep 27 / bash 37 / write 24 / edit 2），期间 Lead 全程阻塞。

已有的两道闸都**不解决**这个问题：

- `scheduler.MAX_STEPS`：**防死循环的兜底**（超了直接抛错）——语义是「坏了」，不是「够了」；213 次工具调用离它很远。
  **注意（2026-09-14 修正）**：它**不能**当业务上限用。事故：产品入口**一个都不传 budget**，
  打转模型只能撞它 → **抛异常**、run 崩、调用方拿不到 stopReason。故它必须**远超**任何业务闸
  （现为 5000，见 spec/scheduler.md），业务语义的上限由本 spec 的缺省预算给。
- `wait_agent` / 议会 `timeoutMs`：只放开**等待**，拦不住成员继续烧 LLM 调用。

**缺的是业务语义的上限**：跑够多少轮 / 烧了多少 token / 多久，就该停，并且**要说清是哪条撑爆的**。

## 上游实读（对齐依据）

| 来源 | 维度 | 超限行为 |
|---|---|---|
| claudecode `tools/AgentTool/forkSubagent.ts:65` | **`maxTurns: 200`**（fork 子代理缺省） | — |
| claudecode `QueryEngine.ts:146-148` | `maxTurns` / `maxBudgetUsd` / `taskBudget{total}` | `errors: ['Reached maximum number of turns (N)']`（:862-876）、`subtype: 'error_max_budget_usd'` + `total_cost_usd`/`usage`（:972-1001）——**返回结构化结果，不抛错** |
| claudecode `tools/AgentTool/runAgent.ts:772-780` | — | 超限提示**写进返回文本**（`Reached max turns limit`） |
| sirius `packages/sdk/src/engine/agent.ts:115-146,271-274` | `tokenBudget` + `maxTurns` | `stopReason = 'max-turns'` + `{type:'max-turns'}` 终止原因 |
| codex `ThreadGoal`（app-server schema） | `tokenBudget` / `tokensUsed` / `timeUsedSeconds` | 独立状态 `budgetLimited`（另有 `sessionBudgetExceeded` / `usageLimitExceeded` 错误类） |

**共识**：维度是**轮次 + token**（时长只有 codex 在 goal 上记账）；超限是**带原因的优雅停**；调方（不是用户）需要拿到「为什么停」。

## 关键决策

### 1. 三维度，均可选；缺省只给轮次

```ts
interface RunBudget {
  maxTurns?: number      // 最多几次 LLM 请求（一轮 = 一次 request）
  maxTokens?: number     // prompt+completion 累计（取 LLM 返回的真实 usage）
  maxDurationMs?: number // 从 run 开始算的墙钟
}
```

| 维度 | 缺省 | 依据 |
|---|---|---|
| `maxTurns` | 成员/子代理 **200** | **直接对齐** claudecode 子代理缺省（`forkSubagent.ts:65`） |
| `maxTokens` | 不设 | sirius/codex 都把它当**可选**；上游无公认缺省值，daluo 不凭空定 |
| `maxDurationMs` | 不设 | codex 只**记** `timeUsedSeconds`，未给缺省；daluo 不凭空定。判定在**回合边界**（决策 8），不是精确闹钟 |

> **诚实标注**：`maxTokens`/`maxDurationMs` 的**缺省是我们选择不设**（而非某处抄来的值）。要限时/限 token 由装配方显式给（`teamConfig: { memberBudget: { maxDurationMs: … } }`）。理由：24 分钟那次事故是**有效工作**（它在做正经审查），一个拍脑袋的时长缺省会误伤正常长任务——上限该由使用场景决定。

### 2. 超限是**优雅停**，不是 fail-loud

对齐三家：走到 `end`（不抛错），终止原因**可区分**：

```ts
type BudgetStopReason = 'budget-turns' | 'budget-tokens' | 'budget-time'
```

- **`RunOutput.stopReason`**：程序可判「是干完了，还是被截断了」（对齐 sirius `stopReason`）。
- **终止说明写进 `reply` 文本**：对齐 claudecode `runAgent.ts:772-780`——成员产出回流 Lead 时，Lead 一眼能看到「它为什么停在这儿」，不需要额外字段。说明里点名**哪条**预算 + 具体限额。

### 3. 形式：一个 **Step**（原则③）

`budget-guard` 挂在步骤链首，`tool-dispatch` 回归时**回到它**（而非直接回 `request`）：

```
budget-guard → request → tool-dispatch → budget-guard
                     ↘ detect-overflow → compact ↘
```

- **无条件装配**（同 detect-overflow/compact）：无预算时直通，链保持静态；「超没超」是 step 的 outcome，不是 loop 里的 `if`。
- **同一次检查多条同时超 → 取先声明的**（turns → tokens → time）：确定性优先，便于测试与复现。
- **所有回归 request 的 step（含 completion-guard / recover-text-loop / compact）一律先过 budget-guard**
  （runner 装配处显式指向）：否则文本出口/恢复路径直连 request，超限后最多多发数轮 LLM 请求，
  「`maxTurns: 2` → 真的只发 2 次 request」的判据就被架空。无预算时 budget-guard 直通，行为不变。

### 4. 计数来源：真实 usage，不估算

- `turns`：request step 进入时 `+1`（本轮即第 N 次 request）。
- `tokens`：request step 拿到 `response.usage` 后累计 `promptTokens + completionTokens`——**与 token 估算器同源**（`request-step.ts` 本就在读 usage 做校准），不额外发明估算。

### 5. 成员与子代理都套上

| 谁 | 预算来源 |
|---|---|
| 团队**成员**（peer） | `TeamConfig.memberBudget`（缺省 `{ maxTurns: 200 }`），经 `TeamService.memberBudget` 注入 peer run |
| **子代理**（subagent） | `DEFAULT_SUBAGENT_BUDGET = { maxTurns: 200 }`（`budget.ts`，直接对齐 claudecode） |
| **验证者**（`verify_work` 的独立会话） | `DEFAULT_VERIFY_BUDGET = { maxTurns: 60, maxDurationMs: 10 分钟 }`（决策 7——比子代理紧，因为它是**阻塞式**调用） |
| **产品主会话**（CLI run/chat/tui、HTTP server、MCP server） | `DEFAULT_SESSION_BUDGET = { maxTurns: 200 }`（缺省，spec 决策 6）；server 另有 `maxTurns` 选项 |
| 直接嵌入 `AgentRunner` 的调用方 | 不设（`RunInput.budget` 给不给由嵌入方定——**库没有产品语义**） |

装配接缝：`RunInput.budget`（单次 run）+ `RunInput.teamConfig`（覆盖团队配置，如调 `memberBudget`）。

**预算耗尽与任务回执的关系**：被预算截停的成员**没干完**，故其任务回执应报 `interrupted`（「被叫停」，spec/council.md 决策 13 的三态之一）——不是 `failed`（不是「干不成」），因此也**不触发** `reconvene` 复议（决策 14 只认 failed）。

### 6. 产品入口缺省给预算（2026-09-14 新增）

**为什么改**：决策 5 原写「Lead / 普通会话不设」——**实测证明这条让产品直接崩**。
复现（`packages/core/test/agent/repeat-guard.test.ts` 的 E2E 固定）：

```
mock LLM 永远回同一个 tool_call（同工具同参数）+ 只有 1 个非只读 stub + 无预算
→ PROBE llmCalls=250  thrown=Scheduler: 超过 1000 步仍未结束（疑似死循环）  result=undefined
```

即**产品把「模型打转」变成了「抛异常 / HTTP 500」**，用户看不到任何原因（连 stopReason 都没有）。
根因不是「缺上限」而是**缺在错误的层**：业务语义的上限必须由**产品**给缺省，不能指望
「每个入口都记得传」（那正是本条硬要求说的「靠自觉不可靠」——`run.ts` / `chat.ts` / `tui.ts` /
`server.ts` / `mcp-agent.ts` 五处此前**全都没传**，逐处实读确认）。

**决策**：

- 新增 `DEFAULT_SESSION_BUDGET = { maxTurns: DEFAULT_MAX_TURNS }`（`DEFAULT_MAX_TURNS = 200`，
  与子代理同值——都是「完整 LLM 会话」）。
- **五个产品入口**统一套上：CLI 三入口经 `setupSession` 一处装配（`SessionSetup.budget`，run/chat/tui 共用，
  避免各写一份再漂移——G4 的教训）；`server.ts` 用 `maxTurns` 选项（缺省同上，库不读 env 的既有约定）；
  `mcp-agent.ts` 经 env 装配。
- **可覆盖**：`DALUO_SESSION_MAX_TURNS` env（缺省 200；**非法值 fail loud**——静默兜底会让
  「我明明设了 500」变成查不出的悬案）。项目 `.env` / `process.env` 均生效（走既有的 env 合并链）。
- **库语义（R13，2026-09-19 翻面）**：`AgentRunner.run` 的 `budget` **缺省 = `DEFAULT_SESSION_BUDGET`**
  （200 轮）。此前那句「缺省不设 = 无界（嵌入方自决）」**被推翻**，理由：「**忘了配**」的代价是无界烧钱，
  而那时唯一兜底的是 Scheduler 那条 5000 步护栏——**那是护栏不是预算**（它抛错、不优雅停、也不给可解释的
  终止原因）。需求清单 R13 原话：「任何一次 run 都不能无界烧钱——**包括领域层直接调库 API 起的 run**」。
  **三个取值**：`'default'` / 具体 `RunBudget` / **`'none'`（唯一的无界写法）**——
  把「无界」从一个**省略即可得到**的默认，变成一个**必须写出来**的决定。
  **迁移**：嵌入方要旧行为就显式写 `budget: 'none'`；产品入口（CLI 的 run/chat/mcp-agent、
  server 的 `/chat`）本来就显式传预算，行为不变。
- **与熔断的分工**：`repeat-guard`（spec/repeat-reminder.md 决策 8）判**可机检的那一种**打转
  （完全相同重复，12 次止停）；预算兜**其余所有**形态（换参数打转、跨工具交替……）。两层都要有：
  只有熔断 → 变参打转仍崩；只有预算 → 要好几百轮才停（且直接调库的嵌入方没有预算——**这条现在补上了**）。

### 7. 验证者预算单独一档（2026-09-15 新增，spec/a2-plan-goal.md A2b-6）

**为什么不能沿用子代理的 200 轮**：`verify_work` 是**同步工具调用**——验证者跑多久，父级就阻塞多久
（实测：站点编排那次 run 的三次验证让父级挂了 **16 + 30.7 + 37 分钟**，验证尾巴 67.6 分钟**长于产出本体**
的 65.4 分钟）。子代理可以 `run_in_background`（父级继续干活），验证者不能，所以它的上限**直接等于**
用户要等的墙钟。

**决策**：`DEFAULT_VERIFY_BUDGET = { maxTurns: 60, maxDurationMs: 10 * 60_000 }`；两个旋钮各自覆盖
（`DALUO_VERIFY_MAX_TURNS` / `DALUO_VERIFY_MAX_MINUTES`，**非法值 fail loud**，与决策 6 同规矩）。
装配接缝 `RunInput.verifyBudget`；CLI 四入口（run/chat/tui 经 `setupSession`、`mcp-agent`）从 env 取，
`server.ts` 用库缺省（嵌入方要改就显式传 `verifyBudget`）。

**截断语义写死为严**：撞上限 → 验证结论**降级 `inconclusive`**（工具侧），并如实写明「未跑完 + 放宽旋钮名」。
理由：验证的全部价值在于「跑完了才敢说没问题」；把截断当通过，等于把「没审」变成「审过了」。
截断说明**按 stopReason 分支**：budget 类（turns/time/tokens）各给对应维度的上限与旋钮；
非预算类停因（如 repeat-loop）只说「验证者未跑完」——旋钮帮不上忙，带了只会误导。

### 8. `maxDurationMs` 是**回合边界**判据，不是精确闹钟（2026-11-16，issue #47）

**事实**：`budgetExceeded` 只由 `budget-guard` 在**发下一轮请求之前**调用（唯一的重入点是 `tool-dispatch`
回归到它）。请求已发出、工具已开跑之后**没有任何检查点**，所以一次超限最多会「把当前这一回合跑完」。
**这不是缺陷，是语义**：中途打断工具调用会让「改了一半的文件」处于不一致状态，而墙钟预算要保的恰恰
是「停得下来 **且** 补丁完整」——两者取舍已经在 #46 的设计里定过（优雅停而不是 kill）。

**实测**（issue #47：`DALUO_SESSION_MAX_MINUTES=25` ⇒ 1500s，SWE-bench `astropy__astropy-13398`，
最后那段时间在跑两条 `timeout 120` / `timeout 150` 的 bash）：

| 项 | 值 |
|---|---|
| 产品预算 | 1500s（25 分钟） |
| 实际 agent 时长 | **1717.5s**（28.6 分钟） |
| 超出 | **+217.5s（+14.5%）** |
| 停止方式 / 退出码 | `budget-time`（优雅停，不是 kill）/ 1 |
| 补丁 | 完整保留，`resolved=true` |

**给装配方的硬要求**：**外部硬超时（平台 `timeoutSec` / CI job timeout / k8s `activeDeadlineSeconds`）
不得设成等于产品预算** —— 等值必然 SIGKILL，本章的全部收益（保住补丁、落 `budget-time`、给出结论文本）
当场作废，`#46` 白修。经验余量 **20–30%**：本次 14.5% 对应「两条 ≤150s 的命令」，单条工具的上限越长、
占比越大，**按最长那一条估**（`bash` 的 `timeout 600` 就至少要按 600s 加余量）。反向也要留：平台超时设得
过松，`budget-time` 就永远等不到（产品先停），那是另一种浪费。

**可观测**：结构化输出带 `budget_ms`（本次**生效的**上限；没设 ⇒ 整块不出现，口径同 `turns`/`cost`
「不编造」）与既有的 `duration_ms`（进程内墙钟），宿主 `duration_ms - budget_ms` 即超出量，不必自己记账。
两者零点不完全相同（`duration_ms` 从进程入口起算、含装配；`budget_ms` 的零点是 run 内 `startedAt`），
差额是装配耗时（秒级）——要精确值就按会话日志里 `budget-guard` 那条的时间戳算。

**明确不做**：在工具执行层再判一次预算（issue #47 的建议 3）。那会退回「打断工具」，与本决策的取舍直接
冲突；真要更细的粒度，得先改「不打断工具」这条口径，再谈判据。

## Out of Scope

- **成本（USD）预算**：claudecode 有 `maxBudgetUsd`，但 daluo 的 LLM 层不记账价格（无定价表）。要做得先引入模型定价配置——**配置那半已落（2026-10-13，`G8-30`，见 `spec/pricing.md`）**；**按金额拦截**（花超就停）仍是独立议题，未做。
- **`taskBudget`（上下文预算）**：claudecode 的 `taskBudget{total}` 是按「上下文占用」扣减（每轮扣 `preCompactContext`），与 daluo 已有的 **compaction 预算**（`spec/compaction.md`）职责重叠——不重复引入。
- **按工具调用数计预算**：上游三家都按**轮**（一次 request 可含多个并行工具调用）——不另立维度。
- **CLI 参数级覆盖**（如 `daluo run --max-turns 500`）：目前只给 env 覆盖（`DALUO_SESSION_MAX_TURNS`）；
  要 flag 时再加（`DEFAULT_SESSION_BUDGET` 与 `sessionBudgetFromEnv` 已是单一来源，加 flag 只需接线）。
- **成员预算的环境变量装配**（如 `DALUO_MEMBER_MAX_TURNS`）：需要时再加（**主会话**已有
  `DALUO_SESSION_MAX_TURNS`，见决策 6）；成员预算仍走 `teamConfig.memberBudget`。

## Testing 判据

- **纯逻辑**：三维度各自触发；未超不触发；无限额永不触发；多条同超取先序。
- **Step**：无预算直通 `request`；超限 → `end` + 置 `stop`；未超直通且不置 `stop`。
- **runner 集成（真循环 + mock LLM）**：`maxTurns: 2` → 真的只发 2 次 request（日志 assistant 轮数 = 2）、`stopReason = 'budget-turns'`、`reply` 含终止说明；**无预算时不被截断**（自然结束、无 `stopReason`）。
- **产品缺省（`sessionBudgetFromEnv`）**：缺省 = `{maxTurns:200}`；env 覆盖；非法值（0/负数/小数/非数）→ **throw**。
- **时长是回合边界判据**（决策 8）：`maxDurationMs: 0` ⇒ 第一回合之前就 `budget-time`（一次 request 都不发）；
  **已开跑的工具不被中断**（撞线时刻落在回合中途 ⇒ 该回合的 `tool/result` 照常落盘、下一边界才停）。
- **结构化输出的 `budget_ms`**：设了 `maxDurationMs` ⇒ `result.budget_ms` 等于生效上限；没设 ⇒ 字段不出现
  （不是 0、不是 `null`）。
- **端到端优雅停**（决策 6 的回归）：打转的入口会话带缺省预算 → **不抛异常**、`reply` 含 `已达运行预算` + 限额、
  assistant 轮数正好等于上限；server 侧同（HTTP 200 而非 500）。
- **步数护栏序**：缺省预算（200 轮）下变参打转 → 优雅 `budget-turns`，**不得**出现 Scheduler 步数护栏异常
  （保证业务闸先于背板开火，spec/scheduler.md）。
- **团队**：`memberBudget` 缺省 = `{ maxTurns: 200 }`；坏配置（0/负数/小数）构造时 fail loud；**E2E**：成员的 LLM 循环撞 `maxTurns` → `spawn_teammate` 回包（即成员产出）里能看到终止说明与限额。

## 演进

> 这一节已迁出（2026-11）：正文见 `budget-history.md`（同名小节）。

## 演进：**主会话墙钟预算**（2026-11-16，issue #46）

> 正文见 `budget-history.md` 的「墙钟」小节。一句话：`maxDurationMs` / `budget-time` 在库层一直有，
> 但**没有任何产品入口设过它**（工具密集的任务里「轮数」不 bind，一轮能调上百次工具）⇒ 产品自己
> 永远不会停，只能被外部 kill；新增 `DALUO_SESSION_MAX_MINUTES`（缺省**不设**，设了才 bind），
> 并把 serve 那一路漏读的 `sessionBudgetFromEnv`（连 `DALUO_SESSION_MAX_TURNS` 都没生效）补上。

## 演进：墙钟是**回合边界**判据（2026-11-16，issue #47）

> 正文见 `budget-history.md` 的「回合边界」小节。一句话：`maxDurationMs` 的检查点在发请求之前，
> 已开跑的工具不会被打断 ⇒ 实际停止**必然晚于上限**（实测 +14.5%，那段时间在跑两条长 bash）。
> 语义是决策 8 写死的：外部硬超时**必须**留 20–30% 余量，等值设置等于 SIGKILL、白修 #46。

## 演进：时长预算的**可观测性**——名字说清「预算」、停止回报耗时与超限、快到时预警（2026-12-02，下游审查清单 #6）

决策 8 说的「回合边界判据、不是闹钟」一直是对的，错的是它**对外部编排者的暗示**：旋钮叫 `DALUO_SESSION_MAX_MINUTES`（像是硬上限），
走 HTTP 的编排器连 `stopReason` 与 `budgetMs` 都拿不到，也无从知道「已经用了八成」。本节只改「看得见什么」，不改任何停止判定：

- 旋钮新名 `DALUO_SESSION_DURATION_BUDGET_MINUTES` / `DALUO_VERIFY_DURATION_BUDGET_MINUTES`（旧名仍有效；两者都设且不同 ⇒ fail loud）。
- `RunOutput` 增 `elapsedMs`（实际墙钟）与 `budgetOverrunMs`（仅 `budget-time` 停止时，= `elapsedMs − budgetMs`）。
- 预算守卫在回合边界看到已用 ≥ 80% 时宿主回调 `onBudgetWarning` **一次**；serve 广播成 `/live` 的一帧，CLI 打一行 stderr。
- `POST /chat` 结果与 `/live` done 帧带 `stopReason` / `elapsedMs`（没发生的字段不出现）。

设计、验收场景与判据见 `spec/budget-duration-observability.md`。
