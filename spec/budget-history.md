# budget.md 的演进记录（2026-11 从 `spec/budget.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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


## 演进（2026-11-16，issue #46）：主会话**墙钟预算**——库里有，产品没走

**缺陷形态（两层，第二层是查的时候才发现的）**：

1. **`maxDurationMs` 有判定、无出口**：`budgetExceeded` 里 `budget-time` 那一支从加预算起就存在，
   `describeBudgetStop` 也会说「时长上限」，但 `DEFAULT_SESSION_BUDGET = { maxTurns: 200 }`，
   `sessionBudgetFromEnv` 只认轮次与成本 ⇒ **五个产品入口没有一个设过它**。
2. **serve 那一路连轮次旋钮都没生效**：载体 `chat-routes.ts` 取的是
   `opts.maxTurns ?? DEFAULT_SESSION_BUDGET.maxTurns`，而 `daluo serve` 从来没传过 `maxTurns`
   ⇒ `DALUO_SESSION_MAX_TURNS` 在 HTTP 入口**静默失效**（env 传进去了，全链没人读它）。
   这条与 issue 正文的观察同形（「产品五个入口都不传 maxDurationMs」），但更早一层。

**为什么这条特别贵**：工具密集的循环里「轮数」根本不 bind —— 真机实测一次任务 **109 次工具调用
只算 2 个 turn**，而外部平台给的墙钟是 1800s。于是唯一的约束是外部超时：**被 SIGKILL 时产品没有
任何机会收尾**（不落「本次因预算停止」的事件、不给结论文本、日志里也没有 stopReason），
评测侧只看到 `exit=null`，把「预算不够」记成「模型不会做」。

**落法**：

- **一个旋钮**：`DALUO_SESSION_MAX_MINUTES`（正整数分钟，内部换 ms），接入 `sessionBudgetFromEnv`，
  与 `DALUO_SESSION_MAX_TURNS` / `DALUO_SESSION_MAX_COST` 同口径（**坏值 fail loud**：静默兜底会让
  「我明明设了 5 分钟」变成查不出的悬案）。
- **缺省仍不设**：`DEFAULT_SESSION_BUDGET` 一个字没改 —— 改缺省等于改所有既有用户的行为，而
  「跑多久算太久」是部署方的事（评测平台有 30 分钟墙、本机交互可能希望更松）。既有判据
  `sessionBudgetFromEnv({})` 仍逐字等于 `{ maxTurns: 200 }`，正好当「缺省不带时长」的守门。
- **停的语义复用既有那一套**：`budget-guard` 在 step 边界检查（工具批次之后也会过），命中即
  `next: 'end'` + `state.stop = 'budget-time'` → runner 的 `stopReason` / `describeBudgetStop` /
  `--output-format json` 的 `subtype`+`stop_reason` / 退出码（`STOP_REASON_EXIT_CODES` 早已是穷尽表）
  全部**已就位**。所以这一刀主要不是写新机制，而是**把已有的那半接上产品**。
- **载体补 env 解析**：`chat-routes.ts` 改成
  `opts.budget ?? { ...sessionBudgetFromEnv(opts.env ?? process.env), ...(opts.maxTurns 显式给才覆盖) }`
  —— 三档优先级（嵌入方整份预算 > 单维 `maxTurns`（更早的对外入口，保留兼容）> env > 缺省）。
  这样任何宿主传进来的 `opts.env` 都与 CLI 同一份解析，`daluo serve` 不必再单独传一份（少一处双份真相）。

**判据（4 + 1 + 3 + 3 条，变异 1 真红）**：

- `core/test/agent/budget.test.ts`：`DALUO_SESSION_MAX_MINUTES` 覆盖（1/30 分钟 → 60_000/1_800_000，
  与另两个旋钮共存互不吃掉）· 坏值 `0 / -1 / abc / 1.5 / 30m / 空格` 逐个 fail loud（空串 = 没设）·
  **`maxDurationMs: 0` 端到端真停**：真 `AgentRunner` + 会打转的 mock，`stopReason === 'budget-time'`、
  `reply` 含「时长上限」与 `maxDurationMs=0`、日志里 `message/assistant` **0 条**（一次请求都不发）。
- `cli/test/output.test.ts`：`budget-time` 在结构化输出里**可区分**（subtype/stop_reason 同值、
  `is_error=true`），且退出码**与 `budget-turns` 不同**（防「两个预算档在脚本眼里等价」）。
- `cli/test/serve.test.ts`：真起服务 + 打转 mock，`DALUO_SESSION_MAX_TURNS=1` ⇒ **只请求 1 次**；
  阴性对照「不设 ⇒ 4 次」（跑到 mock 自己收手）；`DALUO_SESSION_MAX_MINUTES=1` 同样解析通过。
  读数只数**带工具定义的请求**——同一份 llm 也会被自动标题之类的旁路调用，混着数会多 1
  （第一版就是这么假红的，记在此）。
- `cli/test/entry-wiring.test.ts`：五入口结构门（`sessionBudgetFromEnv|setupSession`）+
  `setupSession` 里 `budget: sessionBudgetFromEnv(` + 载体的三档优先级各在。

**变异**：把 `chat-routes.ts` 退回 `{ maxTurns: opts.maxTurns ?? 200 }` ⇒ serve 那条真红
（期望 1 得 4），还原后绿。

## 演进（2026-11-16，issue #47）：墙钟是**回合边界**判据，不是精确闹钟

**怎么发现的**：外部评测平台在验收 #46 时把 `DALUO_SESSION_MAX_MINUTES` 设成 25 分钟（1500s）、平台
硬超时 1800s，产品**确实优雅停了**（`budget-time`、退出码 1、补丁完整、`resolved=true`），但**实际跑了
1717.5s** —— 超上限 217.5s（+14.5%），那段时间正卡在两条 `timeout 120` / `timeout 150` 的 bash 上。

**这不是缺陷，是我们没写清的语义**：检查点在 `budget-guard`（发下一轮请求**之前**），`tool-dispatch`
回归它是唯一的重入点。请求已发出、工具已开跑 ⇒ 本回合内没有检查点。中途打断工具会让「改了一半的文件」
处于不一致状态，与「被 kill 时保住补丁」直接冲突 —— 所以取舍是**必然晚一点，但不破坏工作区**。

**贵在哪**：平台若把 `timeoutSec` 设成「等于产品预算」，等值必然 SIGKILL ⇒ #46 的全部收益作废
（又是 `exit=null`，评测侧仍把「预算」记成「能力」）。反过来设得过松，`budget-time` 又永远等不到。
这次躲过去（25 分钟 vs 30 分钟硬超时）**有运气成分**，所以要把经验值写进文档而不是留在某个人的脑子里。

**落法（文档为主，加一个可观测字段）**：

- `spec/budget.md` 新增**决策 8**：写明事实（回合边界）、实测表、给装配方的硬要求（**不得等值，
  留 20–30%**）、以及「明确不做工具层二次判预算（issue 建议 3）」的理由。
- `RunBudget.maxDurationMs` / `budgetExceeded` 的 JSDoc 各自补一句「判定在回合边界」并指向决策 8
  —— 读代码的人不看 spec，这两处是唯一会被翻到的地方。
- 结构化输出新增 `budget_ms`（`RunOutput.budgetMs` → `result.budget_ms`，**没设就不出现**）：
  宿主拿 `duration_ms - budget_ms` 直接算超出量，不必自己记账，也不必猜我们内部设了多少。
  两者零点不同（`duration_ms` 含装配），差额秒级，已在决策 8 里如实标注。

**判据**：`result.budget_ms` 等于生效上限 / 没设则字段**不存在**（不是 0、不是 null）——两档都要断，
只断「有」会让「恒写 0」也绿。

**不做**：工具执行层再判一次预算（建议 3）。它与「不打断工具」这条口径直接冲突，要先改口径再谈判据。

