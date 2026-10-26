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
| `maxDurationMs` | 不设 | codex 只**记** `timeUsedSeconds`，未给缺省；daluo 不凭空定 |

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
- **端到端优雅停**（决策 6 的回归）：打转的入口会话带缺省预算 → **不抛异常**、`reply` 含 `已达运行预算` + 限额、
  assistant 轮数正好等于上限；server 侧同（HTTP 200 而非 500）。
- **步数护栏序**：缺省预算（200 轮）下变参打转 → 优雅 `budget-turns`，**不得**出现 Scheduler 步数护栏异常
  （保证业务闸先于背板开火，spec/scheduler.md）。
- **团队**：`memberBudget` 缺省 = `{ maxTurns: 200 }`；坏配置（0/负数/小数）构造时 fail loud；**E2E**：成员的 LLM 循环撞 `maxTurns` → `spawn_teammate` 回包（即成员产出）里能看到终止说明与限额。

## 演进

- **2026-10-13（`G7-31`，成本预算）：第四个维度 `maxCost`（花超就停）。**
  - **接在既有机制上**（不造第二套）：`RunBudget.maxCost?: number`（币种 = 定价表的 `pricing.currency`，**同币种比较**）；
    `BudgetStopReason` 增 `'budget-cost'`；`budgetExceeded` 判定顺序由决策 3 的「turns → tokens → time」
    变为 **turns → tokens → cost → time**（仍取先声明的，确定性不变）；`describeBudgetStop` 多报「已花 X <币种>」。
  - **计数来源**：`RunInput.pricing`（定价表）→ step ctx；`request-step` 在**既有**的 `response.usage`
    累计点旁加 `budgetState.cost += usageCost(price, request.model)`——**同一份真 usage、同一处累计、同一套计价
    口径**（`spec/pricing.md` 决策 2：缓存命中是 prompt 的子集、`reasoningTokens` 不重复计价）。
  - **env 旋钮**：`DALUO_SESSION_MAX_COST`（与 `DALUO_SESSION_MAX_TURNS` 同形；非法值 fail loud）。
  - ⚠️ **硬前置（本片最重要的一条）**：**设了 `maxCost` 却没有可用定价 ⇒ 装配期 fail loud**（runner 里那道检查）。
    理由：没定价时成本恒为 0、`budgetExceeded` **永不命中**——「我明明设了上限」会变成查不出的悬案，
    正是本仓最忌讳的**静默失效**。检查精确到**模型**：表里没有当前模型也算「没有可用定价」。
  - **边界（如实记）**：**中途切到无定价的模型** ⇒ 那几轮不计成本（上限只按有价的轮走）。装配期只能校验
    **初始**模型；要覆盖会话内切换，得在切换点也校验（另一笔）。
  - **接线面**：`sessionBudgetFromEnv` 加 cost（CLI `run`/`chat`/`tui` 经 `setupSession`、`daluo mcp`）；
    定价表**复用** `spec/pricing.md` 决策 5 的 `pricingFromSettings`（与 `daluo usage` 同一份读取，不另写一份）。
    `server.ts` 目前只支持 `maxTurns`（它本来就没读 env），本片**不动它**——如实记。
  - **判据**：`packages/core/test/agent/budget-cost.test.ts`（5 条：超限判 `budget-cost` / 顺序确定性 /
    真跑优雅停且**不再发下一轮** / 无定价表 ⇒ 装配期抛 / 模型无价 ⇒ 装配期抛）+
    `packages/cli/test/session-setup.test.ts` 的装配面 1 条（`configHome` 的定价表真的带进 `s.pricing`）。

- **2026-10-23：硬前置改按**整条模型 chain** 校验（上面那段「边界」收窄一半）。**
  - **漏洞**：装配期只校验 `input.llm.model` 一个名字。而 capacity 错（429/529）时 transport 会换到
    `fallbackModels` 里的模型（`client.ts` 的 `withModelFallback`）⇒ 主模型有价、备用无价时，那些轮
    `budgetState.cost` 不计（`request-step.ts` 的 `price === undefined` 分支）⇒ `budget-cost` **永不命中**。
    这与上面「硬前置」要防的是**同一个悬案**，只是名单漏了链上其余模型。
  - **修法**：`LlmClient` 新增 `modelChain`（= `modelChainOf(model, fallbackModels)`，去重、顺序即切换顺序），
    该校验改为遍历它、**缺价的全部点名**。`withModelFallback` 复用同一个 `modelChainOf`——链的构造只有一处，
    否则「装配期校验一条链、运行期走另一条」时校验看着绿、账照样错。
  - **边界（如实记，仍开着的一半）**：`request-step` 的成本累计**行为不变**（无价就不计）。
    装配期只能校验**装配期可知**的模型——会话内 `/model` 切换到无价模型仍覆盖不到。
    但那**不是静默**：`pricing.ts` 的 `costForEvents` 把无价模型收进 `unpriced`，
    `daluo usage` 印「未定价 N 轮（模型名）」。所以「不设 `maxCost` ⇒ 不拒跑」是有意的：
    账上看得见，就不必拦一次能算清 90% 的跑。
  - **判据**（`budget-cost.test.ts` **+6，共 12 条**；该文件基线 6 条）。端到端 3 条：★ `maxCost` + fallback
    无价 ⇒ 装配期抛且**点名 `备`**、一次请求都不发（`fetchMock` 零调用）；★ 同一条链不设 `maxCost` ⇒ 放行
    且账照算（正控，防「无脑拒绝」）；★ 链全有价 ⇒ 放行 + `modelChain` 去重（主模型重复出现在 fallback 里
    只算一次）。纯函数 3 条（`assertCostBudgetPriced`，端到端只撞到**一个**缺价模型，测不到「全部点名」）：
    ★ 链上缺多个 ⇒ 消息里**两个都在**、有价的**不点名**；★ 整张表没给 ⇒ 链上全部点名；★ 全有价 ⇒ 不抛。
  - **变异（3/3 真红）**：① 校验退回只看 `input.llm.model`（`[input.llm.model].filter(...)`）⇒ 端到端
    「fallback 无价」1 红；② `assertCostBudgetPriced` 里 `chain.filter` → `chain.slice(0, 1).filter`
    ⇒ **3 红**（端到端 + 两条纯函数）；③ `modelChainOf` 去掉去重 ⇒ `modelChain` 断言 1 红。
- **2026-10-23（`P1-50` 的「council 聚合预算」那半）：取证后不做。**
  - **条目要的第三层**：`P1-50` 原话是「council 一次 = N 席 × 多轮 LLM，无预算上限」。已落的是**两档**：
    ①**席位上限**（`TeamService.seatCapacity()` 作单一来源 + `council/limits.ts` 的 `resolveCouncilSeats`
    在**扇出之前** fail loud，见 `spec/council.md` 的席位数上限演进节）；②**每席自己的四维预算**
    （决策 5 的成员一档：`TeamConfig.memberBudget` 注入 peer run）。缺的是把两者**再乘一次**的总上限。
  - **量了它唯一的消费方**：85 份真会话日志（`.daluo/sessions/*.jsonl`）里 `convene_council` 的**真调用 0 次**。
    注意别被字面命中骗了 —— `convene_council` 出现在 **44 份**日志里，但那 44 处**全部落在 `prompt/system` 事件**
    （工具定义文本），按事件 `type` 归类即可复算；议会没被真用过 ⇒ 它的总预算没有现场。
  - **方向性：聚合上限的信息量低于它的形状**。每席已在 `memberBudget` 之下（`maxTurns`/`maxTokens`/`maxCost`/
    `maxDurationMs`），N 席最坏花费 = **N × 单席上限**，是装配期就能算出的数；再压一层只是把「谁被截」
    从「某一席超预算」改写成「议会中途停」，而后者更难解释（裁决要**法定人数**，中途停等于白烧前面几席）。
    真嫌贵时更靠得住的旋钮是 `maxRounds: 1`（`G5-28` 的单轮档，`council_compile_plan` 缺省就是 1）。
  - **重估条件（机械）**：日志里出现**真**议会调用（判据：`convene_council` 出现在 `prompt/system` **之外**的事件里），
    且其中至少一次被嫌贵/慢 ⇒ 那时先看单轮档够不够，再谈聚合上限。
