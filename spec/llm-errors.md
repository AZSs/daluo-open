# LLM 错误分类（类型化分类表 + 上下文溢出多形态识别）

> 状态：**accepted（2026-09-28 立案并同日落）**。落地条目：`TODO.md` 的 **`G7-05`**（类型化 API 错误分类）
> 与 **`G7-08`**（上下文溢出多形态识别 + 判定溢出则不重试）——工作流⑥ 第一片。两条目合成一片：
> 「溢出」就是分类表里的**一个类别**，「判定溢出不重试」是它的**策略后果**，拆开做等于建两张表。

## Problem Statement

daluo 的 LLM 失败处理**没有类型**，只有两层各自为政的判定：

1. **核心侧**：重试与否是**状态码的布尔函数**（`llm/retry.ts` 的 `RETRYABLE_STATUS` + `isRetryableStatus`），
   只有「可重试 / 不可重试」两种结论。消费方三处，各自再认一遍：重试循环（`client.ts` 的 `fetchWithRetry`）、
   模型 fallback（`client.ts` 的 `isCapacityError` 认 429/529）、上下文溢出恢复（`agent/request-step.ts`
   认 `isContextOverflowError`）。
2. **CLI 侧**：`packages/cli/src/errors.ts` 的 `classifyCliError` **再猜一遍**——按**类名**
   （`name === 'LlmTimeoutError'`）加**文案正则**认超时/网络。这一处已经被真实事故咬过（见 `spec/b1-cli.md:42-46`：
   流式 idle watchdog 的文案里一个 `timeout` 字样都没有 ⇒ 落到 `unknown`，退出码仍是 1 但 kind 与 hint 全错）。
   当时的修法是「按类名认」——**方向对，但仍是猜**：类别由字符串反推，而不是由产生它的那一层声明。

另外，「上下文溢出」这条最贵的错误**认得出来，但认得不够**（实测）：

- 判据是 `status === 400` **加一条 5 支泛式正则**（`context\s*(length|window|limit|size)` /
  `(prompt|messages?|input) too (long|large)` / `maximum context`）。各家措辞里只要不含这几个词就**漏判**，
  例如 `input token count 130000 exceeds the maximum 128000`、`model_context_window_exceeded`、
  `request entity too large`、`reduce the length of the messages`、`maximum prompt length is 65536`
  —— 这些**全部落到上抛分支**，run 直接崩，而不是走既有的「压缩后重试」自愈路径。
- **413 完全不认**（只认 400）。413 Payload Too Large 是同一语义的另一种 HTTP 形态。
- 「判定溢出 ⇒ 不重试」目前只是**间接成立**（400 恰好不在重试集合里），**没有一条判据钉它**；
  将来任何一次重试集合的调整都可能把它改成「反复烧钱」。

## 参考语义（逐条带 `文件:行号`）

- **19 条 overflow 正则表 + `400/413 空 body` 特例**：`opencode/packages/llm/src/provider-error.ts:4-27`
  （`const patterns = [ … 19 项 … ]`；`isContextOverflow = (message) => patterns.some(p => p.test(message))
  || /^4(00|13)\s*(status code)?\s*\(no body\)/i.test(message)`）。本仓要抄的是**表的覆盖度**与
  「空 body 也算溢出」这个反直觉但必要的一条。
- **类型化错误枚举**：`codex/codex-rs/codex-api/src/error.rs:9-45`（`ApiError`：
  `Transport` / `Api{status,message}` / `Stream` / `ContextWindowExceeded` / `QuotaExceeded` /
  `UsageNotIncluded` / `Retryable{message,delay}` / `RateLimitExceeded{message,delay}` /
  `RateLimit` / `InvalidRequest{message}` / `CyberPolicy{message}` /
  `MisalignmentPolicyViolation{message,…}` / `ServerOverloaded`）——**类别名互相独立**，
  不看 HTTP 状态也能表达「这是什么失败」。
- **分类 → 策略字段（11 类）**：`Tianshu-harness/src/api/error-classifier.ts:12-34`
  （`ClassifiedError{retryable, retryDelayMs, shouldReconnect, category, userMessage, maxRetries, stripImages?}`）；
  `:75-203` 按状态码分类（429→`rate_limit` maxRetries 5 / 529,503→`overloaded` /
  500,502→`server_error` / 408→`timeout` / 425→`overloaded` / 413→`image_strip` /
  401,403→`auth_error` / 404→`client_error` / 其余 4xx / 其余 5xx）；
  `:206-324` 按 name/文案分类（连接类 / 超时 / overloaded / 空流 / `AbortError` / 溢出（**retryable: false**）/
  流解析 / unknown 兜底）。
- **`cause` 链解包**：`Tianshu-harness/src/api/error-classifier.ts:338-359`（`fetchCauseDetail`）——
  undici 的 `TypeError: fetch failed` 把真正的网络失败（`ECONNREFUSED` / `ENOTFOUND` / `ETIMEDOUT`）埋在
  `err.cause` 里，甚至还包一层 `AggregateError`（Happy Eyeballs 一地址一次）；不解包则上游**只看得到
  「fetch failed」**。本仓 `cli/src/errors.ts:73-86` 的 `collectMessages`（含防环 + 深度上限）已解决同一问题。
- **`Retry-After` 三形态**：`Tianshu-harness/src/api/error-classifier.ts:469-480`（数字秒 / HTTP-date /
  不可解析→undefined）、`opencode/packages/opencode/src/session/retry.ts:33-64`（`retry-after-ms` / 秒 / date）。
  **本仓已有等价物**（`llm/retry.ts` 的 `parseRetryAfterMs` 只认整数秒）——本片**不改**它（见 Out of Scope）。

daluo 现状（勘察实测，只给符号不给行号——本片会移动它们）：

- `packages/core/src/llm/retry.ts`：`LlmHttpError{status,retryAfterMs}` / `LlmTimeoutError` / `LlmStreamError`、
  `RETRYABLE_STATUS = {408,409,429,529}`、`isRetryableStatus(status, bodyText)`、`isRetryableError(err)`、
  `CONTEXT_OVERFLOW_RE` + `isContextOverflowError(err)`（`status === 400` 硬门 + 5 支泛式）、
  `backoffBaseMs/applyJitter/backoffMs/sleep/withRetry`。
- `packages/core/src/llm/client.ts`：`fetchWithRetry` 把 `isRetryableError` / `err.retryAfterMs` 注入 `withRetry`；
  非 2xx 处 `new LlmHttpError(status, parseRetryAfterMs(retry-after), \`LLM request failed: HTTP ${status} ${body.slice(0,200)}\`)`；
  `isCapacityError(err)`（`status === 529 || status === 429`）触发 `fallbackModels` 逐个换模型。
- `packages/core/src/agent/request-step.ts`：命中 `isContextOverflowError` ⇒ 置 `ctx.overflow` + 路由
  `detect-overflow`（恢复动作在 `detect-overflow → compact`，本 step 只路由）。
- `packages/cli/src/errors.ts`：`classifyCliError` 的 `timeout` / `network` 两支按类名 + 文案猜；
  `CliErrorKind = 'config'|'corrupt'|'network'|'timeout'|'interrupted'|'usage'|'unknown'`。

## Solution

### 决策 1 —— 一张分类表，产出「结论」而不是「布尔」

新增 `packages/core/src/llm/error-classify.ts`，成为 LLM 错误分类的**唯一一张表**：

```ts
export interface LlmErrorVerdict {
  category: LlmErrorCategory
  retryable: boolean            // 重试循环消费
  retryAfterMs?: number         // 服务端给的等待（有则优先于指数退避）
  capacity: boolean             // 触发「同 provider 换模型」重发
  noRetryReason?: string        // 不可重试时为什么（落日志/诊断用）
}
export function classifyLlmError(err: unknown): LlmErrorVerdict
```

三个错误类（`LlmHttpError` / `LlmTimeoutError` / `LlmStreamError`）**移入本模块**
（它们是分类的词汇表，和表同址）；`llm/retry.ts` 只留退避与重试循环（`backoffBaseMs`/`applyJitter`/`backoffMs`/
`sleep`/`withRetry`）。三个**投影**保持既有导出名，语义变成「查表」而不是「另一套判定」：

| 投影 | 语义 | 消费方 |
|---|---|---|
| `isRetryableError(err)` | `classifyLlmError(err).retryable` | `client.ts` 的 `fetchWithRetry` |
| `isCapacityError(err)` | `classifyLlmError(err).capacity` | `client.ts` 的模型 fallback |
| `isContextOverflow(err)` | `category === 'context-overflow'` | `request-step.ts` 的溢出路由 |

### 决策 2 —— 类别是**闭集**，且**只收有消费方的类别**

| category | 命中 | retryable | capacity | 处置（消费方） |
|---|---|---|---|---|
| `context-overflow` | `status ∈ {400,413}` 且（命中 19 条正则 **或** body 为空） | **false** | false | 交上层压缩（`request-step` → `detect-overflow`） |
| `rate-limit` | 429 | true | **true** | 重试（听 `Retry-After`）+ 换模型 |
| `server-overloaded` | 529 / 503 / `status===0` 且 body 含 `overloaded_error` | true | 仅 529 | 重试 + （529）换模型 |
| `server-error` | 其余 `>= 500`、408、409 | true | false | 重试 |
| `network` | `LlmHttpError` 之外的传输层错（`fetch failed` / `ECONNRESET` / `EPIPE` / `ECONNREFUSED` / `ENOTFOUND` / `EAI_AGAIN` / `socket hang up`） | true | false | 重试 |
| `timeout` | `LlmTimeoutError`（整体超时 / 流式 idle watchdog） | false | false | fail fast |
| `stream-error` | `LlmStreamError`（200 里塞 error 帧） | false | false | fail loud，不空转 |
| `aborted` | AbortError（用户/外部打断，含 `user-interrupt`） | false | false | 静默结束 |
| `truncated` | `LlmToolArgsError` 且 `finishReason === 'length'`（2026-10-23，issue #9） | **false** | false | 上抛；CLI 报「调大输出上限」 |
| `fatal` | 其余（4xx 硬错、auth、解析错、未知） | false | false | 上抛（`dispatchErrorPoint`） |

**为什么没有 `QuotaExceeded` / `CyberPolicy` / `Misalignment`**（codex 有、天枢也有）：本仓是
OpenAI 兼容单协议客户端，这三类在**响应体的具体 code/文案**上，识别得出，但**没有任何消费方会因它改变行为**
——没有按类别分流的错误展示面，也没有配额路由。照抄就是装饰（本仓红线：**不铺空壳**）。
它们**能在有消费方时一行加进来**：表里加一行 `category` + 一个消费方分支即可。写进 Out of Scope 并给出重启条件。

同理**不引入**天枢 `ClassifiedError` 的 `shouldReconnect`（本仓无 WebSocket 降级，`G7-06` 未落）、
`stripImages`（本仓图片默认不进模型，`spec/mcp-client.md:103`）、`maxRetries` 按类分档
（本仓 `maxRetries` 是构造参数，按类分档目前无消费方）、`userMessage`（本仓错误文案由 `LlmHttpError.message`
承载且被既有判据逐字钉住——改它等于改契约，本片不动）。

### 决策 3 —— 溢出：19 条正则表 + `400/413` 门 + 空 body 特例

逐条抄 `provider-error.ts:4-24` 的 19 条，措辞原样；**门仍是「400/413 才可能是溢出」**
（保守门不变：429/503/5xx 上的同文**不得**判溢出——否则会吞掉重试/capacity，既有判据已钉住这一点）。

「空 body 也算溢出」这条**按本仓载荷形态落判据**，不照抄字面：opencode 的 `400 (no body)` 是它自己的
标记串，本仓不产生它；本仓的等价形态是非 2xx 分支构造出的
`LLM request failed: HTTP 400 <body 前 200 字>`（空 body ⇒ 尾部是 `<status>` 后一个空格即结束）。
故判据 = **`status ∈ {400,413}` 且消息在 `HTTP <status>` 之后只剩空白**。
为什么必要：网关/前置代理对超长请求体常常连 JSON 都不给就回 400/413，这一形态在线上**没有可匹配的措辞**。

### 决策 4 —— 「判定溢出 ⇒ 不重试」在表里显式表态，并有判据

`context-overflow` 那行的 `retryable: false` 就是这条性质；判据用**真 `LlmClient` + `fetchMock` 计次**钉住
（「溢出 ⇒ fetch 只被调 1 次」），而不是靠「400 恰好不在重试集合里」间接成立。

### 决策 5 —— 不回退既有边界（本片是加严，不是改策略）

重试集合**原样保留**：`{408,409,429,529} ∪ {>=500} ∪ {status===0 且 overloaded body} ∪ 传输层`；
模型 fallback 触发**原样保留**：**只有 429/529**（503 ≠ capacity，本次不扩）。
既有 `spec/llm-transport.md:120` 那条「408/409/429/529/>=500」口径逐字有效。
上游把 425 Too Early 也算可重试（`error-classifier.ts:125-134`）——**本片不动**（见 Out of Scope）。

### 决策 6 —— CLI 错误面消费分类结果，不再二次猜

`packages/cli/src/errors.ts` 的 `timeout` / `network` 两支改成**消费 `classifyLlmError`**：

- `timeout` → 类别 `timeout`（取代 `name === 'LlmTimeoutError'` + 文案兜底）；
- `network` → 类别 `network`（取代 `/fetch failed|ECONNREFUSED|…/`）；
- **新增** `rate-limit`（429）与 `auth`（401/403）两类：此前它们都落 `unknown`（**没有 hint**），
  现在给出可操作 hint（「稍后重试 / 检查 API Key」）——这正是「每类错误都有类型化处理，而不是字符串猜」。
- **退出码不变**（`rate-limit` / `auth` 都是 1，沿用「非 0 = 没干完」那一档），
  ⇒ 脚本依赖的**稳定退出码契约不动**；`CliErrorKind` 的联合类型扩两项，`spec/b1-cli.md` 的表同步。
- CLI 域自己的三类（`config` / `corrupt` / `usage`）**不走** LLM 分类：它们不是 LLM 错误。

## 边界（本片明确不做什么、以及为什么）

1. **溢出误报防护**：普通 400（auth / 参数错）、429/503 上的同文文案、非 `LlmHttpError` 的普通
   `Error('maximum context length')` —— **都不得判溢出**。既有四条否例判据原样保留。
2. **非 `LlmHttpError` 不判溢出**：溢出判定要求 `instanceof LlmHttpError`（既有口径，因为要读 status）。
3. `LlmStreamError` / `LlmTimeoutError` 的不可重试语义**不变**（`client.ts` 的 200-内-错误帧事故、
   流式 idle watchdog 的两条既有判据必须继续绿）。
4. `isRetryableStatus(status, bodyText)` 的**签名与语义保留**（它是「按状态查表」的投影）——
   为了让既有 `retry.test.ts` 的 6 条状态码判据**逐条继续有效**（改词面要如实记，能不改就不改）。
5. `retry.ts` 行号会位移 ⇒ 按「位移后校正引用并自证」的既有做法处理 `spec/` 里的 `file:line` 指路；
   **`docs/` 站 HTML 里的行号一个字都不改**（那些引用对着页面自己声明的基准 commit 校验，是版本绑定的）。
6. `.scratch/agent-gap-research/` 里的行号是**研究快照**（记录当时观察到什么），不做追溯修改。

## Testing Decisions

- 判据落在**真数据**上：`classifyLlmError` 的判据喂**真 `LlmHttpError` 实例**（不是手写事件）；
  「溢出 ⇒ 不重试」用**真 `LlmClient` + `fetchMock` 计次**（复用既有 `retry.test.ts` / `llm.test.ts`
  里已有的 mock 形态），断言「fetch 只被调用 1 次」。
- ★ 最关键的两条性质：
  1. **19 条措辞逐条命中**（每条一条测试，且**否例对照**：普通 400 不得命中）——这是 G7-08 的正面判据；
  2. **溢出 ⇒ 重试次数 0**（正面判据，而不是靠状态码间接成立）。
- **既有判据零回退**：`packages/core/test/llm/retry.test.ts` 的 `isRetryableStatus`（6 状态码）与
  `isContextOverflowError`（4 条含 3 条否例）**性质不变**；只可能因模块搬家改 `import` 的路径（如实记）。
- CLI 侧：`packages/cli/test/errors.test.ts` 新增 `rate-limit` / `auth` 两条，并把 `timeout` / `network`
  两条改成「分类结果驱动」（原「按类名认」那条的**性质保留**——`LlmTimeoutError` 仍必须判 `timeout`，
  只是判定来源从类名变成表）。
- 变异验证：harness 落在**表**上（删一条正则 / 改 `context-overflow` 的 `retryable` / 把门从 400,413 放宽到全 4xx /
  去掉空 body 分支 / 改 capacity 位），每条带自己的目标测试文件（跨 `packages/core` 与 `packages/cli` 两包）。

## Out of Scope

- **`QuotaExceeded` / `CyberPolicy` / `MisalignmentPolicyViolation` 三个类别**：无消费方，不发明。
  重启条件：出现**按类别分流**的错误展示面（如 `G9-*` 的结构化错误输出），或 `G7-01` 多协议适配层落地
  之后（那时响应体的 code 是协议层事实，不再靠猜文案）。
- **425 / 其他新增重试档**：本片不加宽重试集合（加宽要单独审）。
- **`Retry-After` 三形态**（`retry-after-ms` / HTTP-date）：`parseRetryAfterMs` 仍只认整数秒，
  与本片无耦合（`G7-07` 现状标「有（深）」，要扩另立）。
- **按类分档 `maxRetries` / `shouldReconnect` / `stripImages`**：无消费方（见决策 2）。
- **`userMessage`（按类别生成用户文案）**：会改 `LlmHttpError.message`，而它被既有判据逐字钉住；
  真要做得单独一片（先改契约、再改判据）。
- **`cause` 链解包**：CLI 侧已有（`collectMessages`），核心侧本片不需要（`fetchOnce` 的错误是本层构造的）。

## 演进

- 2026-09-28 立案并落（`G7-05` + `G7-08`）：勘察实测确认三件事——①溢出的多形态识别只有 5 支泛式，
  大量真实措辞**漏判后直接上抛**（run 崩而不是压缩恢复）；②413 完全不认；③「判定溢出不重试」只是
  状态码的副作用，**没有判据钉它**。收口：分类收成一张表（9 类闭集）+ 19 条正则表 + `400/413` 门 +
  空 body 特例 + CLI 错误面改成消费分类（取代类名 + 文案猜）。**类别只收有消费方的**，
  codex 那三类如实写进 Out of Scope。

### 2026-10-22：新增 `model-output` 档——模型吐的**工具参数**不是合法 JSON（GitHub issue #5）

**缺口的确切形状**：`request-step.ts` 里 `JSON.parse(tc.arguments)` 失败时抛的是一个裸 `Error`
⇒ `classifyLlmError` 落到 `fatal` ⇒ CLI 侧再落到 `unknown`。而 `unknown` 的 `retryable` 是 **false**：
宿主看到「一次采样抖动」被归成「不可重试」，只能人工介入——可这类失败**重跑一次大概率就好**。
归类错不是文案问题，是**让宿主的自动重试策略失效**。

**做法**：
- 新增 `LlmToolArgsError`（带 `toolName`），在 `request-step.ts` 的解析点抛出，消息里带参数原文
  （超 200 字符截断并注明总长——诊断要的是「它吐了什么形状」，不是整段 JSON）。
- 分类表新增一行 `model-output`：`retryable: true`、**`capacity: false`**。
  为什么 `capacity: false`：换模型解决不了「这次采样抖了一下」；把它算成 capacity 会触发**同 provider 换模型重发**，
  那是为了「模型不行了」准备的通道，用在这里等于每个抖动都换一次模型。
- `isLlmError` 认它（否则外部看到的是 `network` 兜底——那是**假事实**）。
- CLI 侧 `CliErrorKind` 加 `model-output`，`HOST_RETRYABLE['model-output'] = true`，
  hint 说「重跑一次」。

**判据（3 处）**：①`classifyLlmError(new LlmToolArgsError(...))` ⇒ 三格（`category`/`retryable`/`capacity`）
+ `isLlmError` 为真；②CLI 分类器 ⇒ `code: 'model-output'` 且 `retryable: true`；
③**真子进程** e2e：mock 回 `arguments: '{"command": "echo BADJSON'` ⇒ stdout 恰好一行
`{"type":"error","code":"model-output","retryable":true,…}`。
**期望值独立来源**：`retryable` 取 `HOST_RETRYABLE['model-output']`（表），e2e 断言的是载荷里那个布尔
（不写 `true` 字面量，避免「表与产物各说一套」）。
**变异 3/3 真红**：①分类表那行改成 `retryable: false`；②`isLlmError` 去掉 `LlmToolArgsError`；
③`request-step` 退回抛裸 `Error`。

**为什么不做「同轮自动重采样」**（issue #5 提的第 3 点，明确不做）：重发**不是一次纯重试**——
①流的 delta 可能已外发给用户/宿主，撤回不了，重来会让人看到两遍半截话；
②`request-step` 一次调用里掺了 usage 记账、缓存断裂归因、自校准等**副作用**，重发必须先把它们回滚，
否则账目与归因都会记两遍；③若模型**稳定**吐坏参数（同一个 tool 的 schema 太绕），自动重采样只是把
「一次失败」变成「每次都多花一次钱」。⇒ 那是**重构**（把 request 拆成「可重放的一次纯调用」），
不是小改；在那之前交给宿主按 `retryable: true` 重跑整个 run，代价与风险都写在明面上。

### 2026-10-23：新增 `truncated` 档——坏 tool 参数**是被 max_tokens 截断的**（GitHub issue #9）

**缺口的确切形状**：`model-output`（上一节）把「参数是坏 JSON」一律当成「采样抖动 ⇒ 重采样大概率就好」。
可真实事故里还有另一种成因：**输出撞到 `max_tokens` 上限被切断**（`finish_reason=length`）。
两者的症状**一模一样**（JSON 不完整），处置却相反——截断同配置重跑会在同一个位置再断一次，
让宿主按 `retryable: true` 自动重试就是**纯空转 + 重复计费**。当时唯一的区分线索是 `finish_reason`，
而我们**没落这个字段**（顺带也就无法回答「这轮答案是不是半截」）。

**做法**：
- `LlmToolArgsError` 增加 `finishReason`（解析点 `request-step.ts` 从响应里带过去）。
- 分类表新增一行 `truncated`：`retryable: false`、**`capacity: false`**。
  为什么不算 capacity：那条通道是「同 provider 换模型重发」，而这里要改的是**输出上限**（请求参数），
  换模型可能各有各的上限、同样截断。处置权交给宿主，CLI 的 hint 指向 `maxTokens`。
- CLI 侧 `CliErrorKind` 加 `truncated`，`HOST_RETRYABLE['truncated'] = false`（与 `model-output` **相反**）。
- **同时**把 `durationMs` / `finishReason` 落进 `message/assistant`（`spec/session-event.md` 演进）：
  宿主能自己看到 `length`，不必等我们报错。

**判据（5 处，含两条对照）**：①分类：`finishReason='length'` ⇒ `truncated/false/false`；
②**阴性对照**：`tool_calls` / `stop` / 缺省 ⇒ 仍 `model-output/true`（只差这一个字段，结论必须分叉）；
③CLI：`code='truncated'` + `retryable=false` + hint 含 `maxTokens`；④同①的 CLI 侧阴性对照；
⑤**真子进程** e2e：mock 新档 `truncated-tool-args`（与 `bad-tool-args` **只差** `finish_reason`）
⇒ stdout 恰好一行 `{"type":"error","code":"truncated","retryable":false,…}`。
**变异 3/3 真红**：①分类里去掉 `length` 分叉；②`HOST_RETRYABLE.truncated` 改 `true`；
③mock 的 `finish` 改回 `tool_calls`（e2e 与既有 model-output 判据一起红）。

**边界（如实登记）**：这条只覆盖「坏参数 + `length`」。**纯文本被截断**（`finishReason=length` 但
`content` 是可解析文本）现在**仍是静默成功**——我们不去猜「半句话是不是被截断」（那要靠语义判断，
猜错会天天误报）。宿主有 `finishReason` 就能自己决定要不要提示；要不要在本仓侧出声，等有真实反馈再说。
