# Token 计量（token-meter）

> 状态：**accepted**。参考实读：**deepseek-harness** 的 `@deepseek-ai/dsh-token-meter`
> （`packages/llm/token-meter/src/`；文档 `docs/subsystems/token-meter.zh.md`）。
>
> **本片合并三条同源条目**（2026-09-29 勘察实测）：`G7-20`（重放感知的 token 计量与计价服务）、
> `G1-50`（重放感知的 token/上下文压力服务，anchored baseline 同路由重新计价）、
> `P1-28`（token 计量/计价服务 + tokenizer 或 charsPerToken 声明）——三条共享同一「锚定重放」思想、
> 同一来源 `F§2B7`，在 `TODO.md` 里**记了三遍**。本片一次收口，三处标记同批处理。

## Problem Statement

现状实测（2026-09-29，命令与结论都是当场跑出来的）：

| 缺 | 实测 | 后果 |
|---|---|---|
| **没有单一快照** | 「锚定重放」的四个原语散在四处：`session/context-budget.ts:162` `contextAnchorTokens`（锚点）、`:193` `measureContextTokens`（重算 + 来源分级）、`session/usage.ts:26` `sumUsage`（累计）、`session/token-estimator.ts` `TokenEstimator`（EMA 自校准比值） | 「这一轮要发多少 token」**没有一处能一次答完**；每个消费方各挑一块，口径彼此不可比 |
| 锚定重算**只服务压缩判定** | `measureContextTokens` 的唯一调用点是 `agent/request-step.ts:313`（压缩循环内） | UI 的上下文 chip（`spec/web-ui.md` 决策 48）拿不到它 ⇒ 只能吃 SSE 事件里的 `usage.promptTokens` ⇒ **没有 usage 的轮次整枚不画** |
| 没有「当前压力」口径 | `sumUsage` 是**累计**（所有请求之和，`usage.ts:38`）；`measureContextTokens` 判的是**历史**（`slice(1)`，`context-budget.ts:202`——不含静态 system 与工具定义） | 「窗口现在占用了多少」这个数**没有产出者**：chip 只好拿「最近一次请求的 promptTokens」当分子——那是**当时**的，不是**现在**的（压缩/追加之后它就旧了） |
| 没有有符号的增量 | `ContextAccount.anchor.deltaTokens`（`context-budget.ts:139`）只算锚点**之后**那段（非负） | 「比上一轮账大了多少」要自己减；「**缩了**多少」干脆表达不出来 |
| 密度声明无处可写 | `charsPerToken` / `tokenizer` 全仓 **0 命中**；只有 `context-budget.ts:22` 的 `chars/4` 固定近似 + `TokenEstimator` 的 EMA 自校准 | 中文密集模型的客户只能说「4 字符/token」这一个数；要修正得等 EMA 收敛——而**冷启动那几轮正是压缩阈值最容易踩偏的时候** |
| 没有 `logRevision` | 事件有 `seq`（`session/event/schema.ts:10`），但没有「这份派生读了多少条」的对外读数 | 快照与日志的对齐关系不可见（诊断时对不上账） |

## 参考语义（上游逐条实读）

`@deepseek-ai/dsh-token-meter`（`~/Documents/myproject/deepseek-harness`）：

| 上游 | 出处 | daluo 对齐 |
|---|---|---|
| `TokenMeasurement`：`logRevision` / `baseline` / `surfaceDeltaTokens` / `totalTokens` / `surfaceTokens` / `nodes` | `packages/llm/token-meter/src/types.ts:22-35` | 取前五个；`nodes` 不取（`§边界 3`） |
| `TokenMeasurementBaseline` **三态**：`none`（`tokens: 0`）/ `estimated` / `usage`（带 `usage` 明细） | 同上 `:16-19` | 取**两态** `usage` / `estimated`（`§边界 1`） |
| `surfaceDeltaTokens` = "**Signed** repricing of current surface content relative to the baseline anchor" | 同上 `:27-28` | **照收**，类型有符号（`§边界 2`） |
| `totalTokens` = "**Non-negative** current request-and-response pressure" | 同上 `:29-30` | 照收（非负） |
| `surfaceTokens` = "Total route-priced request tokens across the current surface; **equals the sum of the node prices**" | 同上 `:31-32` | 照收语义；daluo 无节点表，实现是逐条消息估的和（`§边界 3`） |
| `logRevision` = "Number of durable events **consumed**" | 同上 `:23-24` | 照收（`§边界 4`） |
| `baseline.kind === 'usage'` 的成立条件：**同一规范请求 envelope** 且「总量**不低于**其完整路由定价锚点」（保守：取大的） | 文档 `docs/subsystems/token-meter.zh.md:29` | daluo 的对应前提是「**只追加**」（`request-invariant.ts` 钉着）+ 锚点晚于最后一次压缩（`§边界 5`） |
| 固定密度启发式 `CHARS_PER_TOKEN = 4`、`ROLE_OVERHEAD = 4`、`BLOCK_OVERHEAD = 4` | `src/estimate.ts:13,16,19` | daluo 已有 `chars/4`（`context-budget.ts:22`）；本片把它变成**可声明**的（`§Solution 4`） |
| `estimateMessage(message)` / `estimateToolsTokens(header)` | `src/estimate.ts:91` / `:102` | daluo 的对应物是 `context-budget.ts:26` `chatMessageChars`（已含 `tool_calls.arguments` 与工具结果）+ `:18` `IMAGE_PART_CHAR_COST` |
| `measure(session, requestHeader?)`：每次克隆节点，**O(surface)** | 文档 `:85-92` | daluo 是 `reduce` 全量（无 O(1) 投影折叠协议）——**这也是不取 `nodes` 的正面理由**（`§边界 3`） |

## Solution

### 1. 单一快照：`TokenMeasurement`（`session/token-meter.ts`）

```ts
export interface TokenMeasurementBaseline {
  /** `usage` = 有可复用的 provider 实测锚点；`estimated` = 服务自行估算（含「还没有过请求」）。 */
  kind: 'usage' | 'estimated'
  /** 锚点值（`kind === 'usage'` 时是实测、否则是估算），**已是「表层」口径**（见 3）。 */
  tokens: number
}

export interface TokenMeasurement {
  /** 生成这份快照时**消费的持久事件数**（= 重放到的尾部）。 */
  logRevision: number
  baseline: TokenMeasurementBaseline
  /** **有符号**：当前表层估算 − 锚点时刻的表层估算。正 = 涨，负 = 缩。 */
  surfaceDeltaTokens: number
  /** 当前**请求总压力**（含静态 system 与工具定义）——「这一轮真要发出去多少」。 */
  totalTokens: number
  /** 当前**表层**估算（逐条消息之和，**不含**静态开销）——与压缩阈值同口径。 */
  surfaceTokens: number
}

export function measureTokens(input: {
  events: readonly SessionEvent[]
  messages: readonly ChatMessage[]
  /** 静态 system + 工具定义 JSON 的字符数（`request-step.ts:312` 同款算法）。 */
  overheadChars: number
  /** 字符→token 估算（`TokenEstimator.estimateChars` 或 `estimateChars`）。 */
  estimateChars: (chars: number) => number
}): TokenMeasurement
```

**实现是「接线」不是重造**：锚定重算**委托**给既有的 `measureContextTokens`（`:193`），
本模块只补它没给的三样（`logRevision` / 有符号 `surfaceDeltaTokens` / 表层 `surfaceTokens`）。
口径推导（全部可由上面几个既有原语算出，不引第二套真相）：

```
overheadTokens     = estimateChars(overheadChars)
surfaceTokens      = estimateChars(Σ chatMessageChars(messages.slice(1)))   // 表层 = 会话历史（与压缩阈值同口径，见 §边界 9）
账                 = measureContextTokens({ messages, lastPromptTokens?, overheadChars, estimateChars })
有锚点（账.source === 'provider-anchored'）时：
  锚点面价          = 账.anchor.promptTokens − 账.anchor.overheadTokens    // 实测锚点扣掉静态开销 = 锚点时刻的表层
  surfaceDeltaTokens = surfaceTokens − 锚点面价                            // ★ 有符号
  totalTokens        = 账.tokens + overheadTokens                          // ★ 实测锚点 + 增量（保留实测精度）
  baseline           = { kind: 'usage', tokens: 锚点面价 }
无锚点（账.source === 'estimate'）时：
  surfaceDeltaTokens = 0                                                   // 相对自己的估算没有变化
  totalTokens        = surfaceTokens + overheadTokens
  baseline           = { kind: 'estimated', tokens: surfaceTokens + overheadTokens }
logRevision        = events.length                                         // 消费的事件数
```

> **为什么 `totalTokens` 要「+ overheadTokens」而 `surfaceTokens` 不加**：`measureContextTokens` 的 `tokens`
> 是**历史**口径（`slice(1)` 排掉首条 system，见 `:202`）——它是压缩阈值要的那个数（**只判会话历史**）。
> 而「窗口占用」必须含静态 system 与工具定义。**同一个 `overheadChars` 输入，两种用途各取所需**：
> `surfaceTokens` 与压缩阈值可比，`totalTokens` 与窗口可比。两者都不是对方的重算。

**读侧重构：`measureSessionTokens(events, estimateChars)`** —— 活会话里 messages 在装配处现成，但两个消费方
（`GET /tokens` / `daluo usage`）都只拿到日志。这个薄壳做三件事：`foldSession` → `foldToLlmMessages` 得到历史；
从**最近一条 `prompt/system` 事件**取 system 正文（那是「真发出去的那一份」的原文，不重算）；
**首条恒为 system**（老日志没有那条事件时用空串——`measureTokens` 的表层口径是 `slice(1)`，不守这个位置约定会
误排掉首条真实历史）。`overheadChars` 只含 system 正文：日志**不带工具定义全文**（只带工具名与指纹）⇒ 读侧扣
不掉那一块；影响只在 `baseline` / `surfaceDeltaTokens`（`totalTokens` 里开销进出相消）。

### 2. 两个真消费方

**① `GET /tokens?session=<名>`（新端点，`packages/server/src/server.ts`）**

返回 `{ ...TokenMeasurement }`（平铺，与 `/provider` 给分母对称）。取不到会话文件 ⇒ 404（同 `/trajectory` 的快照读口径）。
`auth: 'any'`（同 `/trajectory`）。**读侧用仓库缺省密度估算**（`estimateTokens`，4 字符/token）：声明的
`charsPerToken` 接的是会话内的 `TokenEstimator`（压缩阈值那条路），读侧没有活会话的 EMA 自校准状态——
两处口径不同但不冲突，读侧的数带「估算」标签（见 §边界 10）。

> **为什么不塞进 `/trajectory` 的响应**：`buildTrajectory`（`session/trajectory.ts:141`）是**纯函数**、职责是
> 「事件 → 轨迹格」；塞快照要给它注入 `estimateChars` ⇒ 污染一个与 token 无关的纯函数。
> **为什么不塞进 SSE 事件流**：那会改**事件契约**（`session-event.md`），而本快照是**派生视图**，
> 不是「发生了一件事」。

> **路由计数闸**：新增端点要同步 `routes.test.ts` / `auth.test.ts` / `skills-portability.test.ts`
> 三处计数（本仓既定的自家闸，见 skill 第 6 条）。

**② UI 上下文 chip（`packages/server/src/ui/page.js`）——决策 48 的破坏性升级**

| 情形 | 现在（决策 48） | 本片 |
|---|---|---|
| 有 provider 实测 | 画 `上下文 46%`，title「最近一次请求的上下文 …」 | 画，title 标**实测** |
| 没有实测（新会话 / 未回 usage 的轮次） | **整枚不画** | **画**（吃快照的估算），title 标**估算**，文案加 `~` 前缀 |
| 分母（窗口）缺 | 整枚不画 | **不变**（分母仍取自 `GET /provider` 的声明；不猜） |

数据源合并（前端只有增量事件，算不了估算 ⇒ 估算一律来自服务端快照）：

```js
var ctxUsed = null   // SSE 里 ev.usage.promptTokens（实测，实时，优先）
var ctxSnap = null   // GET /tokens 的快照（含估算兜底与 baseline.kind）
// 分子 = ctxUsed ?? ctxSnap.totalTokens；来源 = ctxUsed !== null ? 'usage' : ctxSnap.baseline.kind
```

换会话时与 `loadContextWindow()` 一起取一次快照（`page.js:2771` 同处）。

### 3. `charsPerToken` 声明（`P1-28` 的明文要求）

照 `contextWindowTokens` 的**既有三级链**（本仓最熟的那条，不另立一套）：

| 级 | 字段 | 出处 |
|---|---|---|
| 每模型 | `models[].charsPerToken`（字符串） | `session/user-config.ts` 的 `ProviderModelEntry` |
| 提供方兜底 | `charsPerToken`（字符串） | 同上 `ProviderEntry` |
| env 兜底 | `DALUO_LLM_CHARS_PER_TOKEN` | `llm/env.ts` |
| env 每模型表 | `DALUO_LLM_CHARS_PER_TOKEN_MODELS=模型=值,…` | 同上（由 `packages/cli/src/user-config.ts` 从提供方条目**生成**，与 `DALUO_LLM_VISION_MODELS` 同款） |

**消费方（真接线，不是空壳）**：`llm/env.ts` 导出纯函数 `charsPerTokenOf(config)` ——
**模型级 > 提供方级 > 缺省 4**（与 `session/user-config.ts` 的 `windowTokensForModel` 同款查找规则；
两条链**故意长得一样**，因为它们是同一件事：客户在一个地方声明，系统在同一个地方找）。
接到三处 `new TokenEstimator(...)`：

- `cli/src/chat.ts:281` ⇒ `new TokenEstimator(1 / charsPerTokenOf(s.llmConfig))`（会话入口）
- `cli/src/tui/tui.ts:58` ⇒ 同上（TUI 入口）
- `core/src/agent/runner.ts:932` ⇒ **不改**：那是「嵌入方没传时的兜底」（`input.tokenEstimator ?? new TokenEstimator()`），
  保持仓库缺省密度——**库层不该替嵌入方读产品配置**。CLI 两入口自己造 `TokenEstimator` 并经
  `RunInput.tokenEstimator` 传进去（那接缝本来就在，`runner.ts:258`）。

配置进 CLI 的通道：`SessionSetup.llmConfig`（`cli-shared.ts`）——`setupSession` 内部已 `loadLlmConfig`，
多暴露一份比给 `LlmClient` 加 getter 便宜（见下）。

（`TokenEstimator` 的构造参数就是 `tokens/char` 比值，`token-estimator.ts:15`；`charsPerToken = 4` ⇒ 比值 `0.25`
= 既有缺省，**声明缺省时行为逐字不变**。）

**非法值 fail loud**：env 面走 zod 区间（`> 0` 且 `≤ 64`）直接拒；配置面照 `contextWindowTokens` 的既有
宽松路径（非有限数/非正 ⇒ 不采用该级，回落下一级）。

### 4. 人话格式化：`formatTokenMeasurement`

`cache-observability.ts` 的 `formatCacheDiagnostics` 同款薄壳——`daluo usage` 直接贴一行。
**读侧原语是纯函数，格式化是薄壳**（CLI 判据不依赖被 runner 接管的 stdout）。

`daluo usage`（`packages/cli/src/usage.ts`）每份报告多一行「当前压力」：
来源（实测/估算）· 当前压力 · 表层 · 与锚点的差额（带符号）· 读了多少条事件。

## 边界

1. **`baseline.kind` 取两态（`usage` / `estimated`），不做上游的 `none`**。上游 `none`（`tokens: 0`）表达
   「完全没有锚点、也没有估算」；daluo 的空会话是「0 条消息 ⇒ 估算 0」，**没有第三种现象**——
   加一个恒不出现的取值就是空壳。**重启条件**：出现「估算本身不可用」的路径时再补。
2. **`surfaceDeltaTokens` 类型有符号，但当前实现里锚点有效时它非负**——因为 daluo 的锚点前提是
   **只追加**（`request-invariant.ts` 逐条比对重建结果；压缩会**作废锚点**，见 `context-budget.ts:162-172`）。
   上游确实有「锚点有效而表层收缩」的路径（替换节点的 seq 可高于其后节点），daluo 的投影没有那套协议。
   **仍按有符号收**：一旦将来出现那条路径，非负口径会**把缩减说成增长**（撒谎）。判据用真输入钉住
   「能表达负值」这一格（输入构造出让 `surfaceTokens < 锚点面价` 的投影）。
3. **不取 `nodes[]` / `heuristicTokens`**。上游有它是因为投影是 **O(1) 折叠**：替换节点要按
   `heuristicTokens`（与路由无关的固定启发式）定价，好让折叠与自己的 append 保持一致（"shadow-price protocol"，
   `types.ts:48-52`）。daluo 的投影是 **`reduce` 全量重算**（`context-budget.ts:202`），**没有那套协议**
   ⇒ 没有消费方。照搬会得到一个「算了没人看」的数组。
4. **`logRevision` = `events.length`**（消费的事件数，对齐上游注释的第一句 "Number of durable events consumed"）。
   上游同一行的第二句「equal to the next unread event seq」是它的 offset 语义（从 0 起）——
   **两处差 1，取第一句**，别让两个口径打架。
5. **锚点的前提（承自 `G1-26`，本片不重定义）**：① 锚点晚于最后一次 `compaction/summary`
   （压缩改写历史头）；② 提示**只追加**构造。**坏锚点宁可不用**：算不出（找不到归属的 assistant、
   锚点比开销还小）⇒ 回落 `estimated`（同 `context-budget.ts:190-191` 的既有取舍）。
   **不新加锚点有效性判据**——那是 `G1-26` 的地盘，改了会动它的判据面。
6. **`charsPerToken` 的配置面比 `contextWindowTokens` 宽一档（提供方级也收数字）**。`contextWindowTokens`
   在**模型级**收数字（`normalizeProviderModels` 有 `String(...)`），但在**提供方级**只收字符串
   （`loadUserConfig` 写的是 `typeof p.contextWindowTokens === 'string'`）⇒ 手写 `config.json` 在那个位置填
   **数字**会被静默丢掉（决策 48 顺带记过这个弱点）。本片两个层级都用同一个归一化器，
   **数字与字符串都收**。**坏值仍然丢掉**（非有限 / 非正 / 超上限 64），那是噪声不是数据；
   env 面则 **fail loud**（zod 区间直接拒），与既有 env 键同规矩。
7. **不做成本（USD）计价**。`spec/budget.md` 的 Out of Scope 已写明「daluo 的 LLM 层不记账价格（无定价表）」；
   本片的「计价」是**上游语义的 token 计价**（表层按位置逐条估），**不是金钱**。金钱定价要另开一片（先引定价表配置）。
8. **不引入 tokenizer**。`P1-28` 明文是「tokenizer **或** charsPerToken 声明」——本片取后者（无依赖、可声明、
   与既有 `chars/4` 同源）。真 BPE 要引词表（体积 + 许可证），且 `spec/derived-index.md:93` 已裁定
   「daluo 若加索引，不要照搬 dsh 的 tokenizer 选择（它为英文 + 二字符 token 优化）」。
9. **`surfaceTokens` 取 `slice(1)` 口径（排掉首条 system），与上游的「system 也是 surface 的一个 node」不同**。
   上游 `estimate.ts:76` 的 `estimateSystemMessage` 把 system prompt 当 surface node 计价；daluo 没有那套
   envelope 结构，而本仓**已有**「历史 vs 静态开销」的分界（`context-budget.ts:202` 的 `slice(1)`）且压缩阈值
   正吃它。取同一口径有两个直接好处：① `surfaceTokens` 能与阈值直接比（「表层 58K / 阈值 95K」）；
   ② `totalTokens − surfaceTokens` 恰是**静态开销**（无锚点时严格相等，有锚点时是「开销 + 锚定偏差」）。
   **若取全量口径**，`surfaceTokens` 会与 `totalTokens` 高度重合（只差工具定义那一块），**两个字段就有一个是冗余的**。
10. **读侧快照用仓库缺省密度，不接 `charsPerToken` 声明**。密度声明接的是**会话内**的 `new TokenEstimator`
    （它调压缩阈值）；`GET /tokens` 与 `daluo usage` 是读侧，没有活会话的自校准状态，用固定 4 字符/token。
    两条口径**故意分开**：读侧的数标「估算」，会话内的阈值有自己的自校准。**重启条件**：读侧能知道「这个会话
    当时用的模型的声明密度」时（日志里有模型名，见 `session/model-changed`）再统一。

## Testing Decisions

- **纯函数判据（`packages/core/test/session/token-meter.test.ts`）**，全部喂**真输入**（真 `chatMessageChars`
  能吃的那种消息、真事件数组）：
  - ★ **锚点有效 ⇒ `baseline.kind === 'usage'` 且 `totalTokens` 用实测锚点**（不是估算）——
    把 `baseline.kind` 写死成 `'estimated'` 的变异必须红。
  - ★ **有符号**：构造 `surfaceTokens < 锚点面价` 的投影 ⇒ `surfaceDeltaTokens < 0`；
    构造「锚点之后追加」的投影 ⇒ `> 0`。**两格都要**（只测增长那一格 ⇒ 「`Math.max(0, …)`」的变异活得下来）。
  - ★ **无锚点 ⇒ `kind === 'estimated'` 且 `surfaceDeltaTokens === 0`**，`totalTokens = surfaceTokens + overheadTokens`。
  - ★ **`surfaceTokens` 与 `totalTokens` 的差恰是开销**（**无锚点**场景严格相等：
    `totalTokens − surfaceTokens === estimateChars(overheadChars)`），钉住「不是同一个数的两次抄写」。
    有锚点时这个差是「开销 + 锚定偏差」（实测锚定值 − 纯估算），**别把无锚点那条等式推广到有锚点**。
  - **`logRevision` = 事件条数**（含 `events: []` 的 0 格）。
  - **压缩后锚点作废**：`compaction/summary` 之后无新 usage ⇒ 回落 `estimated`（复用既有语义，只钉「快照跟着回落」）。
  - **纯函数性**：同一输入任意次调用深比较相等，且**不改动输入**（同 `buildTrajectory` 的承诺）。
- **`charsPerToken` 判据**（`llm/env.test.ts` + `cli/provider-models.test.ts`）：
  - env 三级链：每模型表 > provider 兜底 > 缺省 4（`DALUO_LLM_CHARS_PER_TOKEN` / `_MODELS`，坏表 fail loud）；
  - ★ 非法值（0 / 负 / 非数 / 超上限 64）**fail loud**（env 面 throw）；
  - ★ **缺省时 `charsPerTokenOf(config) === 4`**（既有行为逐字不变；`LlmClient` 不暴露 getter——见 §Solution 3）；
  - ★ 配置面 `normalizeCharsPerToken`：字符串与数字都收、坏值丢 undefined；`charsPerTokenForModel` 只认启用条目。
- **接线判据**：
  - `measureSessionTokens`：真事件（走 zod）重建 —— system 头取自 `prompt/system`、无该事件时首条仍是空
    system（`slice(1)` 不误排历史）、空会话全 0。
  - `GET /tokens` 两态（有锚点 / 无锚点）+ 404（会话不存在）+ 401（无 cookie）。
  - UI：`ctxPercent` 纯函数沿用既有 7 组输入；新增「快照兜底」接线断言（`ctxUsed` 为空时吃 `ctxSnap`）、
    「来源标注」（title 分实测/估算两态）、「文案 `~` 前缀只在估算时出现」。
  - `daluo usage`：每份报告多一行「当前压力」，含来源与带符号差额。

## Out of Scope

- **成本（USD）价目表**（同 `spec/budget.md` 的既有裁定）：要做得先引模型定价配置。
- **tokenizer 词表**（见 `§边界 8`）。
- **`G7-19` 模型能力卡**：`charsPerToken` 是「客户声明的密度」，不是「能力推导」；能力卡落地后若它也想声明密度，
  复用本片这条链（三级查找已在 `user-config.ts`）。
- **`G7-11` conformance scorecard**：那是多提供商行为对齐评分，与 token 计量无关。
- **上游的 `nodes[]` / O(1) 折叠影子定价**（见 `§边界 3`）。
- **历史事件的批量重算工具**（把旧会话全部补上快照）：`daluo usage` 是即时重算，不留快照（同 `sumUsage` 的口径）。

## 演进

- **落地（2026-09-29）**：`9b71417`。**合并片** —— 同笔收口 `G1-50`（重放感知的 token / 上下文压力服务）
  与 `P1-28`（token 计量/计价 + `charsPerToken` 声明）：三条在 `TODO.md` 里是**同一件事的三条记录**
  （同一来源 `F§2B7`），本片只造**一份**实现。性质是**接线与定消费方** —— 锚定重放的两半此前已存在于
  `context-budget.ts:162`（来源分级锚点）与 `usage.ts`（`sumUsage` 累计），缺的是 ①单一快照
  ②「当前压力」口径 ③ UI 可见。
- **判据**：core `session/token-meter.test.ts` **19 条**（15 纯函数 + 4 读侧重构）、`llm/env.test.ts` **22 条**、
  `cli/test/provider-models.test.ts` **19 条**、server `test/token-meter.test.ts` **4 条**、
  `cli/test/usage.test.ts` **8 条**（5 → 8）；**变异 16 条全真红**（kill matrix + **0 号基线自检**，
  harness 与读数在 `.scratch/g7-20-2026-09-29/`）。
- **三处消费方接线**：`GET /tokens`（**排在校验表末尾** ⇒ `server.ts` 的 `file:line` 引用**零位移**）、
  `daluo usage` 的「当前压力」行、Web UI 上下文 chip（**分子优先实测、其次快照**，`~` 只在估算态）。
- ⚠️ **会话内 `npm run check` 的 9 条红已逐条定性**：7 条本机**嵌套 seatbelt** 环境项 + 1 条
  `server.test.ts` 的 **409→404 前置 race**（HEAD 基线同红同断言）+ 2 条负载/broker 项；同一工作树的
  独立全量 `npx vitest run` 为 `3581 passed | 7 skipped` / **0 failed**。

- **消费方修正（2026-10-19，`spec/tui.md` 刀50）**：TUI 状态栏的 `ctx` 一格长歪成 `318k/128k (249%)`
  ——它拿的是 `RunOutput.usage.promptTokens`，而那是 **`sumUsage`（本 run 所有请求的累加）**，
  不是「窗口现在占了多少」（正是上面 Problem Statement 里「没有产出者」那条的现场复发）。
  修法**不新增口径**：`run()` 现在把 `contextAnchorTokens(log.snapshot())` 作为 `contextTokens`
  透出去，消费方改吃它。「累计」与「水位」这两个数从此各有一个具名字段，不再靠调用方自觉。

---

# 演进（2026-10-22）：那一行读数在屏上说了两遍（`formatTokenMeasurement` 拆两半）

**现场（真 pty，118×37，`/cost` `/context` 两个面板都命中）**：

```
│   当前压力     当前压力 2429 tok（表层 481）· 来源 估算 · 读了 44 条事件        │
```

**根因不是排版而是「格式化函数的形状」**：`formatTokenMeasurement` 把标签（`当前压力 `）与正文拼成
一整行返回，而它有两个消费方——`daluo usage` 是**裸行**（前面没有 label，标签必须自带），TUI 的
`/cost` `/context` 是 `DialogItem` **表格行**（左列 `label` 已经写着「当前压力」）。两处都调同一版，
于是表格行里标签出现两次：一次在左列，一次在正文开头。这不是「谁忘了去掉」，是**一个函数承担了两种
版面职责**——只要它继续拼标签，任何新加的表格行消费方都会重犯。

**修法（`session/token-meter.ts`）**：拆成正文与带标签两半，**前缀只在一处拼**：

- `formatTokenMeasurementBody(m)` → `2429 tok（表层 481）· 来源 估算 · 读了 44 条事件`（无标签）；
- `formatTokenMeasurement(m)` → `` `当前压力 ${formatTokenMeasurementBody(m)}` ``（`daluo usage` 用）。

两个面板改吃正文版。判据钉的不是「两版文案现在恰好一样」，而是**同源**：`带标签 === '当前压力 ' + 正文`
且 `正文` 不自带标签（把前缀写进正文 ⇒ 红）。另一侧按**屏上那一行**（`label + describe`）数「当前压力」
出现次数 = 1——只看正文的话，把前缀挪回 label 一侧也照样绿。

**同一刀里的第二处（`/context` 的 note，`P1-29` 第二批留下的话）**：那句原本写

> 上面四项（阈值两笔扣减 / 保留条数 / 保留 token / 摘要来源）可在设置 `compaction.*` 里改…

两个毛病：①**数错了**——阈值那两笔扣减是**两个键**（`reserveOutputTokens` / `bufferTokens`），实际是
**五个键**，用户按「四项」去设置里找会以为漏了一个；②`compaction.*` 是通配，抄不进 `settings.json`。
改成从 `SETTING_COMPACTION_*` 常量拼出**五个真键名**，数量也由列表长度算（不手写）。判据拿
`设置项们`（`settings/settings-schema.ts` 的注册表）当尺子：多点名一个不存在的键 ⇒ 红，少点名一个真键
⇒ 红，数量写错 ⇒ 红。为此 `internal.ts` 多导出一个 `settings-schema.ts`（判据侧从内部门取注册表，
策展面不摊它）。

**顺带更正一句与实现不符的头注**：`usage-panel.ts` 原写「一轮都没跑过 ⇒ 不出现压力行（不写 0）」——
实现里只要那份快照读得出就会印，空会话的压力 = **静态 system + 工具定义的估算开销**（mock 这类没有
工具面的装配里恰好是 0）。「量到 0」与「没量到」在屏上是两句话：前者照印，后者整行不给（note 明说
「读不到」）。

**判据 3 条**（core 1 + cli 2，另加 1 条既有判据升级成注册表校准）、**变异 4/4 真红**：
①两个面板改回带标签版 ⇒ 1 红；②正文自己拼标签（消掉同源）⇒ 3 红；③键表少列 `keepTokens` ⇒ 1 红；
④键名手抄成 `compaction.llmSummaryV2` ⇒ 1 红。

---

# 演进（2026-10-14 第 107 批）：分项预算与前缀归因（`G1-36`/`G1-37`，只读核对）

两条都是「前缀里**哪一块**花了多少、超了**砍哪一块**」这一族（来源：spica `engine/prompt-budget.ts:9-11`、
Tianshu `prompt/prefix-budget.ts:1`）。本仓**不是没有**这两件事，而是**形状不同** —— 下面逐条写清
「已在的那一半」与「缺的那一半 + 触发条件」。

## `G1-36` 分项 prompt 预算 + 超限定向截断 —— 本仓有**两层硬上限**，缺的是「每分项配额」

| 层 | 本仓现状（证据） |
|---|---|
| 动态上下文块 | `agent/context-block.ts` 的 `MAX_CONTEXT_BLOCK_CHARS = 4000`：**每块独立**标记 + 超限截断并注明 `…[附加上下文已截断]`（不是静默截） |
| 工具结果 | `result-budget`（`G2-33`）：**统一字符预算** + 超限落盘换 `<persisted-output>` stub（绝对路径 + 头尾预览） |
| 整体阈值 | `contextThresholdTokens = (window − reserve) − buffer(13k)`：超了走**压缩**（那是**全局**动作） |

上游的形态是「先给每个分项配额（画像 1000 / 角色 2000 / 大纲 1500 / 检索 3000…），超了就**按优先级砍那一段**，
且**砍法各不相同**（超 1000 ⇒ 去掉最长的 personality 字段；超 3000 ⇒ 每段 800→500 字）」。本仓**没有**
「按分项（system / 工具 schema / 历史）各自配额」这一层 —— 今天只有整体阈值 + 逐块上限。
**触发条件**：真出现「某一分项单独把窗口吃掉、其余分项还有余量」的现场。第一步是**量**（`daluo usage` 的
`overheadChars` 只覆盖静态 system 正文，工具 schema 体量读侧扣不掉 —— 那是要补的第一格），再谈配额表；
在那之前加一张配额表就是**没有消费方的旋钮**。

### 实测结论（2026-10-23）：触发条件**不成立** ⇒ 不做，缺口性质从「做不完」改成「形态不对」

「量」那一格已于 2026-10-22 补上（`prompt/system.toolsChars` + `measureSessionTokens` 的分项 `overhead`，
屏上「静态开销」行同时印 system 正文与工具定义两半）。有了量就能实测那个触发条件，**实测把它否了**：

| 实测（本仓 78 份真会话，67 份有 usage） | 数 |
|---|---|
| promptTokens 峰值 | **874,235 tok**（469 轮的会话，1M 窗口模型） |
| 其次三档 | 113k / 112k / 107k |
| 静态开销上界（system 正文 7,855 字符 + 工具定义按屏上见过的 **41k 字符**取上界） | 48,855 字符 ≈ **24k tok** |
| 静态开销占峰值 prompt | **2.8%** |
| 静态开销占百 k 级 prompt | 21.5%（**上界**：41k 是全装配 + MCP 的形态，多数会话更小） |
| 静态开销占缺省 128k 窗口的压缩阈值（≈95k） | 26%（同上，上界） |

**为什么这不是「某一分项吃掉窗口」**：吃掉窗口的从来是**历史**（峰值会话里 97%+），而历史已有整体压缩；
静态那两半分项**不随会话增长**（一次性开销），26% 的上界在小窗口上确实不算小，但它**不可裁**——
砍掉工具定义 = 模型看不见那些工具 = 直接砍能力，这不是「按优先级砍一段」能做的事（上游砍的是画像 / 检索
这类**可裁内容**，本仓没有对应物）。

⇒ **正确形态是「按需装配」而不是「运行时配额截断」**：本仓已经有 capability 机制（`assembleSystemPrompt` 的
十几个 `has*` 开关、按在场工具渲染行为模块），要减静态开销就**少装**，而不是装了再砍。这条重估条件：
真出现「用户为压窗口而手工关 capability、但看不出关了省多少」的复盘 ⇒ 那时做的是**装配前的分项预估**
（复用同一个 `分项Of`），不是配额表。

## `G1-37` 前缀预算归因（brake/reference/tools/appendix 四类）—— 本仓有**两份投影**，切法不同

上游把前缀拆成四类做归因报告。本仓的归因是**两份**、按「**谁会变**」切：

- **账侧**（`session/token-meter.ts`）：`surfaceTokens` = 会话表层（`slice(1)`，与压缩阈值**同口径**）、
  `surfaceDeltaTokens` = 相对锚点的**有符号**差额、`overheadTokens` = 静态 system、`baseline` 说明这份账是
  **实测锚点**还是估算 ⇒ 分的是「静态开销 vs 会话表层 vs 相对锚点的增量」，**不是**上游那四类。
  如实记：读侧扣不掉工具定义那块（日志不带工具定义全文，只带工具名清单与指纹）。
- **断点侧**（`agent/cache-break.ts`）：`fingerprintPrompt` 把**每个工具**的 schema 拆**三段**
  （`name/entry:description:parameters`）⇒ 断裂时报的是「**哪个工具的哪一半**变了」（`描述哪半变了`），
  另有 `system` / `tools`（增删 + **顺序对调**）/ `model` / `history-rewritten` 逐条列出、不合并成一句「变了」。

判据在 `core/test/agent/cache-break.test.ts`（逐工具单指纹 / 点名字段与**哪半** / 顺序对调 / 未具名条目 /
增删 / 重写 / 切模型 / 多字段并报）+ `core/test/llm/cache-breakpoint.test.ts`（锚位只向前）。
**触发条件**：真出现「命中掉了、两份投影却指不出是哪一块的账」的现场（典型：动态附录体量暴涨却与 system
同档算进 `context/injected`）⇒ 那时按**实际量出来的那块**加一个归因格子，而不是照搬上游四类。

---

# 演进（2026-10-22）：静态开销有了分项（`P1-34` 的「先量」那一步，不是配额表）

**动因不是新功能，是一处口径不一致**：`measureTokens` 的入参说明写着「静态 system + 工具定义 JSON 的字符数」，
活路径（`request-step.ts`）也确实是那么算的；但**读侧**（`measureSessionTokens`，`daluo usage` / `/context` /
`GET /tokens` / eval 的提示规模上界都走它）只能拿到 `prompt/system.content` —— 日志里工具面只有**名字与指纹**，
没有体量。于是同一个词「静态开销」在两侧不等：活路径含工具面、读侧不含，而 `totalTokens` 在**估算**分支上
因此系统性偏低（少掉的正是前缀里最大的一块）。

修法分三步，**都不引入新口径**：

1. **写侧量**（`schema.ts` 的 `PromptSystemSchema.toolsChars`）：`request-step.ts` 本来就要 `JSON.stringify(tools)`
   算指纹，长度是白拿的；记进那条本来就在记的 `prompt/system` 事件（**只记字符数不记全文**，全文会让每个会话胖
   几 KB × N）。**可选字段** ⇒ 老日志零迁移；读到 `undefined` 就是「未记录」，不拿 0 冒充量到的 0。
   **与 `overheadChars` 共用同一个变量**（`工具面字符数`）：空工具面时请求里压根不发 `tools` 字段，那 2 个字符
   （`[]`）两侧都不该算——各写一遍 predicate，迟早在某一侧漂，而本刀治的就是这种漂。
2. **读侧一个来源**（`session/token-meter.ts` 的 `sessionOverhead`）：最近一条 `prompt/system` → `{systemChars, toolsChars}`；
   `measureSessionTokens` 的开销字符 = 两半之和，快照里带出 `overhead` 分项。**分项之和恒等于开销**
   （两处都从 `分项Of` 这一个私有函数派生，不是各算一遍）。
3. **屏上分项**（`tui/usage-panel.ts` 的「静态开销」行）：`1948 tok（= 压力 − 表层）· system 8.2k 字符 / 工具定义 41k 字符`。
   token 数**从账上取**（`totalTokens − surfaceTokens`），**不格式化**——它得能跟「当前压力」那行相减；
   字符数是日志里的精确值（`formatTokens` 只是好读）。老日志没有 `toolsChars` ⇒ 印「工具定义未记录」并在 note
   里说「压力因此偏低」，**不印 0**。

**这条只解决「量」，不碰配额**：`P1-34` 要的「按分项配额、超了只砍那一段」仍然没做（`G1-36` 的触发条件没变），
但它的前提——「说得清哪一块占了窗口」——现在成立了；`TODO.md` 的 `P1-34` 注里那句「工具 schema 体量读侧扣不掉」
是这句判据的旧账，已随本刀改掉。

**判据（6 条，期望值全部手算或取自独立来源，不从被测函数取）**：
- core：事件带 `toolsChars=800` + system 400 字符 ⇒ 开销 `est(1200)`，且 `totalTokens − surfaceTokens = est(1200)`；
- core：老日志没有 `toolsChars` ⇒ `overhead` 里**没有这个键**（`'toolsChars' in` 为假，不是 0）；
- core：多条 `prompt/system` 取**最近一条**（工具面换过 ⇒ 账跟最后那套，不累加）；
- core（**写侧**，2026-10-22 复核时补）：事件里的 `toolsChars` 与**真发出去的那个 HTTP body** 里工具定义的 JSON
  字符数逐数相等，且工具面变大时数值跟着变大。期望值取自 `client` 序列化后的 body（`system-prompt-record.test.ts`
  的 mock 量的），**不是** `request-step` 自己算的那个数——同源就判不出错，而记错了账只会在屏上悄悄偏低；
- cli：面板那行的 tok = `totalTokens − surfaceTokens`（构造 20_000 / 1_000 / 字符 49_200 —— 三个数**不成 4 倍关系**，
  这样「账上取」与「面板自己按缺省密度估」才分得开）；
- cli：缺 `toolsChars` ⇒ 明写「工具定义未记录」且不出现「工具定义 0」，note 说压力偏低。

**真 pty 判据**（`tui-interactive-e2e.test.ts` 刀25 那条，真跑两轮）：屏上读出 `静态开销 1948 tok（= 压力 − 表层）·
system … 字符 / 工具定义 … 字符`，且该 tok 数 == 压力行「总量 − 表层」；工具定义字符数 > 1000。

**变异 5/5 真红**：①写侧不记 `toolsChars` ⇒ e2e 读到「工具定义未记录」；②面板把开销改成自己按 4 字符/token 估
⇒ cli 单测 `12300 ≠ 19000`；③面板把缺值印 0 ⇒ cli 单测红；④`measureSessionTokens` 的开销不吃 `toolsChars`
⇒ core 单测的分项之和红（详见下条「如实记」的第二点，**e2e 抓不到这条**）；⑤写侧把字符数记成
`工具JSON.length + 1` ⇒ 写侧那条独立来源判据红（`expected 2375 to be 2374`）。

**两条如实记**：①`spec/session-event.md` 的事件表已同步这个字段（事件字段有登记表，漏写就是第二份口径）；
`schema.ts` 净增 2 行（字段 + 一行注）**超了自己 1192 行的 ceiling**，按棘轮规矩在 `scripts/source-budget.json`
显式入账 1192 → 1194（理由：字段只能写在事件 schema 这一处，写在别处就是第二份口径）。
**下游一处真实后果（如实记）**：eval 的「提示规模上限」三条基线整体上移（`978 / 1008 / 1194` →
`1926 / 1811 / 2051`，上界 1500 → 2100/2000/2250）。那条闸量的正是 `totalTokens`，而它现在含工具面——
**旧口径下「工具面悄悄变胖」根本拦不住**，所以这不是提示变胖，是闸的量程补齐了（`spec/eval-harness.md` 决策 3）。

②**e2e 分辨不出「账上取」与「按缺省密度 4 再估一遍」**——缺省密度正好是 4，两条路径同值；变异实测把面板改成
自估，e2e 照样绿，真正分辨它的是 cli 单测那份「不成 4 倍关系」的构造。判据写在哪一层，得跟它**真能分辨什么**对齐。
