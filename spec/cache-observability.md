# 缓存观测诊断（G8-04）

> 状态：**accepted（已实现）**。
> 目标：把 prompt cache 从“一个百分比”变成**可诊断的长任务稳定性信号**。

## Problem Statement

此前已有三类观测，但分散且只报原始数字：

- `daluo usage`：`cache N (%)`
- Web 统计行：`缓存命中 N%`
- 预算撞线提示：`其中 X/Y 输入 token 命中前缀缓存`

它们能说明“命中了多少”，但回答不了：

1. **首冷该不该算**：第一个请求必然可能 0 命中；把它算进长会话稳态会低估稳定性。
2. **短前缀该不该信**：DeepSeek 缓存按约 512 token 块对齐；短 prompt 的 0% 命中可能是
   “未跨过对齐阈值”，不是上下文不稳定。
3. **缺账该不该当 0**：provider 没回 `cachedTokens` 时，把它当 0 会把命中率拉低；
   正确口径是**只统计有缓存账的请求**，并单独报缺账。
4. **异常时查什么**：上游口径给的是三件事——上下文是否频繁变化、提示结构是否稳定、任务是否被拆得过碎；
   此前没有出口把这组排查动作带给用户。

## Solution

`packages/core/src/session/cache-observability.ts`

```ts
cacheDiagnosticsForEvents(events): CacheDiagnostics
formatCacheDiagnostics(d): string
```

### 输入与真相

只读 `message/assistant.usage` 事件——**不落第二份快照**，每次 `daluo usage` 从日志重算。
这与 `sumUsage` 的口径一致：日志是事实，读侧是派生。

### 指标口径

| 指标 | 口径 |
|---|---|
| `usageRequests` | 有 usage 的 assistant 轮数 |
| `cacheObservations` | 其中 provider 明确回了 `cachedTokens` 的轮数 |
| `missingCacheObservations` | 有 usage 但没回 `cachedTokens` 的轮数 |
| `unattributedRequests` | 有 usage 但**无从归因**的轮数（`message/assistant.cacheUnattributed`，2026-10-23 增） |
| `coldExcluded` | 首个缓存账为 0 时视为冷启动，从稳态统计中排除 |
| `steadyObservations` | 稳态统计请求数（排除首冷） |
| `steadyPromptTokens` | 稳态请求的输入 token 合计 |
| `steadyCachedTokens` | 稳态请求的缓存命中 token 合计 |
| `averageSteadyPromptTokens` | 稳态平均输入 token |
| `hitRatePercent` | `steadyCachedTokens / steadyPromptTokens`（0–100，四舍五入）；**稳态不足 2 轮时不给**（见「最小样本量」） |
| `onlySampleRatePercent` | 稳态**只有一轮**时那一轮的命中率（0–100，2026-10-23 增）——它是**一次读数**，不是率 |

**关键口径**：

- 分母只用**有缓存账的稳态请求**，不把缺账摊成 0；
- 首请求 `cachedTokens === 0` 视为冷启动，排除出稳态；
- 没有任何缓存账时 `hitRatePercent === undefined`，不显示 0%。
- **「稳态」至少要 2 轮缓存账**（`MIN_STEADY_OBSERVATIONS`，2026-10-23）：一轮的比值不是率。
  只有一轮时给 `onlySampleRatePercent`（换个名字、换个位置），并且**不判 `low-hit-rate`** —— 见文末演进节。
- **「无从归因」与「缺缓存账」是两个数**（2026-10-23，`G1-04` 自审 M5）：`unattributedRequests` 数的是
  「账给了、但没有可比基线」（进程首轮 / 基线被 fan-out 挤掉 / 上一轮没回 `cachedTokens`）——
  它来自事件上的 `cacheUnattributed: true`，不是从 usage 推的。混进 `missingCacheObservations`
  会把用户指向 provider，而该查的是「这轮为什么没基线」（`spec/session-event.md` 同日演进节）。

### 异常判定

| finding | 条件 | 输出含义 |
|---|---|---|
| `no-cache-data` | provider 一轮都没回 `cachedTokens` | 无法判定命中率，不伪装 0% |
| `missing-cache-data` | 部分 usage 轮缺缓存账 | 报缺多少轮，不把它们摊进分母 |
| `cold-only` | 只有首冷请求有缓存账 | 不足以判稳态 |
| `insufficient-steady` | 稳态只有 **1** 轮缓存账 | 算不出稳态命中率（单轮的低命中常是「前缀刚建立」，不是故障） |
| `short-prefix` | 平均稳态输入 < 512 token | 低于缓存块对齐，命中率不可判 |
| `low-hit-rate` | 平均稳态输入 ≥ 512 **且稳态 ≥ 2 轮** 且稳态命中 < 50% | 缓存异常，需排查 |

512 来自 `spec/llm-transport.md` 的实测记录：DeepSeek 缓存按块对齐（512 = 64×8），
短前缀的命中率会受对齐假象影响。

### 排查清单

命中 `low-hit-rate` 时输出三件事：

1. 上下文是否频繁变化
2. 提示结构是否稳定
3. 任务是否被拆得过碎

这三条来自上游 observability 口径，不是本仓发明的猜测。

## CLI 出口

`daluo usage` 在每个会话行下输出一行：

```
cache 诊断：3/4 轮有缓存账；1 轮缺缓存账；1 轮无从归因；稳态命中 98%（排除首冷 1；平均 prompt 2.1K tok）
```

无缓存账时：

```
cache 诊断：provider 未回缓存指标（0/2 轮有账）——无法判定命中率
```

短前缀时：

```
cache 诊断：2/2 轮有缓存账；稳态命中 20%（平均 prompt 0.3K tok）——低于 512 token 块对齐，命中率不可判
```

异常时：

```
cache 诊断：3/3 轮有缓存账；稳态命中 13%（平均 prompt 1.7K tok）——异常：上下文是否频繁变化 / 提示结构是否稳定 / 任务是否被拆得过碎
```

只有一轮缓存账时（**不判异常**，把这一次读数单独说清）：

```
cache 诊断：1/1 轮有缓存账；这一轮命中 4%（平均 prompt 21.3K tok）；只有 1 轮缓存账，算不出稳态命中率
```

**断裂归因（演进 2026-09-21，G1-04）**：**只有真断过**才再多一行（正常续跑不该多占一行）：

```
cache 断裂：#12 工具 schema（read_file）变了；#18 静态 system 变了（复盘：取这些 seq 与其 prevSystemSeq 的 prompt/system 原文对比）
```

- 数据来自 `prompt/cache-break` **事件**（读侧：真相在事件里，不在 fold 态；文案由
  `agent/cache-break.ts` 的 `describeCacheBreak` 单一来源渲染——读侧不另写一份字段名映射）。
- 最多回放最近 3 条（`MAX_REPORTED_CACHE_BREAKS`）。
- 「为什么」的原文在日志里：事件的 `prevSystemSeq` 指向上一次 `prompt/system`，两份原文都在。
- **口径更新（2026-10-14，`G1-54`/`G1-55`/`G1-56`）**：断裂的**触发**改成「provider 真回的
  `cachedTokens` 真降（`drop ≥ 2000` 且 `< 0.95×上一轮`）」，指纹只当**解释**；因此这一行的渲染带上了
  **实测降幅**（`命中 10000 → 3000（降 7000）`），且**解释可以是空的**——「无客户端改动却掉命中」会被
  按间隔分档说人话（>1h / >5min / <5min，指向服务端缓存过期）。**自造的下降**（紧随其后的压缩 / 回收）
  标 `expected`：**不进 `breaksTotal`**，另由 `expectedDrops` 单列，`daluo usage` 多一行说明它去哪了。

## 明确不做

- **不引入成本价格表**：provider 计价差异大，且缓存命中是否折价、折多少、是否算写入费都不同。
  本模块只报 token 与命中率；成本看板等有定价表再做（`spec/budget.md` 已记）。
- **不改 Web 统计行**：页面已有 `cachedTokens / promptTokens` 的原始命中率；
  本模块把更细的稳态口径放在 CLI 读侧，后续若页面也要，可复用同一纯函数。

## 判据

`packages/core/test/session/cache-observability.test.ts`：

1. 无 `cachedTokens` → `no-cache-data`，不报 0%；
2. 首冷 0 + 两轮稳态 98% → 排除首冷，`healthy`；
3. 部分轮缺缓存账 → `missing-cache-data`，不摊进分母；
4. 平均 prompt < 512 → `short-prefix`，命中率不可判；
5. 长前缀 + 稳态命中 < 50% → `low-hit-rate`，输出三项排查清单；
6. 只有首冷一 Request 有缓存账 → `cold-only`。
7. ★ 有 `cacheUnattributed` 标记的轮 → `unattributedRequests` 数出来、渲染出「无从归因」，
   **且不同时出现**「缺缓存账」（同轮两账都在 ⇒ 不是 provider 没给）；没标记 ⇒ 0 且一个字都不印。
8. ★ 只有一轮缓存账 + 低命中（21273/768 ⇒ 4%）→ `hitRatePercent` **undefined**、`onlySampleRatePercent === 4`、
   `insufficient-steady` 在、`low-hit-rate` **不在**；渲染说「这一轮命中 4%」与「算不出稳态命中率」，
   **不出现**三条排查清单（2026-10-23）。
9. ★ 首冷 + 只跟一轮 ⇒ 同上（口径不许只对「只有一轮」这一种形状生效）。
10. ★ 正控：两轮稳态 ⇒ 照旧给 `hitRatePercent`、`onlySampleRatePercent` 空着、无 `insufficient-steady`。

CLI 接线（`packages/cli/test/usage.test.ts`）：

- `usageForLog` 的报告带 `cacheDiagnostics`；
- `renderUsage` 输出稳态命中率、排除首冷与平均 prompt；
- ★ 单轮会话端到端**不印**三条排查清单，改印「算不出稳态命中率」（2026-10-23）。

## 变异验证

- **M-A** 不排除首冷 ⇒ 稳态命中率测试红；
- **M-B** 无缓存账时把命中率算 0 ⇒ no-cache-data 测试红；
- **M-C** 去掉短前缀判定 ⇒ short-prefix 测试红；
- **M-D**（2026-10-23）`unattributedRequests` 计数条件失效 ⇒ 判据 7 红；
- **M-E** 文案不印（`unattributed` 恒空串）⇒ 判据 7 红。
- **M-F**（2026-10-23）`MIN_STEADY_OBSERVATIONS` 2 → 1 ⇒ 判据 8/9 + CLI 单轮端到端 **3 红**。
- **M-G**（2026-10-23）去掉 `insufficient-steady` 那行 push ⇒ 判据 8/9 + CLI 端到端 **3 红**。
- **M-H**（2026-10-23）单轮那段文案退回「稳态命中 X%」⇒ 判据 8 + CLI 端到端 **2 红**。

## 演进：单轮不是率（2026-10-23）

**缺陷对象（读侧，不是采集侧）**：`hitRatePercent` 叫「**稳态**命中率」，但旧实现只要
`steady.length > 0` 就给值 —— **一轮的比值也被当成率**，而且照样能触发 `low-hit-rate`，
进而把这行印成「异常：上下文是否频繁变化 / 提示结构是否稳定 / 任务是否被拆得过碎」，
让用户去查一个并不存在的故障。

**它怎么漏进稳态的**：排除首冷的判据是 `cachedTokens === 0`。而首轮**常常不是 0** ——
缓存按块对齐，新会话的第一轮仍会命中公共前缀那几百 token（实测 768/21273）。
首轮一旦非零就不被排除，于是它成了唯一的稳态样本 ⇒ 单样本直接判异常。

**真数据（`.daluo/sessions/` 85 份会话日志）**：
- 19 份只有一轮缓存账；其中 **3 份**被旧口径判成 `low-hit-rate`：4% / 1% / 47% —— 全是单样本假警报。
- 改后：`low-hit-rate` 只剩 1 份，是 n=2 且 `命中 12672 → 0` 的真下降（测试夹具 `s-model-live.jsonl`）。

**落法**：`MIN_STEADY_OBSERVATIONS = 2`（率要 2 轮以上才成立）+ 新 finding `insufficient-steady`
+ 新字段 `onlySampleRatePercent`（**口径不同就分字段**：一次读数 vs 累加率），文案改说
「这一轮命中 X%；只有 1 轮缓存账，算不出稳态命中率」，**不**输出排查清单。判据 8/9/10 与 CLI 端到端，变异 3/3 真红。

**边界（如实记）**：2 轮仍是薄样本，一次「前缀刚重建」就可能把 2 轮的平均拉到 50% 以下。
不把门槛抬到 3 是因为真数据里 n=2 的会话没有一例是误报（唯一的 n=2 报警是真下降）；
**重估条件**：真出现「n=2 且被判定异常、但复盘证明是前缀重建」的实例 ⇒ 把门槛抬到 3，
并把「平均 prompt」与「稳态轮数」一起印出来（本轮已印平均 prompt）。

**同样没改的**：首轮的排除判据仍是 `cachedTokens === 0`（没改成「首轮一律排除」）。
改成一律排除会丢掉「续跑进程首轮真命中一大截」这类合法样本，而真数据里没有一个判据会因此翻面
（≥2 轮门槛已经把唯一有现场的形状——单样本——挡住了）。**重估条件**：出现「首轮 768/21273 这类
小额命中把 ≥3 轮会话的平均拉低到 50% 以下」的实例 ⇒ 再按「首轮以共享前缀对齐后的比例」重定排除线。
