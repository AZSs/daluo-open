# 定价表与跨会话成本（`daluo usage` 的「费用」）

> 状态：**accepted（2026-10-13 落地）**。来源：`TODO.md` 的 `G8-30`（`G8-26` 拆出的成本半边）+ 上游 sirius
> `cache/usage-aggregator.ts:239/372`（跨会话用量 / 成本聚合 + 定价解析）；前提裁定见 `spec/budget.md:151`。

## Problem Statement

`daluo usage` 只报 token（`sumUsage` / 缓存诊断 / 当前压力），**没有钱**。上游天枢有 `usage-aggregator`
（跨会话用量 + 成本聚合 + 定价解析）；我们此前把它写在 Out of Scope，理由是「daluo 的 LLM 层不记账价格
（无定价表）—— 要做得先引入**模型定价配置**」（`spec/budget.md:151`）。本片就是那件事。

动手前先勘察出一条**前置链**（这就是它没被一次做完的原因）：

1. **日志里没有「这条回答是哪个模型产的」** —— 模型身份只有 `session/model-changed`，而它只在**显式切换**
   时写（`server.ts:1868` 是唯一写入点）⇒ 没切过的会话推不出单价，成本只能算错。
   **已由 `G8-30` 第 1 段补齐**（`message/assistant.model`，见 `spec/session-model.md` 演进节）。
2. **定价表来源** = **用户配置**（不是内置表）。
3. **聚合** = `daluo usage` 出成本列 + 跨会话费用合计。

## Solution

### 决策 1：定价表来自**用户配置**，不内置

落 `<configHome>/settings.json`（与主题 / 模型默认同一份偏好文件，`spec/settings.md` 决策 1）：

    {"values": {
      "pricing.currency": "USD",
      "pricing.models": {
        "deepseek-v4-flash": {"promptPerMillion": 0.5, "completionPerMillion": 1.5, "cachedPromptPerMillion": 0.05}
      }
    }}

- **为什么不是内置表**：价格随 provider / 地区 / 折扣变，**内置即过期**；且本仓同一份裁定是
  「没有消费方不铺空壳」（`spec/budget.md:151`）。
- **单位**：每百万 token。`pricing.currency` 只是**原样回显**的货币代码，**不做任何换算**
  （换算要汇率源，是另一件事，见 Out of Scope）。
- `cachedPromptPerMillion` **可选**；缺省 ⇒ **与 `promptPerMillion` 同价**（不假设折扣：宁可算高，不凭空算低）。
- 坏值 **fail loud**（`pricingTableFrom` 抛）——静默吞掉一个 typo，成本会算错得无声无息。

### 决策 2：成本口径（三条，都对着既有纪律）

| 口径 | 规则 | 为什么 |
|---|---|---|
| 缓存命中 | 命中部分（`cachedTokens`）按命中价；其余（`promptTokens − cachedTokens`）按输入价 | OpenAI 兼容语义里 `cached_tokens` 是 `prompt_tokens` 的**子集**；整段按输入价会高估 |
| 思维链 | `reasoningTokens` **不单独计价**（已含在 `completionTokens` 里） | 同上是子集；单独计价就是重复收 |
| 缺账 | 无 usage 的轮**不计价**；无定价的模型进 `unpriced`、**不进合计** | 与 `G8-04` 缓存观测「缺账不当 0」同一条 |

防御一条：provider 若报出 `cachedTokens > promptTokens`（不一致），按 `promptTokens` 封顶，不凭空多收。

### 决策 3：模型归属 = `message/assistant.model` 优先，回落到 `session/model-changed`

- **新日志**：`event.model`（第 1 段落的盘，含 `before/request` 决策点改写）——**精确到轮**。
- **老日志**（没有该字段）：回落到**它之前最后一条** `session/model-changed`（`spec/session-model.md` 决策 1 的派生规则）。
- 两者都没有 ⇒ 进 `unpriced` 的**未知身份档**（如实出现，不假装它是某个模型）。

### 决策 4：没配定价 ⇒ **整块不出现**（不是显示 0）

`usageForLog` / `usageForDir` 拿到 `undefined` 定价表时**不产生 cost**，`renderUsage` 一行都不打。
配了才多出：

    费用 1.64 USD（m-1 1.64） · 未定价 1 轮（贵模型）
    合计：… tokens  费用合计 1.64 USD（另有 1 轮未定价未计入）

**「未定价 N 轮（型号…）」必须可见**：否则「合计」少算了什么，使用者看不出来。

**2026-10-23 补两处（`0` 不许顶替「不知道」）**：

| 现场 | 规则 | 为什么 |
|---|---|---|
| 一行价都折不出来（整份会话都未定价） | 印 `费用 无法折算（N 轮全部未定价：<模型名 / 模型未记录>）`，**不印 `费用 0 USD`** | `0` 的语义是「花了 0」；这里是「折算不出来」。真实现场：只配了一个模型的定价时，老日志（没有 `model` 字段）整份都进 `unpriced`，旧输出每份都印 `费用 0 USD · 未定价 43 轮（未知模型）` |
| 跨会话「费用合计」 | 有价时补「（另有 N 轮未定价未计入）」；**整目录都未定价时印「无法折算」而不是 `0`** | 这行是大家唯一会引用的数 ⇒ 漏算了多少必须自己说出来（与 token 合计的「另有 N 轮无账未计入」同一句法，见 `spec/session-event.md` 演进「缺账不当 0」） |

模型身份缺失时的显示名从 `未知模型` 改成 **`模型未记录`**：前者像一个型号（读者会去找「哪个模型叫未知模型」），后者说的是事实。

### 决策 5：坏配置**降级 + 出声**，不阻断命令

`daluo usage` 是只读诊断命令（跑在凭证引导之前）。定价表坏 ⇒ stderr 一行原因、**跳过成本**、token 照报
（宁可不显示成本，也不显示算错的成本）。凭证链接口 `pricingFromSettings(settingsFile)` 因此**抛**，
降级留给调用方。

## Testing Decisions

- **纯函数**（`packages/core/test/session/pricing.test.ts`，8 条）：逐项计价（`0.6 / 0.04 / 1.0` 三笔可核）；
  没声明命中价 ⇒ 按输入价；无定价单列、不进合计；模型归属三条路径（`event.model` / 回落 / 未知）；
  没账不计价；配置没配 ⇒ `undefined`、坏值 ⇒ 抛。
- **消费方**（`packages/cli/test/usage-cost.test.ts`，7 条）：出费用行与跨会话费用合计；**没配 ⇒ 一处「费用」都没有**；
  无定价标「未定价」且不进合计；从设置装载（含坏值抛）；**全都未定价 ⇒ 说「无法折算」不印 `费用 0`**；
  **合计说出「另有 N 轮未定价未计入」**；**整目录未定价 ⇒ 合计不印 `0 USD`**。
- **真跑**（可复现）：临时 `XDG_CONFIG_HOME` 放好 `pricing.models` ⇒ `daluo usage` 真出 `费用 1.64 USD`；
  换空配置根 ⇒ **0 处「费用」**。

## Out of Scope（附理由）

1. **汇率换算 / 多币种混算**：`currency` 只回显；混币要一个汇率源，是另一件事。
2. ~~**预算门（花超就停）**~~ **已落（2026-10-13，`G7-31`，见 `spec/budget.md` 演进节）**：`RunBudget.maxCost`
   + `DALUO_SESSION_MAX_COST`；**设了上限却没有可用定价 ⇒ 装配期 fail loud**（否则成本恒 0、拦截永不触发）。
3. **内置价格表 / 自动拉价**：见决策 1（会过期，且要背「价格是谁维护的」这份责任）。
4. **按 provider / 时段 / 任务类型分解**：有真实诉求再加（现在加是空壳）。

## 演进

- **成本的活体可见面（2026-10-15，随 `spec/tui.md` 刀14）**：`RunOutput.cost = { total, currency }` —— 就是
  `budgetState.cost` / `costCurrency` 的对外读数（`runner.ts` 返回处透出，**没配定价 ⇒ 没有这个字段**，
  而不是 `{total: 0}`：口径同决策 2 的「缺账不当 0」与决策 4 的「没配就不出现」）。
  TUI 状态栏据此显示 `$0.0123`（`spec/tui.md` 刀14 判据③）。**壳不许自己再乘一遍**——那是第二份计价实现。

- **「费用 0」不许顶替「折算不出来」（2026-10-23，真日志取证）**。现场：`.daluo/sessions` 里 85 份会话，
  只配了一个模型的价 ⇒ 老日志（早于 `session/model-changed`，没有 `model` 字段）整份进 `unpriced`，
  旧输出给 5 份会话各印一行 `费用 0 USD · 未定价 43 轮（未知模型）`，末行还印 `费用合计 0 USD`；
  目录级真跑（`pricing.models` 配齐时）：`合计：1121/1163 轮有账 … 费用合计 257.658374 USD`
  —— **42 轮（3.6%）的花费不在这个数里，而屏幕上没有任何一个字说这件事**。
  - 修法（三处，都对着决策 2「缺账不当 0」）：`formatCost` 在 `byModel` 为空时说「无法折算 + 点名是谁」
    （`模型未记录` 而不是`未知模型`，后者看着像一个型号）；合计行补「另有 N 轮未定价未计入」；
    整目录未定价时合计印「无法折算」不印 `0 USD`。
  - **判据**（`usage-cost.test.ts` 3 条新，全在真实路径 `usageForLog`/`usageForDir`→`renderUsage`）：
    ①整份未定价 ⇒ 不匹配 `/费用 0(\.0+)? USD/` 且含「无法折算」+ 模型名；②一份有价一份无价 ⇒
    `费用合计 1 USD` 且含「另有 1 轮未定价」；③整目录无价 ⇒ 合计不匹配 `/0(\.0+)? USD/`。
  - **变异 2/2 真红**：①删 `byModel.length === 0` 的守卫 ⇒ ①红（`费用 0 USD（…）` 回来了）；
    ②删 `未定价轮` 累加 ⇒ ②③红。
  - **边界**：只修「怎么说」，不改计价；`unpriced` 的判定（无 `model` / `model` 无价）不动——
    「未定价」与「没配定价」仍是两件事（后者整块不出现，这是决策 4）。
