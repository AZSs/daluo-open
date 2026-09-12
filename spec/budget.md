# 运行预算（budget）

> 状态：**accepted**。参考实读：**claudecode**（`tools/AgentTool/forkSubagent.ts`、`QueryEngine.ts`、`runAgent.ts`）、**sirius**（`packages/sdk/src/engine/agent.ts`）、**codex**（`ThreadGoal` 协议 schema）。三家的共同语义：**预算是「优雅停 + 可解释终止原因」，不是崩溃**。

## Problem Statement

成员/子代理跑的是**完整 LLM 会话**，此前**没有任何上限**。真实事故（2026-09-11 第 4 次组队重跑，非推演）：`daluo-auditor` 成员连续工作 **24 分钟、213 次工具调用**（read 36 / grep 27 / bash 37 / write 24 / edit 2），期间 Lead 全程阻塞。

已有的两道闸都**不解决**这个问题：

- `scheduler.MAX_STEPS = 1000`：**防死循环的兜底**（超了直接抛错）——语义是「坏了」，不是「够了」；213 次工具调用离 1000 步还远。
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

### 4. 计数来源：真实 usage，不估算

- `turns`：request step 进入时 `+1`（本轮即第 N 次 request）。
- `tokens`：request step 拿到 `response.usage` 后累计 `promptTokens + completionTokens`——**与 token 估算器同源**（`request-step.ts` 本就在读 usage 做校准），不额外发明估算。

### 5. 成员与子代理都套上

| 谁 | 预算来源 |
|---|---|
| 团队**成员**（peer） | `TeamConfig.memberBudget`（缺省 `{ maxTurns: 200 }`），经 `TeamService.memberBudget` 注入 peer run |
| **子代理**（subagent） | `DEFAULT_SUBAGENT_BUDGET = { maxTurns: 200 }`（`budget.ts`，直接对齐 claudecode） |
| Lead / 普通会话 | 不设（除非装配方显式传 `RunInput.budget`） |

装配接缝：`RunInput.budget`（单次 run）+ `RunInput.teamConfig`（覆盖团队配置，如调 `memberBudget`）。CLI 环境变量装配留待需要时加（TODO）。

**预算耗尽与任务回执的关系**：被预算截停的成员**没干完**，故其任务回执应报 `interrupted`（「被叫停」，spec/council.md 决策 13 的三态之一）——不是 `failed`（不是「干不成」），因此也**不触发** `reconvene` 复议（决策 14 只认 failed）。

## Out of Scope

- **成本（USD）预算**：claudecode 有 `maxBudgetUsd`，但 daluo 的 LLM 层不记账价格（无定价表）。要做得先引入模型定价配置——独立议题。
- **`taskBudget`（上下文预算）**：claudecode 的 `taskBudget{total}` 是按「上下文占用」扣减（每轮扣 `preCompactContext`），与 daluo 已有的 **compaction 预算**（`spec/compaction.md`）职责重叠——不重复引入。
- **按工具调用数计预算**：上游三家都按**轮**（一次 request 可含多个并行工具调用）——不另立维度。
- **CLI 环境变量装配**（如 `DALUO_MEMBER_MAX_TURNS`）：需要时再加，避免过早铺配置面。

## Testing 判据

- **纯逻辑**：三维度各自触发；未超不触发；无限额永不触发；多条同超取先序。
- **Step**：无预算直通 `request`；超限 → `end` + 置 `stop`；未超直通且不置 `stop`。
- **runner 集成（真循环 + mock LLM）**：`maxTurns: 2` → 真的只发 2 次 request（日志 assistant 轮数 = 2）、`stopReason = 'budget-turns'`、`reply` 含终止说明；**无预算时不被截断**（自然结束、无 `stopReason`）。
- **团队**：`memberBudget` 缺省 = `{ maxTurns: 200 }`；坏配置（0/负数/小数）构造时 fail loud；**E2E**：成员的 LLM 循环撞 `maxTurns` → `spawn_teammate` 回包（即成员产出）里能看到终止说明与限额。
