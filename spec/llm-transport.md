# LLM transport v1（环境配置 + 非流式 chat.completions）

> 状态：**accepted（已实现，typecheck 0 错 + env/client 单测 11 用例全绿 + smoke 文件落盘真跑通过）**。tech-stack 定案：自研 transport（fetch + 手动解析，不引 AI SDK）。真实协议判据的验证点。
> 目标端点（已实测确认）：被测网关的 `POST /v1/chat/completions`（OpenAI 兼容，Authorization: Bearer，model `deepseek-v4-flash`，HTTP 200 + 标准 chat.completion 返回）。
> 实现落 `packages/core/src/llm/`。真实冒烟（2026-09-07 用 .env 真实 key 打 hub）：content + reasoning_content + finishReason + usage 全解析成功；`llm.smoke.test.ts` 已落盘，无 key 环境 skipIf 自动跳过。


## 演进：`DALUO_LLM_CONTEXT_WINDOW_TOKENS`——上下文窗口由客户声明（2026-09-15 用户裁定）

> 这一节已迁出（2026-11）：正文见 `llm-transport-history.md`（同名小节）。

## Problem Statement

核心的 agent 循环需要真实 LLM 响应，但目前没有任何网络层。tech-stack 指定自研 transport。需要：读环境配置（endpoint/key/model）+ 一个发非流式 chat.completions 请求、解析响应的纯网络客户端。

## Solution

两个部分：
1. **环境配置**：`.env`（gitignore）+ `env.ts` zod 校验（缺失必填启动即报，fail loud）。
2. **LlmClient**：纯网络层，`complete(messages)` 发一次非流式请求 → 返回 `{ content, reasoning }`。**不碰 EventLog/step/session**——它只收发，落事件是上层（调度/agent step）的事。

### 领域语言

**transport**：LLM 的网络通道，纯收发不落状态。
_Avoid_: 把 sessionId/seq 知识塞进 transport（那是 EventLog/调度层的事）。

**reasoning**：模型的思维链（deepseek 系返回 `reasoning_content`）。transport 返回它，**它本身不碰事件日志**
（transport 只收发；落不落日志是上层的事）。

> **决策 Q1 于 2026-09-16 改判**：原话是「不进事件日志，_Avoid_: 为 reasoning 改 SessionEvent 契约」。
> 改判的唯一理由见本文件「演进3」：**provider 在思考模式下要求把 `reasoning_content` 回传**，而跨进程续跑
> （`--resume`/重启后继续）时，日志是唯一能把它带回来的地方——纯内存方案在续跑那条路上必然失效。
> 代价如实记：日志变大（一次推理几百到几千字符）；补偿是它**不混进模型正文**（`to-llm` 只把它映射成
> **带工具调用的助手轮**的 `reasoning_content`）、**不参与检索**（`search` 只认 text 块）、**不占轨迹格**。

## Implementation Decisions

### 1. 环境配置

`.env`（根，gitignore 排除——key 是真实凭证，绝不进 commit）：
```
DALUO_LLM_BASE_URL=https://api.example.com/v1
DALUO_LLM_API_KEY=sk-...
DALUO_LLM_MODEL=deepseek-v4-flash
```

`packages/core/src/llm/env.ts`：
```ts
const EnvSchema = z.object({
  DALUO_LLM_BASE_URL: z.string().url(),
  DALUO_LLM_API_KEY: z.string().min(1),
  DALUO_LLM_MODEL: z.string().min(1),
})
export interface LlmConfig { baseUrl, apiKey, model }
export function loadLlmConfig(env: NodeJS.ProcessEnv): LlmConfig  // parse fail → throw（fail loud）
```

- `.env` 用 `dotenv` 或 Node 手动读？**测试不依赖 .env**——`loadLlmConfig` 收 env 对象入参（注入），调用方（CLI/后续）负责读 .env 传入。core 不直接读 process.env，保持可测。
- zod 单一来源（tech-stack）。

### 2. LlmClient（非流式 chat.completions）

```ts
export interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
}

export interface LlmResponse {
  content: string          // 最终正文
  reasoning?: string       // 思维链（deepseek reasoning_content），不进日志
  finishReason: string
  usage?: { promptTokens: number; completionTokens: number }
}

export class LlmClient {
  constructor(config: LlmConfig)
  async complete(messages: readonly ChatMessage[]): Promise<LlmResponse>
}
```

- `complete(messages, options?)`：`fetch(baseUrl + '/chat/completions', { method POST, headers: { Authorization: Bearer <key>, Content-Type: application/json }, body: JSON.stringify({ model: options.model ?? 构造 model, messages, stream: false }) })`。`options.model` 可覆盖构造 model（before/request 决策点改 model / A-B / 降级用）；`LlmClient.model` getter 暴露默认 model。AgentRunner 配套增强。
- 响应非 2xx → throw（带 status + body 摘要，fail loud）。
- 解析 `choices[0].message`：`content` + `reasoning_content`（存在则取，deepseek 返回）→ `{ content, reasoning }`。
- `finish_reason` / `usage` 透出。
- 不做 tool-call 解析（v1 纯文本；工具调用是后续模块）。
- timeout（AbortSignal）——请求卡死不能挂循环。默认如 120s，可配。

### 3. 不碰 EventLog / step / 契约

- LlmClient 无 sessionId/seq 概念。它返回纯响应，由上层 step（request step 未来成文件时）决定 append 哪些事件。
- reasoning 不 append（决策 Q1），契约零改动。

### 4. 测试：不发真实网络（默认）+ 真实冒烟（手动）

- 单测用 mock fetch（注入 fetch 实现，返回固定 JSON）——不真打 hub，测试确定性。
- **真实冒烟**：一个 `llm.smoke.test.ts` 用 `.env` 真实 key 真打一次 hub（标 `smoke`，CI/默认 vitest 跳过或仅本地跑）——验证真实协议。pre-commit 的 `npm run check` 不跑 smoke（避免 CI 依赖真实网络/key）。

## Testing Decisions

- **测什么**：env 解析 + complete 的请求构造/响应解析/错误路径。
- **好测试的样子**：①loadLlmConfig 合法 env → LlmConfig；②缺 DALUO_LLM_API_KEY → throw；③base URL 非 url → throw；④complete 用 mock fetch 发正确 URL/header/body；⑤mock 响应含 content+reasoning_content → 解析出 { content, reasoning }；⑥非 2xx → throw；⑦timeout/abort → throw；⑧mock 响应缺 choices/message → throw（fail loud，不静默空成功）；⑨baseUrl 尾斜杠不产生 `//`。
- **在哪测**：`packages/core/test/llm/env.test.ts` + `llm.test.ts`。smoke 单独文件。
- **seam 确认**：fetch 注入（LlmClient 构造收 fetch 实现），不真发网络。

## 回炉1 演进：重试 / 退避 / fallback / 超时（accepted，commit 见 TODO）

> 对齐 claudecode `services/api/withRetry.ts` 语义裁剪（本 spec v1 OOS「重试/fallback」已实现）。新增 `llm/retry.ts`（纯逻辑）+ client 集成 + env 可选旋钮。

### 重试与退避

- **retryable 判定** `isRetryableStatus`：408/409/429/529/>=500；其余 4xx 硬错不重试。`LlmHttpError(status, retryAfterMs?)` 携带分类信息（不靠 message 文本）。
- **超时/外部 abort 不可重试**：整体超时主动 abort → `LlmTimeoutError`（fail fast）；用户 abort（AbortError）→ 不重试。其余网络错误（ECONNRESET/TypeError）→ 视可重试（对齐上游 APIConnectionError）。
- **退避**：`backoffMs = min(base×2^(attempt-1), 32s) + jitter 0–25%`；`Retry-After` 头（整数秒）直取毫秒优先于退避。
- **循环** `withRetry`：每轮开头查 abort；sleep abort-aware；`maxRetries` 默认 2（可配），耗尽抛最后错误。abort-aware sleep/退避纯函数 rand 注入可测。**client 集成层接线**：`fetchWithRetry` 把 `options.signal` 传入 `withRetry`（否则退避 sleep 期间外部 abort 不打断、须等满退避）。

### 模型 fallback（capacity 逐模型整轮重发）

- 主模型 chain = `[model, ...fallbackModels]`（去重）。单模型完整尝试（含内部 retry）失败且是 **capacity 错（529/429）** → 切下一模型整轮重发；非 capacity 错/链耗尽 → 抛最后错误。对齐上游「fallback=同 provider 模型名切换、不级联、不跨 provider」。
- `fallbackModels` 可经构造 opts 或 env `DALUO_LLM_FALLBACK_MODELS`（逗号分隔）。

### 流式 idle watchdog + usage

- **watchdog**：流式 `nextChunk` 每次 read 竞速 idle 定时器（默认 90s，`streamIdleTimeoutMs` 可配）——无 chunk 超时 → `reader.cancel()` + `LlmTimeoutError`（不可重试，对齐上游 90s watchdog）。整体超时只盖首字节，正文 stall 由 watchdog 兜。
- **usage 流式累计**：末 chunk `usage` 聚合进 `LlmResponse.usage`（OpenAI 兼容末块携带）。

### env / 构造配置

- `DALUO_LLM_MAX_RETRIES`（0–20）/ `DALUO_LLM_FALLBACK_MODELS` 可选；缺省不产生键（LlmConfig v1 三键兼容）。
- `LlmClient(config, doFetch?, timeoutMs?, retry?)`：`retry.maxRetries ?? config.maxRetries ?? 2`、`retry.fallbackModels ?? config.fallbackModels ?? []`。

### 演进2：首字节超时**可从 env 配**（补实现与本文档的缺口）

- 本文档上文写「timeout（AbortSignal）…… 默认如 120s，**可配**」，但实现里只有构造函数第三入参，
  而产品入口一律 `new LlmClient(config)`、从不传 → **env 配不了**（文档承诺 ≠ 可用）。
- **实测触发**：20 万 token 级上下文的写产物请求，provider 首字节超过 120s → `LlmTimeoutError` 掐死，
  前面十几分钟的读取全部白烧（且进程仍 exit 0，脚本层面看不出失败——另一个待办）。
- **落点**：新增可选 `DALUO_LLM_TIMEOUT_MS`（≥1000，缺省不产生键）；`LlmClient` 超时取**三级**：
  构造入参 > `config.timeoutMs` > 默认 120s（与 `maxRetries`/`fallbackModels` 同款三级）。
  用例 `llm.test.ts`「超时可从 config 取」锁住这一级——删掉该级用例转红（变异验证过）。

### 明确不移植（对齐取舍，见 refactor-plan 回炉1）

订阅用户 429 不重试 / fast-mode cooldown / Persistent 无人值守无限重试 / 跨 provider（Bedrock/Vertex）故障转移 / SDK 400 max-tokens **自愈**（本仓现已能**显式**设 `maxTokens`——见下方 `G7-03` 演进节；但**不做**「被 400 拒了就把 `max_tokens` 自动调小重发」那种自愈：它把「配置写错」与「模型上限就是低」混成同一种表现）/ cost 价格表（usage 字段已够）。

## 演进3：提示词前缀缓存（KV cache）——「前缀字节稳定 + 增量追加」（2026-09-21）

> 这一节已迁出（2026-11）：正文见 `llm-transport-history.md`（同名小节）。

## 演进4：厂商自定义请求头——静态表 + 请求级派生（2026-11-12）

**问题**：请求头此前被写死成两个（`Content-Type` + `Authorization`，`packages/core/src/llm/client.ts`
的 `completeStream` / `listModels`）。网关侧按调用方归因（phase / ide-version / 「哪条记录」）只能靠
请求头传 ⇒ 拿 daluo 当后端的产品**没法告诉网关这一轮是谁在问**，所有调用在成本报表里塌成同一个来源。

**两类需求，两个落点**（分开是因为生命周期不同）：

| 生命周期 | 落点 | 例 |
|---|---|---|
| 进程级（每个请求都一样） | env `DALUO_LLM_EXTRA_HEADERS`（JSON 对象）→ `LlmConfig.extraHeaders` | `ide-version` |
| 请求级（每轮变） | `LlmClient.withHeaders()` 派生；HTTP 面 `/chat` 的 `llmHeaders` | `feature-phase-name`（按 agent 类型，5 个值）、`dimension`（含每请求 recordId） |

**划分的唯一判据是「这个值会不会逐请求变」，不是「它看起来像不像配置」。** 把会变的值放进静态表，
形态是**生效了但账错了**：一条 `daluo serve` 上同时跑 9 个 agent，静态表把 `feature-phase-name`
钉成 `bugAnalysis` ⇒ `bugFix` 的调用全部记到 `bugAnalysis` 名下，**不报错、不告警**，
只有事后对账才发现——这比「不生效」更难查（不生效至少有零值/缺头可看）。
所以凡按 agent / 按记录变的值，一律走 `/chat` 的 `llmHeaders`（daluo 侧这一半已证：同一进程两轮
各带各的头，见下方 server 判据）；静态表只放真的不变的（`ide-version`）、以及部署形态固定时的
`custom-model-name`（同一 serve 切模型时它也会变 ⇒ 也要请求级）。

**即使请求级每轮都带（静态那份因此永远被覆盖），也不要把会变的值放进静态表**——那时它是一条
**死配置**，而死的静态默认值在这里不是兜底，是**诱因**：静态表里有这一条，写代码的人会认为
「这个头我配过了」，于是不写请求级；等到某条路径真漏了，它才**第一次**生效，而那一次正好是账错的
那一次。一个看起来存在的兜底会让一部分人忘记传，一个不存在的兜底会让所有人记得传。

daluo 不替调用方判断「哪些头按请求变」（那是调用方的产品知识，见下文「不做」），
所以防线在**调用方侧**：并发跑两个不同 phase 的 agent，断言网关收到的 `feature-phase-name` 是两个
不同值——没有这条，错分是静默的。

**为什么是派生而不是改实例**：一个客户端常常是长事务（会话跨轮复用），而「每轮一个不同的
归因 id」不能改共享实例——与 `withModel` 同一条纪律（原实例不变，在跑的那一轮继续用它）。

**安全面三条**（规则只有一份：`assertExtraHeaders`）：

1. **保留头不许覆盖**：`authorization` / `cookie`（身份）、`host` / `content-length` /
   `transfer-encoding` / `connection`（传输层事实）。允许覆盖身份头等于让一个旋钮决定用谁的凭证，
   而静默改写凭证会让「这次调用为什么算在别人账上」无法从日志反查。
2. **值不许含 CR/LF**：那是 header 注入的最小形态（往值里塞换行就能造出第二个头）。
3. **按 HTTP 语义大小写不敏感地归并**：`X-A` 与 `x-a` 必须只发一条。**这条是实测出来的**——
   第一版只断言 `headers.Authorization`，而静态表里混进的小写 `authorization` 在对象里与它**并存**
   （对象键大小写敏感），两个都会被发出去、网关收到两个同名头；把「合并顺序」当唯一防线时，
   那条判据**假绿**（变异存活），改成「发请求前按保留头过滤 + 按小写归并」后才真红。

**HTTP 面的错误处理**：不合规一律 **400**，且**一次 LLM 调用都不发生**（拒在入口）。
不静默丢头——静默丢会让归因错得很安静，正是这个能力要解决的问题本身。

**实测副产物（2026-11-12，真网关跑出来的）：200 里的业务错误必须带出来**。那家被测网关把
「`feature-phase-name` 写错了」放在 **HTTP 200** 的 `{code, msg, result}` 里；而 client 当时只报
`LLM response missing choices[0].message` ⇒ 上游原话整段丢掉，接入方只能靠 curl 重放才看得到
`featurePhaseName 未找到对应配置: probe`。现在缺 `choices[0].message` 时把上游可诊断字段
（`msg` / `message` / `error.message` / 字符串 `code`，压成一行、截 300）拼进消息
（`describeUnexpectedBody`，`llm/error-classify.ts`）；取不到就**返回空串**，消息与改动前逐字一致。
这条不是「顺手加的日志」：错误分类表只看状态码与错误类型，而这类网关的失败**在 200 里**，
不把原话带出来，接入期的第一大故障（头名写错）就没有任何可自查的信号。

**判据**：core（`packages/core/test/llm/extra-headers.test.ts`）8 例——env 解析失败形态、
保留头清单、大小写归并、两轮各带各的、原实例不变；server（`packages/server/test/chat-llm-headers.test.ts`）
6 例——头真的到了 LLM 请求、两轮各带各的（**本轮每一跳**都带）、阴性、400 且没发请求；
`packages/core/test/llm/unexpected-body.test.ts` 5 例——三种原话形态、取不到就空串（消息逐字不变）、
折行与截断、接线（真 `LlmClient` + 假 200/`{code,msg}`）；两个变异（不拼原话 / 只认 `msg`）均真红。

**不做**（有消费方再说）：响应头读取、按 provider 各带一张头表（配置面只有一份静态表）、
把 `dimension` 这类**编码规则**（base64(user+recordId)）收进 core——那是调用方的产品知识，
core 只提供「带上去」的通道。

## Out of Scope

- 流式 SSE（streaming.md，后续增强）。
- tool-call / function calling 解析。
- EventLog append / request step（上层）。
- 决策点体系（transport 之上）。
- **错误分类（类型化类别 + 策略）**：已另立 `spec/llm-errors.md`（2026-09-28，`G7-05` + `G7-08`）——
  本文档只负责「重试 / 退避 / fallback / 超时」的**机制**，分类表与溢出多形态识别在那边。

## Further Notes

- key 安全：`.env` 进 `.gitignore`；测试不读真实 key；smoke 测试本地跑且不入 pre-commit。
- 端点已实测：`/hub/v1/chat/completions` HTTP 200，deepseek-v4-flash 返回 `content` + `reasoning_content`。

## 演进：usage 解析单一来源 + 真 provider 载荷实测（2026-09-14）

> 这一节已迁出（2026-11）：正文见 `llm-transport-history.md`（同名小节）。

## 演进3：思考模式的 `reasoning_content` 未回传 → 上游 400（2026-09-15 真跑实测；**2026-09-16 已修**）

> 这一节已迁出（2026-11）：正文见 `llm-transport-history.md`（同名小节）。

## 演进：**上游把错误放在 200 的流里**（2026-09-19 用户实测「回复呢」驱动）

> 这一节已迁出（2026-11）：正文见 `llm-transport-history.md`（同名小节）。


## 追记（2026-09-20）：思维链在 `content` 里的**位置**——先想后答

用户实测反馈「思考为什么在底部」：渲染顺序 = `content` 数组顺序（`ui.ts` 历史渲染按数组 append），
而组装器把 reasoning **追加在末尾**（工具轮与正文轮两处）⇒ 定稿/刷新后「思考」掉到正文下面，
且与**流式那半截**自相矛盾（`liveThink` 先插、生成中思考在上）。

**改判：reasoning 是 `content` 的第一个分片**（阅读顺序=先想后答，与流式一致）。两处组装
（`request-step.ts` 工具轮 / 正文轮）都改；`to-llm` 侧不受影响（它按 `filter(isReasoningPart)`
取，与顺序无关——顺序是**呈现契约**，不是回传契约）。

**呈现层同时解耦**（`ui.ts`）：历史渲染改**两趟**——Think 块一律先画，再画正文/工具卡。理由：
既有历史会话的日志里 reasoning 仍是追加在末尾的（**日志是历史事实，不改写**），只按数组顺序渲染
会让老会话继续「思考在底部」；两趟渲染把新老数据一并正过来。

判据 +1（工具轮顺序专钉——两处组装各自写，别只钉一处）+ 翻面 2 处（runner 的 `content` toEqual、
ui 的单趟 `} else if (part.type === 'reasoning')` 改成两趟形状**并钉住顺序**）；变异 3 条
（`.scratch/thinking-order/`：工具轮退回旧序 / 正文轮退回旧序 / 页面两趟顺序颠倒）。

## 演进：缓存断裂归因（2026-09-21，G1-04）

> 这一节已迁出（2026-11）：正文见 `llm-transport-history.md`（同名小节）。

## 演进：请求体生成参数——「能显式配置」而不是猜（2026-09-28，`G7-03`）

> 这一节已迁出（2026-11）：正文见 `llm-transport-history.md`（同名小节）。

## 一、工具面变化：记进日志 + 模型侧本来就是当轮真相 + 收窄那档有显式说明

| 面 | 本仓现状（证据） |
|---|---|
| 变更**记账** | `prompt/system{tools, toolsFingerprint}` **只在变化时**追加（`request-step.ts:180-195`）—— 审计（「为什么这轮它没调 X」）与缓存归因（schema 在 token 流前部，一变就从那里起全失效）都要它 |
| **模型**看到的 | 每轮请求里的 `tools` 数组**就是当轮完整的一份**（不是增量、不是缓存下来的旧一份）⇒ 模型不会「拿着旧工具表去调一个新工具」；`system` 里那些「按在场工具渲染」的偏好（`hasTool(...)`）也跟着当轮面重算 |
| **中途收窄**（唯一一档） | **kick 轮**：plan 到点收走探索工具时，同时 append 一条 **`message/user` 的显式说明**（「[system 纠正] 本轮**不提供探索工具**：请直接产出计划并用 `exit_plan_mode` 提交」，`plan-guard.ts:135-145`）⇒ **并账注记里那句「模型不被显式告知工具增减」被当场证伪**（这是把「上游有没有」当成「本仓有没有」的第 N 次，一并如实记） |
| 页面/运维要不要专门的「工具面变更」呈现 | **不做**：日志里 `prompt/system` 事件带着 `tools` 数组，要 diff 自己读事件即可 —— 那是**页面**的事，没有消费方要求前不加机制 |

## 二、「可增量 fold 的 tool history」：先量，再谈换数据结构

本仓的 fold 是**每次请求全量纯折**（`foldToLlmMessages(fold state)`），而那条热路径**已经挂了慢操作探针**
（`measureSync('foldToLlmMessages')`，`G8-31`）。所以「要不要增量」是个**性能问题**，不是正确性问题 ——
**触发条件**：探针实测显示它在请求时延里占了大头（典型是会话很长时）→ 再谈增量 fold；
第一步是**量一次**（拿真会话的数字），不是直接给数据结构换血。

---

# 演进（2026-10-14 第 104 批）：Anthropic 缓存资产管理四件的裁定（`G1-02/06/07/23`，只读核对）

这四件是上游（claudecode）围绕 **Anthropic 显式缓存**做的「缓存资产管理」：`cache_edits`（API 层删旧
tool_result）、双 TTL 桶、保活 ping、以及「缓存已冷就别做缓存编辑」的短路顺序。本仓**都不做**，
但四件的理由各不相同（分开写，免得被当成一句「懒得做」）：

## 一、`G1-02` cache_edits —— **与本仓的硬不变式直接冲突**（不是取舍问题）

它的形态是「**在 API 层**删掉旧的 tool_result，但不改本地消息」—— 也就是说：**模型看到的历史 ≠
日志里的历史**。而本仓有一条硬不变式（`spec/llm-transport.md` 演进3 + `agent/request-invariant.ts`）：
**模型可见 ⟺ 已记录**，且每次请求都会**从日志独立重建**一遍再与真发出去的那份严格比对
（`DALUO_INVARIANTS=1`，G2-64 之后还多了一道「请求形状自证」）。cache_edits 会把这份比对**判红**
—— 它不是「要不要抄」的选择，而是**跑不到一起**。
本仓的等价物是**压缩**（改的是真相：append 一条 `compaction/summary`，投影随之变）—— 同样是「让历史
变小」，但走的是**唯一那条正路**（append 事件、fold 重算）。

## 二、`G1-06` 双 TTL 桶 —— 我们只挂**一个**断点，桶无从谈起

双 TTL（主对话 1h / 其它 5m）的前提是「有多个可独立设 TTL 的缓存断点」。而本仓的断点策略是
**最小显式断点**（`G1-03` 已落）：`withCacheBreakpoint` 只在**一个** message 级位置挂一个标记，
且只在**值得挂**的时候挂（`worthCacheBreakpoint`：前缀估算 ≥ `CACHE_BREAKPOINT_MIN_TOKENS`
= 1024 token —— 低于它挂上去只是白挂一个字段）。「桶」是当你有一堆断点时才需要的东西。
**触发条件**：真出现「多个独立前缀各需不同 TTL」的现场（那时先量它们的命中率与成本）。

## 三、`G1-07` 保活 ping —— 那是**花真钱的后台行为**，先量再谈

形态是「每 5 分钟发一次极小请求，维持 5 分钟 TTL」。它要真花 API 调用与 token，而收益是「用户挂起
一段再回来时缓存还热」。本仓现在**不主动花钱**，但**有账可查**：`session/cache-observability.ts`
（`G8-04`）从事件日志重算稳态命中率与异常信号，`G1-09` 又给了逐条 `cachedTokens` ⇒ 想判断「该不该
保活」不需要猜，**量一次就够**。
**触发条件**：`daluo cache`（/tokens 那条派生）显示「长会话里因为**空闲**导致的冷启动命中率下滑」
在成本里占了大头时再谈 —— 第一步是量（空闲时长分布 + 每次冷启动多花的钱），不是直接开一个后台定时器。

## 四、`G1-23` 「缓存已冷就别做缓存编辑」的短路顺序 —— 依赖 `G1-02`，随之不做

它优化的是 cache_edits 的调用顺序（先看缓存热不热再决定要不要编辑）。本仓没有 cache_edits（见一），
所以这条**无从谈起**；而「别在没价值时用缓存字段」这层意思本仓有 —— 就是 `worthCacheBreakpoint`。

**判据**：本条是纯裁定（无代码）。它引用的判据都在：`request-invariant`（模型可见 ⟺ 已记录，
每次请求真跑）、`cache-breakpoint`（阈值 1024 + `worthCacheBreakpoint`）、`cache-observability`
（稳态命中率 + 归因，`G8-04`）、以及逐条 `cachedTokens`（`G1-09`）。

---

# 演进（2026-10-14 第 106 批）：前缀缓存约束与回读标记四条的逐条核对

## `G1-01` 前缀缓存四约束 —— 三条逐字对上，一条**换了机制**

| 上游约束 | 本仓的对应物（证据） |
|---|---|
| 系统提示与工具定义**会话初冻结** | 形态是「**逐轮重算但只由会话内不变的输入构成**」（`spec/system-prompt.md` 决策 6）：env 只放 cwd（**起点根**，不是会变的当前目录）、platform、model、是否 git；`projectDocs` 与能力模块都随装配面走。**何时变是可观测的**：`prompt/system` 事件**只在内容或工具面变化时**追加（`request-step.ts`），于是「哪一轮换了前缀」在日志里查得到 |
| 动态上下文**只追加** | `context/injected` 事件（决策 7）：块**整块逐字去重**后 append，位置从此固定 ⇒ 请求是「日志的纯函数 + 只在尾部追加」。这条正是 `request-invariant` 能严格比对的前提 |
| 压缩**保留缓存锚点** | **换了机制**：本仓压缩**故意改写历史头**（那是它存在的意义），所以问题不是「保住锚点」而是「**值不值得炸**」——`compaction/reclaim` 闸**只裁不涨**、回收不够就**不提交**（省几百 token 却炸掉热前缀是负收益），并且把裁决与 estimate 四数**留痕**（`G1-32`/`G1-57`） |
| 历史**不修改不重排** | `freezeMessage`（冻结消息对象）+ `request-invariant`（每请求从日志独立重建、逐条严格比对，`DALUO_INVARIANTS=1`）+ 消息构造只做 append。**唯一**改写历史的地方就是压缩（append `compaction/summary` + 遮蔽），它自己也留痕 |

## `G1-40` 锚位拓扑不变量 + 前缀指纹/漂移检测 —— **四项都有，并补一条判据**

- **锚位拓扑**：断点挂在**最后一条有正文的 user/assistant** 上（`withCacheBreakpoint` 会**往回跳过 tool 消息** —— 把 tool 的字符串 content 改成内容块数组是**非法请求**），没得可挂就**原样返回**（不硬塞空文本块）；而投影是只追加的 ⇒ **断点位置随历史增长只会向前**。
- **前缀指纹**：`prompt/system{toolsFingerprint}`（工具面整体）+ `cache-break.ts` 的 `fingerprintPrompt`（每个工具的 schema **拆两半**：`descriptionHash:parametersHash`，为的是能点名「是哪个工具的**哪一半**变了」）。
- **漂移检测与归因**：`measuredCacheBreak` / `expectedDropReason` / `sinceLastAssistantMs`（命中掉下来的**归因**，不只是报个数字）+ `session/cache-observability.ts`（稳态命中率与异常信号）。
- **本片新增判据**（`packages/core/test/llm/cache-breakpoint.test.ts`）：**断点位置随历史增长只向前（不往回跳）** —— 回跳意味着「上一轮缓存好的那段前缀这一轮不再被声明」，缓存从那儿起全废，而这种事在代码评审里几乎看不出来。**变异 2/2 真红**（断点落回第一条 / 断点落在 tool 上）。

## `G1-35` 有损变换的回读标记 —— 三处各有**可执行坐标**，不共用同一个标记

| 有损变换 | 本仓的回读坐标 |
|---|---|
| 工具结果溢出 | `<persisted-output>` stub：**绝对路径** + 头尾预览 + 「用 `read_file` 读它」 |
| 读被预算截断 | `TruncatedReadEnvelope`：`nextOffset` / `totalLines` / `totalTokens` / `remainingLines` + `hint`（按坐标接力**无重叠无空洞**拼回全文） |
| 压缩 | `compaction/summary`：`summarySource` 四态 + `keepMessages` + **重注清单** + `attachmentsSkipped` |

上游要的是**一个**统一标记（`[artifact:X]`）；本仓是**三种形状、各带坐标**。好处是每种的读回动作都是**具体命令/字段**（不会让模型去猜一个抽象 id），代价是模型要认三种形状。**触发条件**：真出现「模型认不出某种回读坐标」（例如把 envelope 当正文接着推）→ 那时再看要不要收成一个标记，而不是现在就抽象。

## `G1-52` system prompt 作为 surface node（消掉「一个模型可见事实有两个家」）

---

# 演进（2026-10-14 第 108 批）：前缀经济六条的逐条核对（`G1-08`/`G1-10`/`G1-28`/`G1-29`/`G1-39`/`G1-51`）

② 的 G1 家族**最后一批**。三条本仓早已有等价物（写清形态差异），三条明确不做并给触发条件。
同批的 `G1-44`（符号级 Repo Map）落在 `spec/code-graph.md` —— 它有一条**真改动**（给 `confidence` 补消费方）。

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G1-08` 把缓存成本写成交互约束（模式 / Dial 中途不可改） | **我们不禁止切换，而是让切换不改写前缀**（同一个目的，更省）：模式状态（计划模式 / 目标 / 当前工作目录）一律走 **`context/injected` 动态块**（append-only + 整块去重，位置从此固定），而静态 system 里各模式**共享一份**（`PLAN_PROMPT` 在装配 plan 能力时出现，**不随激活状态改写**）；plan 的只读约束在 **dispatch 的 `mode`**（`tool-dispatch.ts`）与 policy 上，不靠改工具表。唯一**真会动工具面**的时刻是 plan 到点的**收窄**（`plan-guard.ts` 的 `plan-kick`），那一刻给模型一条**显式说明**（`[system 纠正] 本轮不提供探索工具…`），且断裂有归因（`cache-break` 点名 `system` / `tools`）。**触发条件**：真出现「会改写前缀的用户可见模式参数」（按模式的 system 模板 / reasoning 档）⇒ 照本条的做法：差异走动态块，或在切换点显式告知代价 |
| `G1-10` system prompt 静态/动态分块 + `cacheable` 标记（`cache_control` part） | **分块已在**（决策 6：静态 = 只由会话内不变输入构成；会变的走 `context/injected`，决策 7）。「cacheable 标记」的对应物 = **一个最小显式断点**：`withCacheBreakpoint` 挂在**最后一条有正文的** user/assistant 上，且 `worthCacheBreakpoint`（前缀估算 ≥ `CACHE_BREAKPOINT_MIN_TOKENS` = 1024 token）才挂 —— 它覆盖的正是 **system + 工具定义 + 历史**那整段前缀，所以**不给静态块单独打标记**（多断点才需要「桶」，那正是 `G1-06` 裁定过的形态）。**触发条件**：真出现「多个独立前缀各需不同 TTL」的现场 |
| `G1-28` 模型目录元数据（models.dev）带入上下文窗 / 成本 / 能力 | **配置驱动，不是内置目录** —— 且这是**已裁定的立场**（`spec/pricing.md`：价格随 provider / 地区 / 折扣变，内置即过期；`spec/budget.md:151` 同源）。能力位走**模型条目**（`models[].contextWindowTokens` / `vision`，模型条目优先于提供方条目）、成本走**定价表**（没配就**整块不出现**，不显示 `0`）。**触发条件**：真出现「用户被手抄窗口 / 价格卡住」的现场（第一步是量：有多少条模型条目是手抄的）⇒ 再接目录；落法要点**先定**：离线快照 + 版本 + fail loud，**不引**「每次请求上网查」那种后台行为 |
| `G1-29` 确定性上下文分片 + 只重渲染变化项（world_state `render_diff`） | **已在**：分片 = `ContextPart` 的种类（`context:date` / `context:skill` / `context:workspace` / `context:plan-mode` …，**每块独立标记** + 4000 字符上限）；「只重渲染变化项」= 块**整块逐字去重**后 append（`shouldInjectContext`：与最近 `CONTEXT_DEDUPE_WINDOW = 5` 条比，**相同、或是更长版本的前缀** ⇒ 不追加）⇒ 未变的块**不进请求、不占预算、不动前缀**，变化才产生一条 `context/injected`。判据在 `core/test/agent/prompt.test.ts`（去重窗口 8 条，含「`A+提醒` → `A`」那一幕来回）。**形态不同如实记**：上游是「重渲染时做 diff」，本仓是「**只在变化时追加**」—— 后者天然是日志的纯函数（`request-invariant` 每请求真跑） |
| `G1-39` 字段习惯化（IRF4 型置信度累积，稳定字段降频） | **不做**，三条理由：①本仓动态注入面**小、且按块去重**（同一字段不重复注入）⇒ 它要解决的那个「反复占预算」的形态**不存在**；②降频 = 同一字段**时有时无** ⇒ 前缀反复失效，省下的预算会被**重算的缓存**吃掉（净亏）；③它是「**注入面过大**」这一前提的补丁（上游是 75 个 runtime hook 汇聚）—— 本仓没有那个前提。**触发条件**：真出现「同一字段反复占预算」的**实测**（先量：`daluo usage` 的表层构成 + 逐块去重的命中） |
| `G1-51` 追加式上下文编辑（定向 omit / replace 某条 early entry，且不改历史） | **定向 omit 已在**（形态不同）：`compaction/summary` 的 `shadowedToolCallIds` **按 id 定向遮蔽**被压掉的 tool result、`keepMessages` 定保留窗口 —— 日志行**一条不动**（只 append），投影随之变。**`replace` 不做**：那是「**模型看到的历史 ≠ 日志里的历史**」，与硬不变式（模型可见 ⟺ 已记录 + 每请求从日志独立重建严格比对）直接冲突 —— 同 `G1-02` 的裁定。**触发条件**：真出现「只想摘掉中间某条大结果、且**不想付摘要那次调用**」的现场 ⇒ 那时加一个最小的「**只遮蔽、不摘要**」编辑（今天要走压缩 ⇒ 必付一次 summarize 且要过 reclaim 闸） |

本仓的形态是**二选一 + 两边都进日志**：

- **一个事实只有一个家**：静态（会话内不变：cwd=起点根 / platform / model / 项目规范）走 `prompt/system`；会变的那一份（当前目录、时间、计划文件路径、上下文用量……）走 `context/injected` 动态块 —— 由 `spec/system-prompt.md` 决策 6 的判据切分；
- **两边都在日志里**：静态进 `prompt/system`（只在变时追加）、动态进 `context/injected`（整块逐字去重）⇒ 「**模型可见 ⟺ 已记录**」这条硬不变式覆盖了两边（`request-invariant` 每次请求真跑）；
- 所以本仓**没有**「只在内存里的一家」（那正是上游要消掉的那个问题）。**触发条件**：真出现「同一个事实两处都在说、且两处漂开」的现场 → 那时按决策 6 的判据把它归到唯一一家。

---

# 演进（2026-10-14 第 122 批）：Provider 与模型工程二十六条（`G7` 收尾）

**两条真改动**：
① **`G7-07` `Retry-After` 三形态** —— 解析器扩展成：`retry-after-ms`（毫秒，**优先**）/ `retry-after`
的**整数秒** / `retry-after` 的 **HTTP-date**（与 `now` 的差；过去的时刻 ⇒ 0）；认不出才退避兜底。
理由是**退避纪律**：服务端说多久就等多久 —— 只认整数秒时另外两种会被当成「没说要」而落到指数退避
（可能更短 ⇒ 立刻再撞限流；或更长 ⇒ 白等）。判据 +3（三形态/过去时刻/认不出；**接线**：429 +
`retry-after-ms: 1` ⇒ 实测 < 300ms，而退避兜底 ≥500ms），**变异 3/3 真红**（不认 ms 头 / 不认 date / 秒不换算）。
② **`G7-34` 的「可诊断上下文」那半** —— HTTP 错误消息带上服务端 **request-id**
（`x-request-id` / `request-id`，排障时是唯一能对上服务端日志的把手），body 仍只截 200 字符
（**不整段回灌**：可能很长、也可能带不该进日志的内容）。判据 +1，**变异真红**。

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G7-01` 多协议适配层（Anthropic Messages / Bedrock Converse / Gemini / OpenRouter…） | **不做**：本仓只做 **OpenAI 兼容 `chat/completions`**（这是生态里最大的公约数：云厂商、网关、本地运行时都提供它）。**触发条件**：真接一个**只提供原生协议**的 provider（例如只给 Anthropic Messages / Bedrock Converse）⇒ 那时加**一个适配层**（而不是把协议分支散进 client），并先定「能力位怎么表达」（见 `G7-02`） |
| `G7-02` 把「协议」抽象成能力声明（请求/响应能力矩阵） | **形态不同**：本仓声明的是**能力位**（`vision` / `contextWindowTokens` / `charsPerToken`，模型级 > 提供方级 > env）+ **生成参数**（`maxTokens`/`temperature`/`toolChoice`，只写设过的键）；**没有**「请求/响应能力矩阵」（矩阵是**多协议**才需要的抽象，见 `G7-01`）。**触发条件**：真加第二个协议时一并做矩阵 |
| `G7-06` 传输层降级（WebSocket → HTTPS）+ 连接级无限重试 + 降级后重置计数 | **不做**：本仓的传输是 **HTTPS（fetch）**，没有 WebSocket 面可降级；重试是**有界**的（`maxRetries` + 指数退避 + jitter），「无限重试」与「该轮必须结束」冲突。**触发条件**：真出现「某个 provider 走 WS 更稳/更便宜」的实测 ⇒ 那时先说清「降级后哪些计数要重置、无限重试谁兜底」 |
| `G7-07` 重试延迟尊重服务端（`retry-after-ms` / 秒 / HTTP-date） | **已在（本片补全三形态）**：见上。判据：解析纯函数 + **接线为真**（429 带 `retry-after-ms: 1` ⇒ 实测 < 300ms，而未认该头会落 ≥500ms 指数退避） |
| `G7-09` 11 类错误分类器 → `retryable`/`delay`/`reconnect`/`maxRetries`/`stripImages` | **已在（10 类闭集）**：`LlmErrorCategory` = `context-overflow` / `rate-limit` / `server-overloaded` / `server-error` / `network` / `timeout` / `auth` / `stream-error` / `aborted` / `fatal`，每类给出**三个消费方各自的位**（`retryable` / `retryAfterMs` / `capacity`=换模型）。**如实记差异**：上游的 `reconnect`（连接级重建）与 `stripImages`（溢出时先丢图）我们不做 —— 前者没有长连接，后者我们用**压缩后重试**（`context-overflow` ⇒ 压缩 + 重试，而不是丢图）。**触发条件**：真出现「丢图比压缩更划算」的实测 |
| `G7-11` 并发一致性打分（conformance scorecard：多提供商行为对齐） | **不做**：要给「多提供商行为对齐」打分，先得有**跨提供商的一致性用例集**（同一提示在不同 provider 下的可接受差异是什么？），而本仓今天只有一个协议面。**触发条件**：真接第二个协议/provider 家族后，出现「行为差异导致上层要分叉」的实测 |
| `G7-12` 多 provider 预设与自定义端点（7 家预设 + 任意 OpenAI 兼容） | **一半已在（形态不同）**：**任意 OpenAI 兼容端点** ✓（用户配置 `providers[]`：baseUrl/apiKey/model/models[]/能力位，加当前 provider）**+ 探测**（`G7-10` 的清单 → 最小补全 → 视觉真测）；**内置 7 家预设** ✗（预设会过期，且用户一次配置就够）。**触发条件**：真出现「新用户配第一家的门槛太高」的实测 ⇒ 那时加**预设**（一个按钮填 baseUrl+模型名），而不是内置模型清单 |
| `G7-13` OAuth PKCE / 设备码登录 + token store（0600）+ refresh | **不做**：要真 IdP 与本地回调/设备码流程；本仓凭据是**用户配置 + env**（配置文件权限由用户/系统管）。**触发条件**：真接一个**只支持 OAuth** 的 provider（与 `G6-65` 的 MCP OAuth 同源）⇒ 那时先定 token 存哪、怎么刷新、失败怎么让人看见 |
| `G7-14` 本地模型发现（LM Studio 自动枚举）与 Ollama 等本地运行时接入 | **形态不同**：本仓不需要「发现」——本地运行时若暴露 **OpenAI 兼容端点**，用户配一条 provider 即可，`provider-probe` 会**真探**（清单 → 最小补全 → 视觉）；**不特判** LM Studio/Ollama（特判=多一套「它现在监听哪个端口/什么版本」的猜测）。**触发条件**：真出现「本地运行时没有 OpenAI 兼容面」的实例 |
| `G7-15` 系统 keyring 存储凭据 | **不做**：要原生依赖（各平台 keyring API）；今天的落点是**用户配置文件 + env**（配置文件权限问题由用户/系统处理）。**触发条件**：真出现「明文凭据不被安全审查接受」的实例 ⇒ 那时加 keyring **并保留** env/文件两条件（CI 里没有 keyring） |
| `G7-16` 订阅态登录与第三方代理接入（ChatGPT 订阅 / cc-switch） | **形态不同**：本仓按**API key / 自定义端点**接；订阅态登录（借用户自己的订阅额度）是**另一个产品的授权面**（涉及账号条款与风控）。**触发条件**：真出现「用户只有订阅、没有 API key」的实例 ⇒ 那时单独评估条款与风险，不悄悄接 |
| `G7-17` 模型路由四因素（任务类型 / 上下文长度 / 精度要求 / 成本约束） | **形态不同**：模型**按声明选**（会话模型 / 角色 `model` / 席位 `model`），**不做自动路由** —— 自动路由要先给「什么算同一类任务」下定义，错了还难查；而**上下文长度**那一维我们**已在**（按模型窗口取压缩预算，`G5-57`）。**触发条件**：真出现「同一批派活里不同任务类型该用不同模型」的实测（与 `G5-55` 同源） |
| `G7-18` `reasoning effort` 路由（长任务稳定性手段） | **不做**：LLM 层**没有该参数**（`G7-03` 的生成参数面只做 `maxTokens`/`temperature`/`toolChoice`）。**触发条件**：真需要「同一模型不同推理档」（与 `G5-13` 同源）⇒ 先给 LLM 层加参数并定「怎么记进请求事件」 |
| `G7-19` 模型能力卡 + 从工具调用序列反推任务类型 + 路由指标 | **不做**：见 `G7-17`（无自动路由）；「能力卡」的**有用那半**已在（模型条目声明的 `contextWindowTokens`/`vision`/`charsPerToken` + 探测报告）。**触发条件**：真做路由时，能力卡与路由指标一起做 |
| `G7-21` 分模型成本统计（`total_cost_usd` 与分模型成本，并诚实标注是客户端估算） | **已在**：`costForEvents` 给出 `CostBreakdown.byModel`（每模型花费 + 请求数）+ `unpriced`（**未定价的模型与轮数如实列出**），`daluo usage` 用 `formatCost` 打印「按模型」明细；口径写明是**客户端按定价表估算**（不是服务端账单）。判据：`core/test/session/pricing.test.ts` + `cli/test/usage.test.ts` |
| `G7-22` 成本追踪按角色记账 + 定价常量 + 免费分支 | **半在**：**按会话/按模型** ✓（`sumUsage` + `byModel`），**按角色/子代理** ✗（每个子运行有自己的日志 ⇒ 逐份 `daluo usage` 能算，但没有 run 内汇总视图 —— 与 `G5-37` 同源）；**定价常量** ✗（配置驱动，`spec/pricing.md` 已裁定「内置即过期」）；**免费分支** ✓（没配定价 ⇒ 整块成本**不出现**，不显示 0）。**触发条件**：真出现「一次 run 超预算、说不清哪个角色烧的」 |
| `G7-23` 视觉桥接（主模型不支持图片时配专用视觉模型）+ 桥接失败必须明确提示 | **形态不同（有意不桥接）**：未声明视觉 ⇒ **一张图都不发**，并留一句「N 张未随请求发送：当前模型未声明视觉输入」；**不**另调一个视觉模型转述（多一次调用 + 转述会丢信息，且「转述者」也会被注入）。**触发条件**：真出现「用户只有非视觉模型、但必须看图」的实例 ⇒ 那时做**显式**的桥接（把转述结果标记成「由 X 模型转述」），不做静默替换 |
| `G7-24` 模型目录元数据（models.dev 带入上下文窗/成本/能力） | **同 `G1-28`（同一件事的第二次记录）**：**不内置目录**（配置驱动 + 探测，理由：目录会过期）；**触发条件**同 `G1-28` |
| `G7-25` 流式协议的事故级处理（200 里塞 error 帧 / 网关不认 `stream` 回落非流式 / 头不说 SSE 但体是 SSE…） | **已在（有深）**：`client.ts` 的流式路径逐条处理过这些（`LlmStreamError` 把「200 里的错误帧」类型化；四种流形态的判别与回落；分帧按字节）。判据：`llm/streaming.test.ts` + `framed-transport` 的判据族 |
| `G7-26` 流式 idle watchdog（超时旗子钉死 race 抖动） | **已在（有深）**：单块间隔超 `streamIdleMs`（缺省 90s）即 abort 并报 `LlmTimeoutError`；旗子（flag）区分「idle 超时」与「外部 abort」两种来源。判据：`llm/streaming.test.ts` |
| `G7-27` 收尾「五样全空 → fail loud」不落空消息 | **已在（有深）**：五样（content / reasoning / tool_calls / usage / finish_reason）全空 ⇒ **抛**，不返回空成功。判据同族 |
| `G7-28` structured output：schema 校验 + 把校验错误回喂重试 + 不返回 undefined | **已在（有深）**：`parseStructured`（剥围栏 → JSON → zod）+ 失败回 `{ok:false, 原因, 原文}`（**不回 undefined**）；**回喂重试**在调用方按需做（guardian/auto-memory 各自定 fail 语义）。判据：`llm/structured.test.ts` |
| `G7-30` 模型文件/元数据目录由生成器产出（导出 JSDoc 等新鲜度门） | **形态不同**：本仓「由真实 boot 导出的目录」是 **`daluo tools`**（工具目录从装配导出，`G2-26`）；模型侧目录**配置驱动 + 探测**（`provider-probe`）。**触发条件**：真出现「文档/目录与实现漂移」的实例 ⇒ 那时加**生成器 + 新鲜度门**（照 `check:*` 那套闸的做法） |
| `G7-32` provider 原始流事件出口（扩展 / 诊断看得到原始 chunk） | **形态不同**：本仓的流出口是**解析后的增量**（`onModelDelta`：文本/思维增量）+ `--debug` 四类 + 慢操作探针；**没有**「把 provider 的原始帧原样透给扩展」这一层（原始帧里带协议细节，透出去就把兼容层泄漏成了契约）。**触发条件**：真出现「要在扩展里看原始帧排障」的实例 ⇒ 那时加**只读诊断出口**（并写清它不是契约） |
| `G7-33` mid-stream 断连兜底（非流式重发 + 定向丢弃半截消息） | **形态不同**：**200 里的错误帧**（`stream-error`）**不重试**（重试无用，已类型化）；**传输层**错误可重试（`network`）；**没有**「流中断 ⇒ 改非流式重发」这一招（那会让同一次请求的**计费与副作用**难以说清），也**没有**「定向丢弃半截消息」（半截的**日志**由 torn-tail 处理，那是另一层）。**2026-10-31 补（上游复盘 wave-agent `2a60e49fd`）：完成标记缺失的检测已落**——有产出但既无 `finish_reason` 也无 `[DONE]` 就干净 EOF ⇒ `LlmStreamError`（`stream-error` 族，fail loud、不重试、不落 assistant 事件）；**只检测、不自动重发**（重发仍按下面的触发条件先量中断率与代价）。**触发条件**：真出现「流中断导致整轮白跑」的实测 ⇒ 那时先量（中断率与代价），再谈重发策略 |
| `G7-34` 失败时的可诊断上下文 + 统一脱敏口径（request-id / 限流余量 / 脱敏后的头体） | **半在（本片补 request-id）**：HTTP 错误消息带上服务端 **request-id**（排障唯一把手）+ body 截 200 字符；**未做**「限流余量」（`x-ratelimit-*` 头没读）与「头体的统一脱敏渲染」。**触发条件**：真出现「排障时缺限流余量」或「要一份可分享的失败快照」的实例 ⇒ 那时一起做（脱敏口径照 `env-scrub` 的「白名单 + 每条理由」） |


---

# 演进（2026-10-21）：`P1-36` 工具定义字节稳定 —— 第一轮取证说**不加静态闸**

> ⚠ **本节结论已被同日第二批判翻**（闸加了）。保留原文是为了留下取证过程与那次判断失误的现场，
> 现行结论见节末「修订（同日第二批）」。

`P1-36` 要的缺件是「『description 不含动态量』的闸」：怕有人把时间戳/路径/版本号拼进工具描述，
导致工具面哈希每轮都变 ⇒ 前缀缓存从工具面那儿起全废。

**取证**：扫 `cwd/.daluo/sessions` 的 **78 个真实会话**、1090 条 `message/assistant`、1253 条
`tool/result`：

| 指标 | 实测 |
|---|---|
| prompt 总 token | 260,579,577 |
| 命中缓存 token | 258,101,504 |
| **稳态命中率** | **99.0%** |
| `prompt/cache-break` 事件 | 6 条 |
| 其中 `tool-schema` / `system` / `tools` / `model` | **0 条** |
| 其中 `history-rewritten` | **6 条**（全部是压缩改写历史头，那是压缩存在的意义，不是缺陷） |

单会话最长 469 轮仍是 **99.7%**。命中率低的几个都是 1–2 轮的短会话（首轮没有前缀可复用，正常）。

**结论：不加「description 不含动态量」的静态闸**，三条理由：

1. **没有可观测的伤害**：250M+ token 的真实流量里，工具面断裂 **0 次**。加一道永远绿的闸，
   收益全是假想的。
2. **静态闸本来就抓不准**：扫字面量只能看到 `${...}` 里写了什么，抓不到「运行时拼进去的
   `process.cwd()`」。真正能抓的是**同配置两次装配的逐字节比对**，而本仓的装配面是
   「逐轮重算但只由会话内不变的输入构成」（见上文 `G1-01` 那条），两次必然相同 ——
   那条判据同样永远绿。
3. **运行时归因已经在跑，而且更强**：`cache-break.ts` 的 `fingerprintPrompt` 把每个工具的
   schema **拆两半**（`descriptionHash:parametersHash`），真断裂时能点名「哪个工具的**哪一半**变了」，
   并且落成 `prompt/cache-break` 事件。真实会话里它已经写出了 6 条（全是 history-rewritten）。
   **一道静态闸能提供的信息，严格弱于这个已在运行的检测面。**

**顺带记下的一个事实**（供以后判断用）：工具描述里的模板插值全是**常量**
（`${TASK_LIST}` / `${BASH_DEFAULT_TIMEOUT_MS / 1000}` 这类工具名与数值），
唯二按配置切换的是 `memory.ts` 的 `scope` enum（有无 `global`）——那是**能力位声明**，
会话内稳定，属于有意为之。

**什么时候该重估**：真出现一次 `tool-schema` 断裂（日志会点名），或者工具装配面变成
「按轮变化」（如插件每轮热加载）—— 那时第一条理由就不成立了。

### 修订（同日第二批）：闸**加了** —— 上面第 2 条理由的前提是错的

这一节「不加」的结论已被推翻，只推翻一条，理由是取证错误而不是偏好变了：

- **第 2 条作废**（「静态闸本来就抓不准」）。它写的是「扫字面量抓不到运行时拼进去的 `process.cwd()`」——
  但静态闸不必是**正则扫字面量**。`scripts/check-tool-definitions.ts` 走 **TS AST**：
  `` description: `当前目录 ${process.cwd()}` `` 里 `${}` 的**表达式部分**就是 AST 上的
  `PropertyAccessExpression(process.cwd)`，正中禁用名（变异 ① 实测：往 `read_file` 描述里插一句 ⇒
  闸 `exit 1` 并点名 `read-file.ts:87 process.cwd`）。也就是说动态量只可能来自「代码里写了环境量」，
  而这**恰恰**是静态扫描看得见的那一类；上一轮把「静态闸」默认成了「扫字符串」，是判断失误。
- **第 1 条仍成立**（250M+ token 里工具面断裂 0 次）。所以这条闸的性质是**防未来**、不是**修现在**：
  它买的不是「命中率提升」，而是**时点**——改坏的那一行在 `pre-commit` 就红，而不是等线上命中率掉了再
  靠 `prompt/cache-break` 反查。
- **第 3 条仍成立且不冲突**：`cache-break.ts` 的 `perToolHashes` 信息更强（能点名哪个工具哪一半变了），
  但它只能事后归因，且不知道「作者刚写了什么」。两者互补。
- **顺带一并作废的还有「两次装配逐字节比对」**（第 2 条里被当成「真正能抓的」那条）：它在本仓是
  **结构性恒绿**——`daluoTools` 是**模块级单例**，两次装配拿到同一批对象，指纹必然相同。
  实测：把 `read_file` 描述改成 `process.cwd() + '…'`、甚至 `process.chdir` 换掉进程 cwd 之后，
  那条判据照过。已删，留注释在 `tools-catalog.test.ts`。

**撤闸的成本**（留着备查）：删 `scripts/check-tool-definitions.ts` + 注册表去掉第 14 条 +
`MIN_注册表` 改回 13 + `package.json` 的 `check:tool-defs` 与 check 链各去一处 + 删 9 条判据。
细节见 `spec/tool-registry.md` 的「工具定义的字节稳定有了静态闸」演进节。

## 演进：多协议适配层 —— **单协议是选择，不是缺口**（`P1-24` 取证，2026-10-21）

> 这一节已迁出（2026-11）：正文见 `llm-transport-history.md`（同名小节）。

## 演进：`response_format` 做成**手动开关**（2026-10-22）

> 这一节已迁出（2026-11）：正文见 `llm-transport-history.md`（同名小节）。

## 演进：非流式**响应体**也受超时约束（issue #52，2026-11-19）

**问题**：超时只盖到「拿到 Response」——`fetchOnce` 在 `doFetch` 返回后 `finally` 就 `clearTimeout`，
而 `completeOnce` 的 `await response.json()` 在那之后。provider 发完响应头再挂住 body ⇒ fetch 不返回、
定时器已失效 ⇒ 本次 run **永久挂起**（工具密集任务只能等外部 kill）。流式路径不受影响（有 idle watchdog）。

**做法**：`LlmClient.读响应体()` 给 body 消费加同一条超时——到点先 `response.body.cancel()` 释放连接，
再抛 `LlmTimeoutError`（与非流式首字节超时同档、**不可重试**：重试一个已卡住的 provider 只会把挂起拖成 N 倍）。
流式路径**不动**（其整体超时只盖首字节、正文 stall 由 watchdog 兜，见上文演进节）。

**边界（如实记）**：这是「body 总时长」超时，不是首字节超时（header 时间 + body 时间各自可到 `timeoutMs`）；
`response.body.cancel()` 释放 socket，但已经进入流式解析的路径仍归 watchdog 管。

**测试**：`packages/core/test/llm/llm.test.ts`（假 fetch 返 200 + 永不 close 的 `ReadableStream` ⇒
`LlmTimeoutError` 在超时附近结束；正常 body 对照不被误伤）。
