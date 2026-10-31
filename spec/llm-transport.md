# LLM transport v1（环境配置 + 非流式 chat.completions）

> 状态：**accepted（已实现，typecheck 0 错 + env/client 单测 11 用例全绿 + smoke 文件落盘真跑通过）**。tech-stack 定案：自研 transport（fetch + 手动解析，不引 AI SDK）。真实协议判据的验证点。
> 目标端点（已实测确认）：`https://ai.yunxinapi.com/hub/v1/chat/completions`（OpenAI 兼容，Authorization: Bearer，model `deepseek-v4-flash`，HTTP 200 + 标准 chat.completion 返回）。
> 实现落 `packages/core/src/llm/`。真实冒烟（2026-09-07 用 .env 真实 key 打 hub）：content + reasoning_content + finishReason + usage 全解析成功；`llm.smoke.test.ts` 已落盘，无 key 环境 skipIf 自动跳过。


## 演进：`DALUO_LLM_CONTEXT_WINDOW_TOKENS`——上下文窗口由客户声明（2026-09-15 用户裁定）

**为什么放在 provider 配置里**：上下文窗口是**模型/提供商的属性**（换 provider / 换模型就变），
所以它和三键（BASE_URL / API_KEY / MODEL）是同一类东西，应当**在配置提供商时一起声明**，
而不是由产品猜一个值。可选旋钮模式沿用 `DALUO_LLM_TIMEOUT_MS`（同样的 zod 可选字段 + `.transform`）。

- 未声明：`LlmConfig` **不含** `contextWindowTokens` 键（保持 v1 三键契约，既有 `toEqual` 不破）；
  消费方（压缩预算）自行回落到保守兜底（见 `spec/compaction.md`）。
- 非法（0 / 非数字）：zod **fail loud**（沿用三键口径）。
- 存储链：与三键同链（`process.env > 用户配置 > 项目 .env`）；`daluo config` 会问它（可留空）。

**动机（真跑事故，详见 `spec/compaction.md` 活锁改判节）**：旧产品默认窗口 64k 使压缩触发阈值只有 31k，
一个「读本仓源码写长文档」的任务每轮都压缩、91% 的读取是重复读，200 轮跑满预算而写文件 0 次。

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
DALUO_LLM_BASE_URL=https://ai.yunxinapi.com/hub/v1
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

> **显式断点（2026-10-14，`G1-03`）**：上面那张实测表里，`claude-opus-4-6` 是**唯一 0 命中**的一家，
> 原因写在表下 —— *「Anthropic 的 0 不是不支持，是没人打断点」*。本片把断点做出来：
>
> - **只在要断点的路线上挂**（`DALUO_LLM_CACHE_BREAKPOINTS=1`，**缺省关**）：DeepSeek / OpenAI 系是自动前缀缓存，
>   对它们插 `cache_control` **没有收益**（spec 原话「别把断点式当通用解」）；在 `G7-01`/`G7-02`（路由能力声明矩阵）
>   落地前，声明只有「用户显式开」这一种形态。
> - **只挂一个、且挂在最后一条有正文的 user/assistant 消息上**（KV 理由）：断点语义是「**到此为止**整段前缀可缓存」，
>   放在增长点的尾部 ⇒ 下一轮的长前缀命中上一轮写下的那一段；**放多个**只会增加写放大与失效面，没有额外读收益。
>   **尾巴是 `tool` 消息时往回找**：`tool` role 的 content 在 OpenAI 形状里是纯字符串，改成内容块数组是**不合法请求**。
> - **低于最小可缓存前缀（1024 token）不挂**（挂了只是白挂字段）；本仓静态 system + 工具面通常远超它。
> - **它只是线上形状**：装饰只作用于**发出去的那一份**，**不进指纹、不进日志、不进 fold**（否则每轮指纹都变，
>   断裂归因会天天报假阳）。判据直接钉「日志里一个 `cache_control` 都没有」。
> - **边界（如实记，实测形态）**：标记随尾部移动 ⇒ **上一轮被标记的那条消息会从内容块数组退回字符串**。
>   Anthropic 把 `"s"` 与 `[{type:text,text:"s"}]` 视为**同一内容**（断点字段不进缓存键），故前缀语义不变；
>   **但若某个网关按原始 JSON 哈希**，这条就会破坏前缀。**触发条件**：实测命中率下降且归因指向那条消息。
>   本仓的 E2E 判据按「**去掉标记 + 单文本块归一成字符串**」后比前缀（判据本身也把这个假设写在注释里）。
> - 判据：`core/test/llm/cache-breakpoint.test.ts` 5 条 + `core/test/agent/cache-breakpoint-e2e.test.ts` 3 条
>   （开 ⇒ 恰好一个 + 日志里零个 / 关 ⇒ 零个 / 移动的标记不弄坏前缀）。

**为什么单独立一节**：这件事**只有一条杠杆**——provider 的前缀缓存按**逐 token 前缀**匹配，
于是「省不省」几乎全由**客户端怎么组织请求**决定，而它此前在 daluo **没有任何判据**（架构上是对的，
但没人钉住 ⇒ 任何「就地改历史」的改动都能悄悄把它弄坏）。上游把它做成成文规则 + 活体判据
（dsh `core/agent-loop/README.md:158-160` 的 KV Cache 规则、`tests/request-cache.e2e.ts` 拿真 key 断言
「第一条之后每次请求 `cacheReadTokens > 0`」；codex 走另一条路，见下）。

**本仓实测**（2026-09-21，`ai.yunxinapi.com/hub/v1` → `deepseek-v4-flash`；探针脚本见 TODO）：

| 场景 | prompt | cached |
|---|---|---|
| **前缀中间改一个词** | 769 | **0**（就地改前缀 = 全失效） |
| daluo 真跑一次工具往返（第 2 轮） | 15055 | **14848**（98.6%） |
| 同前缀 + 尾部追加，前缀 **7.2k token** | 7252 | **7040**（97.1%） |
| 同前缀 + 尾部追加，前缀 **28.8k token** | 28852 | **28672**（99.4%） |
| 同前缀 + 尾部追加，前缀 **760 token** | 768 | 512（67%） |

**命中率随前缀规模收敛（这条要记住，别被短 prompt 骗）**：命中按**缓存块**对齐（512 = 64×8）
且**尾部本来就新**——这两项在短 prompt 上占比极高（760 token ⇒ 67%），
在真实会话规模上只是零头（7.2k ⇒ 97%；28.8k ⇒ 99.4%）。**「67%」不是 provider 弱，是 prompt 太短。**

**跨模型实测（2026-09-21，同一探针；前缀约 6–7k token ⇒ 已越过块对齐与最小可缓存长度）**：

| 模型 | ① 冷启动 | ② 同前缀+追加 | ③ 再追加 | 该家有没有前缀缓存 |
|---|---|---|---|---|
| `deepseek-v4-flash` | 0/6024 | **5888/6032（98%）** | 5888/6040（97%） | 有 |
| `deepseek-v4-pro` | 0/6077 | **6016/6085（99%）** | 6016/6093（99%） | 有 |
| `MiniMax-M3` | 128/5645 | **5644/5660（100%）** | 5659/5675（100%） | 有，很积极 |
| `gpt-5` | 0/7570 | **7552/7584（100%）** | 7552/7598（99%） | 有（自动、≥1024 对齐） |
| `glm-5.2` | 0/6268 | **0/6276** | **6144/6284（98%）** | **有**：② 还没命中、③ 命中 ⇒ **写入有预热延迟** |
| `kimi-k3` | 无字段 | **5888/6128（96%）** | 5888/6166（95%） | 有（首轮字段缺失，从第 2 轮起有） |
| `qwen3.6-max-preview` | 无字段 | 无字段 | 无字段 | **不可观测**（连字段都不给） |
| `claude-opus-4-6` | 0/10952 | **0** | **0** | **一条不命中**（11k 也不给 ⇒ Anthropic 要显式 `cache_control`，没人打） |

⇒ 三条推论：①**「别改前缀」这条纪律在支持缓存的各家上都能兑现**（DeepSeek 系 / MiniMax / gpt-5 / GLM / kimi）；
②**只有 qwen 是"不可观测"**（无字段）——**不是"不支持"，是我们看不到**；
③**Anthropic 的 0 不是"不支持"，是没人打断点**——把上文「显式断点」那条从文档说法变成**本链路实测**。
**记账更正（同日）**：本表第一版用的是 **760 token 的短前缀**，据此得出「GLM 有字段但零命中 ⇒ 纪律白搭」
与「kimi 不可观测」——**两条都错**（短前缀的块对齐假象 + kimi 当时 429 限流）；
长前缀重测后 GLM/kimi 都命中 96–98%。教训与上面那条同源：**报命中率必须同时报前缀规模**。
**因此「注入进日志」（`spec/system-prompt.md` 决策 7）的收益只在前三家兑现**，优先级按"主力用哪家"定；
本仓主力是 `deepseek-v4-flash` ⇒ 做。

⇒ 网关**透传** DeepSeek 的缓存指标（`prompt_tokens_details.cached_tokens` 与 `prompt_cache_hit_tokens`），
`cachedTokens` 这条观测面在真实链路上有信号（`cli/src/usage.ts` 已打 `cache N (%)`、网页侧画命中率）。

**规则（谁动了这几样，命中就断）**：
1. **静态 system 必须逐字节稳定**（会话内）。daluo 已有的纪律正是为它：`task`/`extraSystem` 移出 system
   （`58a19d7`）、`date` 走动态块（`spec/system-prompt.md` 决策 2/6）、**项目规范文件**放静态前缀
   （工作区内不变 ⇒ 相容；中途改文件会让缓存从 system 那一段起失效，`prompt/system` 事件会多落一笔）。
2. **工具 schema 是前缀的一部分**：变了就从那里起全部失效 ⇒ 任何"另发一次请求"的辅助调用
   （压缩摘要等）要**照传同一份 tools**，否则前缀从 tools 那段就断。
   **现在它也留痕了**（2026-09-21）：`prompt/system` 事件多两个**可选**字段 `tools`（这次真发出去的
   **工具名清单**，顺序=发送顺序）与 `toolsFingerprint`（schema 全文指纹），只有内容或指纹**变了**
   才追加一条（`agent/request-step.ts`；该事件本身的来源见 `spec/web-ui.md` 决策 49）。补两件事：
   ①**审计**——"为什么这轮它没调 X"从前查不出来（日志里没有当轮的工具面）；
   ②**归因**——schema 一变 cache-read 就该下降，现在日志里能把那次下降与它对上。
   记的是 **plan-kick 收窄之后**的最终那一套（那才是真发出去的）。
3. **动态 context 块的位置要稳定**：daluo 每次把它注入成**独立的 user 消息**、定位「最后一个 user 消息之前」
   （`context-block.ts`）——在一个 turn 的工具循环内位置不动 ⇒ 前缀可复用；
   **跨用户轮**它会前移（上一次那处不再有块）⇒ 从块的位置起断一次（这是设计的固有代价，非 bug）。
4. **历史只能追加**：消息由纯函数从 append-only 事件日志 fold 出来（`to-llm.ts`），
   **压缩是唯一的例外**——它按设计重写历史头（`compaction/summary` 替换旧消息），前缀就此重置。
5. **派生历史冻结**（2026-09-21 补）：`foldToLlmMessages` 的返回**整体冻结**（数组 + 每条消息 +
   `content` 数组与其中的块 + `tool_calls` 数组与各项），就地改历史**当场抛**——把「不该就地改」变成
   「改不了」（上游 dsh 同款：`2026-07-05-reconstructable-requests.zh.md`「通过投影变异已记录的历史是
   不可表达的（会抛异常）」）。类型也如实收窄成 `readonly ChatMessage[]`——而 `tsc` 立刻证明
   **现有调用方没有一个在就地改它**（都靠拷贝/展开）。判据：`prefix-cache.test.ts` 的冻结那条；
   **变异**（去掉外层冻结）⇒ 那条红。

**压缩摘要复用暖前缀**（`session/compact-prompt.ts` + `request-step`）：摘要的输入是**整份历史**，
是会话里最贵的一段，而压缩恰在最贵时触发。旧写法（另拼 system + 把历史拍平成文本）**必然 0 命中**；
现在改成「**与主请求逐字节相同的消息序列 + 尾部一条指令**」（上游 dsh 同款做法），
且调用前**先注入 context 块**（否则前缀在块的位置就断——这条是实测出来的，不是想出来的）。
工具 schema 照传、靠指令约束不调用；真调了 ⇒ 拿不到正文 ⇒ 回落 `ruleSummary`。

**三条路子的差别（别照搬）**：DeepSeek 是**自动前缀缓存**（唯一杠杆 = 前缀稳定 + 块粒度 ~64 token）；
Anthropic 是**显式 `cache_control` 断点**（要标点）；OpenAI 是**自动（≥1024 token）+ 可选
`prompt_cache_key`**，而 codex 另走一条：用 Responses API 的 `previous_response_id` 把前缀**交给服务端持有**
（客户端只发增量 ⇒ 不需要客户端的 append-only 纪律）。⇒ **别把「断点式」当通用解**：对 DeepSeek 这类
自动缓存，插断点不会带来收益，能做的只有前缀稳定（这条也与「通用适配对 DeepSeek 提升不大」的观察一致）。

**判据**：`core/test/agent/prefix-cache.test.ts` 4 条（①日志 append ⇒ 消息序列 append；
②工具循环第 2 次请求以第 1 次为前缀 + 正向对照块在场；③摘要请求同 system/真消息/同 tools；
④摘要以前一次主请求为前缀）+ **活体** `prefix-cache.smoke.test.ts`（真 key 断言工具往返第二轮
`cachedTokens > 0`；无 key 自动 skip，不进 pre-commit）。
**变异验证**：①把摘要恢复成「另拼一份 prompt」⇒ ③ 两条红；②压缩后不补回 context 块 ⇒ ③ 红
（这条一开始**没红**——暴露出「压缩后丢块」没人管，补了判据才算覆盖）。

### 请求不变式检查：从日志独立重建再比对（**缺省关**，2026-09-21）

上面的判据都有一处共同的盲区：它们**全都是「按同一份内存态再算一遍」**（比对基准与被比对象同源）——
对「**状态本身被就地改过**」这类失效不敏感。而「就地改历史」正是把前缀缓存悄悄弄坏的那一类改动
（本文件的实测：前缀中间改一个词 ⇒ 命中 0），`to-llm.ts` 的 `freezeMessage` 只挡住一部分形状
（它冻的是 `foldToLlmMessages` 的**输出**；fold 态本身没冻——本机实证 `state.messages[0].content = …` 改得成）。

**机制**（对齐 dsh `packages/core/agent-loop/src/invariant.ts`；原则见 dsh
`.agents/notes/implemented/architecture/2026-07-05-reconstructable-requests.zh.md`「模型可见 ⟺ 已持久引用」）：
每次请求在**即将发出去的那一刻**，`EventLog.restore(log.file)` 拿一份**全新日志**、纯投影
（`foldToLlmMessages` + `planToolImages`）重建一遍，与**真发出去的那一份**逐条 `JSON.stringify` 比。
独立重建的输入只有**文件路径**（API 刻意不收 `EventLog` 实例）⇒「按内存态再算一遍」这种退化在类型上
就写不出来。模块：`packages/core/src/agent/request-invariant.ts`（`rebuildMessagesFromLog` /
`requestInvariantViolation`（纯函数，返回第一处差异的一句话）/ `assertRequestRebuildable`）。

**决策 7 之后这条比对是严格的**：动态上下文块现在也是日志里的 `context/injected` 事件，折出来就在重建
结果里 ⇒ **不需要剥掉它**（这是决策 7 的收益之一）。反过来，这条严格比对本身就是「块真的进了日志」的
活体判据——把块剥掉再比，判据当场报差异。

**比对点与失败形态**：`request.messages.slice(1)`（去掉静态 system——它不在 fold 投影里，走 `prompt/system`
事件）对重建结果比。**fail loud**（抛错 + 「第 N 条不一致」+ 两侧内容 + 日志路径），不静默记一笔；
位置在 request step 的 `try` **之外** ⇒ `on/error` 决策点吞不掉它（对齐 dsh 那条「防短路监听器把检查
静音」的 `prepend`）。「请求不可从日志重建」是硬信号（模型看到过日志解释不了的内容），降级成告警就等于没测。

**开关：`RunInput.invariants` + `StepContext.invariants`，缺省关**（宿主 `DALUO_INVARIANTS=1` 开；
CLI 五入口 + server 每 run 一行接线，**与 `toolResultsDir` 同款**；子运行继承）。
**为什么不做成挂在 `before/request` 的插件**（dsh 是插件形状）：①该决策点是**同步** waterfall
（`hooks/decision-points.ts:80`，返回 `PendingRequest` 而非 Promise），而独立重建是**异步 IO**——插件在
这一层做不了；②插件拿不到日志路径（`PendingRequest` 只有 `messages`/`model`）。
**为什么必须 opt-in**：一次检查 = 一次全量 JSONL IO（restore + 全量重放）/ 每请求，属 dev/测试用的
诊断开关，不做产品缺省（dsh 那边同样是「被选用时才装」）。

**判据**：`core/test/agent/request-invariant.test.ts` 9 条（①纯函数 4：相等 ⇒ `undefined` / 改一条 ⇒
「第 N 条不一致」+ 两侧内容 / 少一条、多一条 ⇒ 「条数不一致」且指明哪侧多出；②端到端：mock LLM 真跑
一轮工具往返 + 块已进日志 ⇒ **每次请求在飞出去的那一刻**用记录下来的真消息调 `assertRequestRebuildable`
必须通过；③接线读的是**文件**：第 1 轮发出去之后把磁盘上那条 user 消息**等长**改掉（内存态不动、
dev/ino/size 不变所以 append 的身份校验照过）⇒ 开关打开时第 2 轮出发前当场报差异、关着时无人察觉；
④就地改 fold 态 ⇒ 旧判据（同一份状态再算一遍）看不见、独立重建报差异，以及变异对照两条）。
**变异验证**（三个变异体逐个真跑）：M-A 纯函数恒返回 `undefined` ⇒ 8 红/9；M-B 把接线换成「按活跃内存态
再算一遍」⇒ **加 ③ 之前全绿**（这条如实记：该形状仍能对上「插件改写 messages」那种分叉），补 ③ 后 1 红；
M-C 接线整段不调 ⇒ 2 红。
**活体复验**（真 key，`DALUO_INVARIANTS=1` 跑真实产品链路 `daluo run`）：3 次工具往返 / 4 次请求
**全部通过**（无一条因不可重建而抛），日志里 `context/injected` ×1 —— 即这条判据在真链路上也是绿的，
不是只在 mock 下成立。

**用量口径：保守 + 可见（2026-09-21）**。`BudgetState.tokens` 仍是**全价**累计（输入 + 输出）——
不因缓存命中就放宽预算（宁可早停，也不赌 provider 的计费口径；上游 dsh 是把 cached 从 input 里扣掉的，
**我们不跟**，并把这条差异记在这）。另**单独累计** `promptTokens` / `cachedTokens`，**只在撞预算时**
把命中率写进那条终止说明（provider 没报就不编、命中 0 也不加）。理由：用户看到「token 用超了」时，
得知道其中有多少其实是缓存命中——否则很容易误判成真烧了钱。
判据：`agent/budget.test.ts` 两条（有数据附命中率 / 没数据一个字都不加）。

**最低优先级：会话中途的 system 变化改成「追加 in-history」**（dsh 的 `systemPromptUpdate: 'in-history'`）。
理由三条（基于上面那张实测表 + 触发场景清点）：
1. **触发场景里没有一个真受益**：切模型 ⇒ provider 的缓存按模型分桶（换了就全没）；切工作区 ⇒
   文件与历史全变，复用无意义；**工具/schema 变化** ⇒ dsh 规则自己写明「从首个被改 token 起失效」，
   而 schema 在 messages 之前，追加救不了。
2. **唯一真受益的是「项目规范文件被改」**（system 变、历史不变）——但规范是**要被执行**的东西：
   留住旧 system 再追加一段「已更新」，等于让规则出现两个版本，模型可能照旧的做。
   **规则的新鲜度 > 这点缓存**。
3. 实测代价明确（改前缀 ⇒ 命中 0），但它**不常触发**（规范文件很少在会话中途改）。
⇒ 不引入这套机制（它换来的是「规则含糊」这种更贵的代价）。将来若真出现「system 频繁小改 + 历史很长」
的场景，再照 dsh 那条做。

**跨 provider 的可移植性：哪一层通用、哪一层按家（2026-09-21）**

一句话：dsh 那套能拿到高命中，**一半靠纪律（通用），一半靠 DeepSeek 的协议容忍度（不可移植）**——
而 **dsh 自己就是这么分层的**：`systemPromptUpdate` 挂在 **model info** 上（`llm/llm/src/types.ts`），
DeepSeek 适配器在自家 catalog 里声明它（`llm-deepseek/src/config.ts`，且只接受 `'in-history'` 这一个值），
序列化器按它分支（`llm-deepseek/.../messages/serialize.ts:58`）；而 `agent-loop/README.md:160` 的表述是
**只有当 call 声明了 in-history 时**才把变更追加在缓存历史之后——**没声明的路由退化成「就地替换 + 接受一次全失效」**。
⇒ 它不是「一套通用缓存设计」，而是「通用纪律 + 按模型能力声明 + 退化路径」三件套。
（另：`in-history` 依赖 DeepSeek「system 消息可出现在 messages 任意位置、以后者为准」这条容忍度，
`llm/llm/src/types.ts:379-383` 原文写着——**不是所有家都有的性质**。）

| 层 | 内容 | 可移植性 |
|---|---|---|
| **纪律** | 追加式推进 / 不逐轮临时注入 / header 与工具 schema 稳定 / 历史冻结 / 注入进日志 | **通用**：任何做前缀缓存的 provider 都吃这一套（Anthropic 也得前缀稳定，否则断点白打） |
| **协议** | DeepSeek：中途 system 消息被当**生效提示词**（in-history）；Anthropic：system 在**顶层字段**（messages 里表达不了）⇒ 只能打**显式 `cache_control` 断点**；OpenAI 系：自动匹配，而 codex 另走服务端状态（`previous_response_id`，见 `codex-rs/rollout-trace/.../conversation.rs`） | **不可移植**：把 in-history 抄到别家只会无效或报错 |
| **记账** | DeepSeek 把 cache 折进 `prompt_tokens`（适配器要扣）；Anthropic 缓存**写加价**、读便宜、还有 TTL/scope | **按家适配**（dsh 自己就写了折算适配器） |

**Anthropic 侧的真实工作量（claudecode 实读）**：`getCacheControl({querySource})` 打在 system 块与
**工具 schema** 上；有一条「**每请求恰好一个 message 级断点**」的位置纪律；而且他们专门写了
`src/services/api/promptCacheBreakDetection.ts`——拿**带断点的 system 块哈希**去**检测断点何时失效**。
⇒ 那边是「**主动标断点 + 盯它有没有被打断**」，不是「别改前缀就行」：工作量与失效模式都不同。

**daluo 的取法（三层，不是一套）**：①**学纪律层**（三家的唯一共同点，纯收益）；
②协议层做成**能力声明**（缓存类型 = 自动/显式、观测字段名、是否支持中途 system、写费/TTL），
**不建「通用断点机器」**——我们只跑 OpenAI 兼容面，没有可插的断点；③真接 Anthropic 那天再按它的规则
加断点与**失效检测**（`promptCacheBreakDetection` 当教材）。
**这一层不抄**：in-history 抄进来在别的 provider 上无效或报错——这也正是「通用适配层对 DeepSeek 提升有限、
自家那套换家就废」两种偏法的分界。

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

- **单一来源**：`parseUsage(raw)`（`llm/client.ts`）把 provider 原始载荷映射为本仓命名
  （`prompt_tokens`→`promptTokens`、`prompt_tokens_details.cached_tokens`→`cachedTokens`、
  `completion_tokens_details.reasoning_tokens`→`reasoningTokens`）；**非流式与流式都走它**——
  此前两处各写一份映射，加字段必然漏一处。
- **缺省不伪造**：`raw` 里既无 `prompt_tokens` 也无 `completion_tokens` → 返回 `undefined`
  （不写 `{0,0}`）；`cached_tokens`/`reasoning_tokens` 缺失 → 该字段不写。理由见 `spec/session-event.md` 演进节。
- **实测（真 endpoint，原始载荷）**：非流式在 `usage` 里带 `prompt_tokens_details.cached_tokens` 与
  `completion_tokens_details.reasoning_tokens`；**流式不带 `stream_options.include_usage` 也带 usage**
  （末块）。故 daluo **不主动加** `stream_options`——没有证据表明本 endpoint 需要，改请求形态属无据改动。
  **OpenAI 官方端点在流式下需要 `stream_options.include_usage` 才会回 usage**：若将来换 provider 后
  发现流式没账，读侧 `daluo usage` 会显示「N 轮无 usage 记录」（`requests` 与 `withUsage` 分开报正是为此），
  届时按现场证据再加——不提前猜。

## 演进3：思考模式的 `reasoning_content` 未回传 → 上游 400（2026-09-15 真跑实测；**2026-09-16 已修**）

站点编排那次真跑里，第二次 `verify_work` 调用**启动即失败**，回包是 hub 的上游错误（原文）：

```
HTTP 400 {"error":{"type":"upstream_error","code":"upstream_error",
 "message":"The `reasoning_content` in the thinking mode must be passed back to the API.",
 "request_id":"req_8536a098e5425da2", ...}}
```

- **事实**：该 provider 在**思考模式**下要求把助手轮的 `reasoning_content` 回传到后续请求；
  我们目前不回传（`to-llm.ts` 只映射 `role` / `content` / `tool_calls`）。
- **未核实**：为什么**同一 run 里另外两次同路径调用是成功的**，只有这一次 400——
  可能是「该轮 assistant 消息的 reasoning 非空」「provider 对多轮工具回环的分轮校验」或 hub 侧差异。
  要定位必须先取到**失败请求体 vs 成功请求体**的对照；**在拿到对照之前不改契约**（见 `CLAUDE.md` 红线：
  SessionEvent 契约是基座第一块石头，加字段要先改 spec + 测试）。
- **方向（未拍板）**：① 助手轮保留并回传 `reasoning_content`（需在 `message/assistant` 上加**可选**字段）；
  ② 对该 provider 关闭思考模式；③ 把「需回传 reasoning」做成 provider 配置项。

### 复核与修法（2026-09-16）

**先取对照**（原案要求的）：用真实 provider 试了 **8 种请求形状**——单轮/两轮工具回环、结尾是 `tool` /
追加 `user`、带正文的工具轮、`content` 为空串、流式、带与不带 `reasoning_content`——**全部成功，
今天的路由复现不出来**。错误类型是 hub 的 `upstream_error`（上游校验），所以「只在那一次出现」
最可能是**上游侧差异**，不是我们的请求形状。

**既然复现不了，就不假装复现**：按 provider 的**错误原文**实现一个假 provider 当**回归样本**——
它在「历史里最后一条带 `tool_calls` 的 assistant 缺 `reasoning_content`」时回 400 + 那句原文。
当前代码下这个样本**红**（与事故同一失败模式），修完**绿**（`packages/core/test/agent/thinking-roundtrip.test.ts`）。

**修法**：运行内保留上一轮（带工具调用那一轮）的 `reasoning_content`，构造下一个请求时把它挂回**最后一条**
带 `tool_calls` 的 assistant 消息（`to-llm.ts` 的纯函数 `attachReasoningToLastToolTurn`，在决策点之后挂——
plugin 可能整段重写消息）。三条边界写清楚：

- **落日志**（同日二次修订）：思维链作为 `message/assistant.content` 里的一个**新分片** `{type:'reasoning', text}`
  （联合类型**扩大而非破坏**）——Q1 因此改判，理由与代价见上面那段引用。落日志让**续跑**也能回传，
  也让 Web 端**刷新后仍能翻到**当时的思考。
- **回传只挂给带工具调用的助手轮**：`to-llm` 从日志里取该消息自己的 reasoning 分片，只挂到有 `tool_calls` 的那条上
  （provider 的要求就是那一条；纯文本轮挂上去没有依据，还白涨请求体）。`ChatMessage.reasoning_content` 仍是**线协议字段**。
- **两条边界**：①**不混进正文**（`to-llm` 的 text 映射不看 reasoning 分片）；②**不参与检索**
  （`search` 只认 `text` 块）、**不占轨迹格**（`trajectory` 显式跳过）。③**压缩会连带丢掉**（它随 messages 窗口一起走）。

**顺带更正同时段的一处误判**：Web 端「Think 块」那次我记了「真模型下没观察到推理块」——那是**我提问太简单**
（模型没进思考）+ 采样错过。用难一点的提问实测：**块出现、表头「思考中…」、73 字推理正文**
（且服务端确实在广播 `{"reasoning":…}` 帧：一次采样收到 75 帧 / 205 字）。
- **顺带更正一处误记**：这次失败落进 `tool/result` 时 `output` 是**对象** `{error: "…"}`，我一开始当
  「形态不一致」记下——查过是**既有设计**：`tool-dispatch.ts:254` 把非成功结果统一写成 `{error: message}`，
  而 schema 里 `tool/result.output` 就是 `z.unknown()`（`session/event/schema.ts:85`）。不是异常，撤回该疑问。

## 演进：**上游把错误放在 200 的流里**（2026-09-19 用户实测「回复呢」驱动）

**现场**：本地 codemaker（`http://127.0.0.1:15721`）对不支持的模型回 **HTTP 200**，错误藏在 SSE 帧里：

```
data: {"error":{"code":"upstream_http_error","message":"{…model is not supported…}"}}
```

改前流式解析只看 `choices[].delta` 与 `usage`，`error` 帧**不命中任何分支** ⇒ 文本停在空串
⇒ `finishStream` 正常返回 ⇒ 会话里落一条 `content:[{type:'text',text:''}]` 的 assistant 消息
⇒ 页面白屏、**无任何报错**（用户问「回复呢」）。同一端点**非流式**那条路会回真 400、错误如实报出——
所以这是**流式独有的**静默失败。

**两处修**（都在 `packages/core/src/llm/client.ts`，只动流式）：

1. **识别流内错误帧**：`streamErrorOf(chunk)` 认两种形状（`{error:{code,message}}` 与 `{error:"…"}`），
   命中即抛 `LlmStreamError`（新类，`retry.ts`）——带上游原话与 `code`，且**明确不可重试**
   （「模型不支持」这种事实重试无用，别空转）。
2. **兜底：一个有效帧都没收到 ⇒ 不当作「模型什么都没说」**：文本、思维链、工具调用、`finish_reason`、
   `usage` **五样全空**才算「什么都没收到」，抛错。这条覆盖**其它没被认出的异常形状**
   （网关的 `{"detail":…}`、`{"status":"error"}`…）——它们同样会一路静默到空回复。
   阴性对照：只回思维链、没有正文是**合法**的，照常返回。

**改前/改后对照**（真 codemaker，同一个不支持的模型）：改前 `{"reply":""}` + 日志落空 assistant；
改后 `{"error":"LLM 流内错误：{…Model is 「 deepseek-chat 」…}"}`，**日志里不再有空 assistant**。

**判据**（`packages/core/test/llm/streaming.test.ts` 新增 5 条）：200 + `{error:{code,message}}` ⇒ 抛
`LlmStreamError` 且带原话与 code、且不可重试；字符串形状的 `error` 也认；空流兜底抛错；
阴性对照（只有思维链 ⇒ 照常返回）；`streamErrorOf` 四形状 + 五个阴性样本。
**变异（各 exit=1）**：①`streamErrorOf` 改成恒 `null` ⇒ 2 条红；②兜底条件改成 `if (false)` ⇒ 1 条红。

### 同片多修的两处（都是被既有判据逼出来的）

1. **`stream:true` 被忽略 ⇒ 退回按非流式解析**：有的网关不认 `stream`，照样回 200 + 普通 JSON。
   改前一律当 SSE 读 ⇒ 无帧 ⇒ 静默空回复（本仓的假 provider 就长这样，而那条判据只断言 200、
   不查内容，所以一直"绿"——是「全空就抛错」那条兜底把它照出来的）。
   现在头说是 SSE 就增量读、头没说就**先看体像不像 SSE**（有没有 `data:` 行）：像就**用同一个解析器**
   吃整段、不像才按 JSON 解析。**第一版只认头**，把一批「没设 SSE 头、体却是 SSE」的桩全判成非 SSE，
   4 条既有判据当场翻红——所以判据落在「体」上。
   两条入口共用**同一份帧处理**（抽了 `吃`），不复制第二份（复制出来的必然漂移）。
2. **idle watchdog 必须是权威**：`reader.cancel()` 会把挂起中的 `read()` 以 `{done:true}` 解掉，
   于是 `Promise.race([read, idle])` 有时让「流正常结束」赢过超时——那条路改前**静默返回空**
   （判据"侥幸绿"），被兜底照出来后现形。现在用旗子钉死：超时触发后即使 read 先落地也抛 `LlmTimeoutError`。
   **同片修正的一处桩**：那条 idle 判据原本手搓 `{ok,status,body}` 假 Response（**没有 `headers`**），
   读 `content-type` 当场崩——桩要模仿它替代的那个 API，不能只补今天恰好用到的字段。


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

> **「真发出去的那一份」补齐（2026-10-23，`G1-04` 自审 M1/M4）。** 三处静默，都属「记的不是真发出去的东西」：
>
> ① **指纹取的是派发前那份**：`request-step` 在 `before/request` 决策点**之前**算指纹、且 model 用
> `llm.model`（构造时的），而派发后插件可以改 `messages`/`model`、transport 还会因 capacity（429/529）
> 逐模型 fallback 重发 ⇒ 「声明的」不等于「发出去的」，归因据此点名就归错了对象。
> 现在：指纹在**派发之后**算，读 `request.messages` / `request.model`。同一处还暴露了更硬的缺陷 ——
> 请求体拼的还是派发**前**的 `chatMessages`，于是插件改 `model` 生效、改 `messages` **静默丢弃**
> （两处代码长得一样，半生效最难发现）。现在请求体、协议自证、断点估算统一用 `request.messages`。
>
> ② **基线写太早**：旧顺序在请求**发出前**就把指纹写进基线 ⇒ 插件抛错 / abort / overflow 重试那一轮
> 也成了「上一次」，下一轮跟一个**没发出去**（或没回来）的请求比。现在基线只在**拿到响应之后**提交，
> 且指纹与实测命中由**一次提交**同步更新（`commitPromptFingerprint`）——两个维度同源，
> 都只来自「上一次拿到实测 usage 的请求」。合成一个入口的理由是顺序依赖：拆成两个写入口时，
> 「先记命中」会因基线不存在而静默丢掉首轮的数，「先记指纹」就是上面那个错。
>
> ③ **模型身份按声明值记**：fallback 换模型后，`message/assistant.model`、成本计价、归因三处都还按
> `request.model` ⇒ 日志里的模型身份错、钱按另一个模型的单价算（贵→便宜时**多记**，便宜→贵时**少记**，
> 账面上看不出来）。现在唯一真源是 transport 回的 `LlmResponse.servedModel`，三处共用 `实际模型`。
>
> 顺带清掉一个死字段：`CacheBreakReport.appendOnly` 生产零消费（`findings.length === 0` 已表达同一信息）。
>
> 判据：core +4（★插件改 messages ⇒ 请求体里是改后那份且归因点名 `history-rewritten` / ★capacity 换模型
> ⇒ 归因点名 `model` 维 + 日志模型身份写 `m2` / ★没拿到响应的一轮不写基线 / ★首轮提交就带命中）+
> 成本 +1（★fallback 到另一模型按**实际模型**单价算，差 200 倍）；
> **变异 5/5 真红**（指纹取回派发前那份 ⇒ 1 红；请求前也写基线 ⇒ 1 红；模型身份写回声明值 ⇒ 1 红；
> 计价改回声明模型 ⇒ 1 红；请求体用回 `chatMessages` ⇒ 1 红）。

> **触发口径改了（2026-10-14，`G1-54`/`G1-55`/`G1-56`）：先量，后解释。**
>
> **旧口径的错**：本片原来在**发请求前**、纯按指纹差异就写断裂事件 —— 于是「前缀确实改了、但缓存照样全命中」
> （改的那点落在新的 1024 分块里，或服务端按内容匹配）会被记成断裂，命中率诊断里多出一条**不是故障的故障**。
>
> **现在的口径**：① **触发**只认 provider 真回的两个数 —— `measuredCacheBreak(prevCacheRead, cacheRead)`：
> `drop ≥ 2000` **且** `cacheRead < prevCacheRead × 0.95` 才算断裂（对齐 claudecode
> `promptCacheBreakDetection.ts:484-495`）；任一侧没有 `cachedTokens` ⇒ **判不了就不报**（不猜）；上一轮本来就没命中
> （冷启动）也不算「断了」。② **指纹只当解释**：发送前算好「相对上一轮差在哪」并**攒在进程内**，真降了才随事件写出去
> —— 所以 `findings` **可以是空数组**，而那正是最该被看见的一种（**没有客户端改动却掉命中**）。
> ③ **时效维**（`G1-55`）：事件带 `sinceLastAssistantMs`（从日志末条 assistant 的 `ts` 推，不加新状态），读侧
> 在「无客户端改动」时按三档说人话（>1h / >5min / <5min，后两档指向服务端缓存过期）。
> ④ **自造的下降不算故障**（`G1-56`）：压缩 / 回收紧随其后 ⇒ 事件标 `expected` + `expectedReason`，
> `breaksTotal` **只数非预期的**，另有 `expectedDrops` 单列（`daluo usage` 多一行说明它去哪了）——
> 上游的 `notifyCacheDeletion` / `notifyCompaction` 在这里等价于「读一眼日志里本来就有的
> `compaction/summary` / `compaction/reclaim`」（原则①：不为它新增状态）。
>
> 判据：core 22 条（含「改了但没降 ⇒ 不报」「没改却真降 ⇒ 照报 + 带时效」「预期下降被认出」）、
> CLI 14 条（实测降幅进渲染行 + 自造下降单列）；**变异 2/2 真红**（把触发换回指纹制 ⇒ 两条新判据红；
> 去掉预期识别 ⇒ 识别判据红）。

**缺口**：本仓有命中率数字（`spec/cache-observability.md` 的稳态命中率、短前缀/缺账判定），
但**答不出「这次为什么没命中」**——上一轮 `TODO.md` 那份「87% → 98%」的实测是**人工探针**，不是产品内建归因。

**修法**：`agent/cache-break.ts`——每次请求算一份**逐字段指纹**（`PromptFingerprint`：
`systemHash` / `toolsHash` / `toolNames` / **每工具的 schema 指纹** / `model` / `messageCount`），
与上一次请求的指纹 diff，把断裂点逐条记成 `prompt/cache-break` **事件**。

| 字段 | 什么时候算断 | 为什么这一栏 |
|---|---|---|
| `system` | 静态 system 正文变 | 它在 token 流最前部，一变全失效 |
| `tools` | 工具**增删**（名字变了） | 工具 schema 紧跟 system，同样在流前部 |
| `tool-schema` | 名字没变、某个 schema 变了 | **主判据**：参考实现的生产数据显示工具断裂 77% 属于这一类（`promptCacheBreakDetection.ts:30-70`）——所以 per-tool 指纹不是锦上添花 |
| `tools`（顺序） | 工具清单**顺序对调** | 顺序也是前缀的一部分（schema 在 token 流里的先后变了 ⇒ 从那里起全失效） |
| `model` | 切模型 | 换模型 = 换缓存域 |
| `history-rewritten` | 条数**减少** · 或**头变了**（`headHash`） · 或条数相同而整体指纹变了 | 唯一的形态是压缩。**只判「减少」不够**（自审 S1）：投影恒收敛到 `keepMessages+1` 条，相邻两次请求各自都压缩时条数**相同**却整条换掉——旧规则给 `findings: []`、一个字都不写，归因恰在最该出现的场景里静默 |

**位置**：在 `request-step` 里**压缩之后、决策点派发之后、发请求之前**算——只读「就要发出去的那一份」
（见本文档开头 2026-10-23 那条：派发**前**算会记错一份），且压缩本身就是一次 `history-rewritten`，
正是要归因的事之一。

**为什么是事件而不是另写一份 `.diff` 文件**（参考实现写文件，是因为它没有会话日志）：
本仓的「落盘」就是 append-only 事件日志（原则①：真相只有一份）。写文件的代价是日志外的第二份派生物
（要清理、要与日志对齐、只有离线工具能用），而**复盘要的原文本来就在日志里**——事件的 `prevSystemSeq`
一个指针即可取回前后两份 `prompt/system`。本事件带 **`ignorable: true`**（纯遥测，不进 fold）。

**归因本身不改变请求**：指纹是**只读快照**，`chatMessages`/`tools`/`systemContent` 一个字都不动
（判据：发出去的 `tools` 与声明逐字相同、system 与日志里记的那一份同源）。

**代价如实说**：基线（上一次指纹）是**进程内运行态**（原则①豁免），因为日志里有 system 正文与工具面**整体**
指纹、但**没有每个工具 schema**——跨进程只能说出「工具面变了」、说不出是哪个工具。
故重启进程后第一次请求**只建基线、不归因**；表有上限（`MAX_TRACKED_SESSIONS = 10`，子代理撒开时不无界增长）。

**指纹的粒度**（自审 M2/M3 修正）：每个工具的指纹是**三段** `name/entry:description:parameters`——
①拆开才说得出「是**哪个工具的哪一半**变了」（参考实现的原话就是「点名哪个工具的 description 变了」，
笼统一句「schema 变了」不可行动）；②**未具名条目**（原始 schema 形状）把整条塞进第一半，且用合成键 `#<i>`——
否则两条原始 schema 都叫 `#0`、哈希一样 ⇒「工具面变了却逐条零差异」（静默）；③`toolsHash` 由**有序**的
`名字=逐工具指纹` 派生（不是整数组 `JSON.stringify`）：顺序对调也算变，且与逐工具指纹同源。
形状两套都认（`{function:{description,parameters}}` 与平铺 `{description,parameters}`）。
每条指纹 = 一次投影整体序列化 + 每工具三次小序列化（实测 30 工具 ≈ 0.19 ms —— 相对秒级 LLM 调用可忽略）。

**已知断裂来源**（复盘时**别当异常**）：①**计划模式 kick 轮**：kick 收窄工具面、次轮恢复 ⇒ 每次计划轮
必然产生 2 条 `tools` 断裂（设计使然）；②压缩 ⇒ `history-rewritten`；③静态 system 随装配变化 ⇒ `system`。

**读侧**：`describeCacheBreak` 必须**留住数字**（`历史被重写（40 → 3 条）` / `模型变了（a → b）`）；
`formatCacheBreaks` 只回放最近 N 条但**要报总数**（`最近 3/5 条`）——不报总数会被读成「只断过这几条」。
复盘指引**按字段分流**：`system` 断裂取前后两份 `prompt/system` 原文；`tool-schema` 断裂看事件 `detail`
（逐工具原文**不在日志里**，要改什么得回代码/配置）；`history-rewritten` 看那几个 seq 之间的 `compaction/summary`。

**判据**：`core/test/agent/cache-break.test.ts` 18 条（指纹确定性 / ★工具名没变时只有那个工具的指纹变 /
★条数相同但头被换掉仍点名（连续压缩）/ 条数相同且内容相同不算重写 / 各字段断裂逐条点名 /
工具增删点名 / ★顺序对调点名 / ★未具名条目不静默 / 参数变了说的是 parameters / ★历史重写 /
多字段同时变逐条列 / 基线表与上限 / E2E 改一个工具描述 ⇒ 事件点名 + 复盘指针 + **请求体与声明逐字相同** /
无变化不写事件）+ `cache-observability.test.ts` 5 条（读侧从事件取、一行渲染、不回放超过 N 条、
★文案留住数字、★超上限报总数）。

**变异（退出码均 1）**：**M-U** 不逐工具点名 ⇒ 2 红；**M-V** 不看历史条数 ⇒ 2 红；
**M-W** `request-step` 不写事件 ⇒ 1 红；**M-X** 读侧不封顶 ⇒ 1 红；
**M-AB** 历史重写退回「只判条数减少」 ⇒ 2 红；**M-AD** 未具名条目不塞整条进第一半 ⇒ 1 红；
**M-AE** 文案丢数字 ⇒ 1 红；**M-AF** 读侧不报总数 ⇒ 1 红。
**等价变异（如实记）**：**M-AC** `toolsHash` 退回整数组 `JSON.stringify` ⇒ **0 红**——顺序对调那条
由「工具名顺序比对」独立覆盖，故这处改动是**简化**（少一次序列化）而非判据所必需。

## 演进：请求体生成参数——「能显式配置」而不是猜（2026-09-28，`G7-03`）

**缺口（实测，非读注释推断）**：`fetchOnce` 组体只有 `{ model, messages, stream, tools?, stream_options? }`——
全仓 `max_tokens` / `tool_choice` / `parallel_tool_calls` **0 命中**，`temperature` 只出现在一条错误分类判据的
字面量里 ⇒ **用户与上层都无法控制输出长度与温度**。`spec/refactor-plan.md` 与本文档的取舍节早就写着
「daluo 无 max_tokens」——那句话当时是**如实**的，现在是**陈旧**的（本节点的「明确不移植」随之更正）。

后果不是「少一个旋钮」，而是**三处本该定型的调用在裸奔**：

| 调用点 | 现状 | 后果 |
|---|---|---|
| 压缩摘要 `request-step.ts:289` | 传了 `tools`（为保前缀缓存，schema 在流前部不能动），**靠指令约束「不许调用」** | 真调了 ⇒ 正文拿不到 ⇒ 只能回落 `ruleSummary`：**降级路径被当成正常路径** |
| guardian 审查 `guardian.ts:84` | **一个 options 都不传** | 安全门的判定**不可复现**：同一输入两次可能得不同裁决 |
| auto-memory 抽取 `auto-memory.ts:143` | 只传 `signal` | 抽取长度无界 |

**修法（决策 5 条）**：

1. **参数面**：`complete` / `completeStream` 的 options 加 `maxTokens?` / `temperature?` / `toolChoice?`
   （`toolChoice` 取 `'none' | 'auto' | 'required'`，与协议同名同义）。**按位显式接收**，不用
   「条件展开数组」拼参数——那种写法在缺省位会**串位**（既有教训：`signal` 落到 `model` 位）。
2. **三级取**：per-call > `LlmoConfig.generation` > **不发该字段**。**只有设了才写键**——与 `parseUsage`
   同一条纪律（「没拿到」≠「是 0」）：`temperature: 0` 是**有意义的值**（确定性），必须能与「没设」区分开，
   所以判「设没设」一律 `!== undefined`，**不用真值判断**。
3. **类别闭集只收有真消费方的**：`maxTokens` / `temperature` / `toolChoice` 三条。
   `parallel_tool_calls` **不发明**——本仓 `tool-dispatch.ts:557` 自己就是**有界并行**
   （`mapWithConcurrency` + `spec/parallel-tools.md`），关掉它**没有当前痛点**（重启条件见 Out of Scope）。
4. **真消费方逐条接线**：摘要调用 `{ toolChoice: 'none' }`（**结构性**保证不调工具，不再靠指令）；
   guardian 审查 `{ temperature: 0 }`（安全门要可复现）。`maxTokens` 的消费方是**配置/旋钮面**
   （用户能控全局输出长度）——**不给摘要或 guardian 硬编码上限**：截断会把压缩关键路径退化成
   `ruleSummary`（正文拿不到，降级路径被当成正常路径），判据反过来钉住「摘要那次请求里**不得**出现
   `max_tokens`」，防的正是「顺手加个上限看着更安全」。
5. **派生不丢**：`withModel` / `withConfig` 走 `{ ...this.config, ...patch }` ⇒ `generation` 自然带过去，
   **但要判据钉住**：否则换模型/换连接会静默丢参数，而「单跑一次客户端」看不出来。

**env 旋钮**（与既有 `DALUO_LLM_*` 同款，边界写在 `env.ts` 的 zod）：`DALUO_LLM_MAX_TOKENS`（正整数）、
`DALUO_LLM_TEMPERATURE`（0–2）。**非法值 fail loud**（zod 直接拒），不给「悄悄夹到合法区间」的魔法——
那会把「配置写错了」变成「行为莫名其妙」。

**判据**（先把 `packages/core/test/llm/generation.test.ts` 写成红的，再实现）：
- ★**设了才写键**：`temperature: 0` **必须**进体（0 是有意义的值，不能被真值判断吞掉）；
- ★**没设的字段不得出现在体里**（不许 `undefined`、不许 `null`——「没说要」和「要 0」在线上是两种语义）；
- ★**per-call 覆盖 config**，且是**逐键**覆盖（不是整对象替换：调用级只给 temperature 时，
  config 的 maxTokens 仍要生效）；
- ★**`withModel` 派生后 config 的 generation 仍在**（换模型不丢参数）；
- ★**真消费方**逐条：摘要调用的体里 `tool_choice === 'none'`，**且不得**有 `max_tokens`（关键路径不硬编码
  上限——这条是**反向**判据，防「顺手加个上限」）；guardian 调用的体里 `temperature === 0`；
- ★**阴性对照**：未设参数的主循环请求，体里**没有**这三个键（别把它修成「永远都写」）；
- env：设了才进 config；非法值抛。

**Testing Decisions**：断言一律看**真 client 实际发出的体**（注入 `doFetch` 抓 `JSON.parse(init.body)`），
不看内部字段——参数的价值就在「线上字节」；`doFetch` 注入是本文件既有判据的同一套做法（不发真网络）。

**判据与变异（实测）**：`core/test/llm/generation.test.ts` **16 条**（先红 **`13 failed | 3 passed (16)`**；
通过的三条全是**阴性对照**——它们本就该在实现前成立）+ `cli/test/user-config.test.ts` **+3 条**
（`resolveLlmEnv` 是**逐键枚举**的，漏一个键 ⇒ 那个旋钮在产品入口上就是空壳）；变异 **15 条全真红**
（另写 kill matrix 从输出抠实际打死的判据名，不凭声明）。**一条变异的诚实记录**：M15 第一版把锚点放在
`if (call === undefined && fromConfig === undefined) return undefined` 上 ⇒ **0 红**——那不是判据不灵，
是**变异无效**：`fetchOnce` 传进来的 `options` **永远是个对象**（哪怕 `{}`），那条分支在唯一调用点上
**不可达**；改打到「合并结果为空时的返回值」后即真红。

**零位移**：`client.ts` 有 11 处活 `file:line` 引用（spec 6 + TODO 3 + docs 2），故本片对它的改动
**行数中性**（6 处 options 注解 + 1 处类型导入 + 请求体那 5 行注释，逐行换），新增声明一律**追加在文件末尾**
（引用最大行号 564 < 文件长）——脚本改完逐行比对那 14 个关键行，一字不差才写盘。
`guardian.ts` 同为 0 位移（`spec/llm-structured.md` 引用它的 `:73`）。

**Out of Scope（带重启条件）**：

- **`parallel_tool_calls`**：本仓自己不缺（`tool-dispatch.ts:557` 有界并行，`spec/parallel-tools.md`），
  关掉它没有当前痛点。**重启条件**：出现「模型一次发回过多工具调用把预算/闸打爆」的真事故时再加——
  那时它才是**修法**而不是**旋钮**。
- **`max_tokens` 相关自愈**：被 400 拒了就自动调小重发（见上文「明确不移植」的更正）。
- **`top_p` / `top_k` / `presence_penalty` / `frequency_penalty` / `stop` / `seed`**：本仓**无消费方**
  （没有任何一处按这些维度做决策或需要它们复现），按「不铺空壳」不收。**重启条件**：出现「同一输入要
  可复现」的第二个消费方（guardian 之外的）或用户明确要求调这些维度时。
- **多 provider 的参数差异映射**（如 Anthropic 用 `max_tokens` 必填、Bedrock 用 `inferenceConfig`）：
  归 `G7-01` 多协议适配层，本文档只定义**本仓 OpenAI 兼容面**的参数。

---

# 演进（2026-10-14 第 95 批）：请求形状的协议自证（`G2-64`）

**缺口**：OpenAI 兼容端对「assistant 带 `tool_calls`、后面却没有对应 tool 消息」**直接 400** ——
那一段对话**再也发不出去**，而用户看到的只是一句莫名的协议错误。上游（pi）给的是两件：
为断头调用合成结果 + 首条 `system` 领跑。

**核对（如实记，主路早在）**：断头调用在本仓有**日志层**的闭合 —— `closeInterruptedTurn`（P0-5）
在**每个 run 开始时**把悬空调用补成一条**真事件**（`{error: '结果未知：上一回合在本次工具调用返回前
被中断…', code: 'tool-outcome-unknown'}`，有自己的 code，与「工具真报错」分得开），幂等、覆盖所有入口
（`runner.ts:540`）。所以「合成结果」这件事**不是本片发明的**，本片补的是另外两件：

1. **投影层兜底**（`to-llm.ts`）：万一日志里还留着**没闭合过**的悬空调用（嵌入方自己折日志、
   将来的新入口……），投影也补一条**说明性**的 tool 消息（「这次调用没有结果：上一轮在它执行完之前
   就结束了 —— 被中断或进程退出。要它的结果就重新发起这次调用。」）。
   **不写进日志** —— 往真相里写一条没发生过的结果才是造假；投影层的补法既不撒谎、又能出门。
2. **形状自证**（`请求协议违规(messages, opts?)`，`request-invariant.ts`）：纯函数、零 IO，查三件事
   —— 首条是 `system`、每条 `tool_call` 在下一条 assistant/user 之前有 tool 消息、没有孤儿 tool 消息。
   **接线在 `request-step.ts`，而且每请求都跑**（与 `DALUO_INVARIANTS` 那条**不同**：那条要读日志，
   这条只是 O(n) 扫描）。违反它就是硬错（`throw`）——比让 provider 回一句 400 强得多。
   `assertRequestRebuildable` 也复用它（那份入参是 `slice(1)`，所以那里关掉「首条 system」这一条）。

**判据**（`packages/core/test/agent/protocol-selfcheck.test.ts` 8 条）：纯函数四类（合规 / 首条非 system /
断头 / 孤儿 / 末尾缺收尾）+ 「日志层闭合是主路」（真 `closeInterruptedTurn` 补出带 code 的真事件，
投影用的是它）+ 「投影层兜底」（没闭合过的悬空调用也被补上、且**日志里没有多出 tool/result**）+
**E2E**（从撕裂日志续跑，把**真发出去的每一份请求体**逐份过一遍自证）。

**变异 4/4 真红**：不补断头调用 / 自证不记「待结果」/ 自证不查首条 system / **自证恒报违规
（这一条证明接线是活的 —— 让自证恒报违规，真 run 当场抛，runner 判据当场红）**。

---

# 演进（2026-10-14 第 97 批）：工具面变化的通知与 tool history 的 fold 成本（`G2-65`，只读收口）

上游（pi）那条是「工具变更的**模型可见通知** + **可增量 fold** 的 tool history」。核对后的结论：
**前半本仓有、且比注记说的更全；后半是性能问题、先量再说**。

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

条目原话是「现在只有 OpenAI 兼容一种协议」（G#31；D§2 建议）。取证确认这句**是事实**：
`llm/client.ts` 里只有一处出站 URL —— `${baseUrl}/chat/completions`（`client.ts:667` 附近），
没有 `/messages`（Anthropic 原生）、没有 `generateContent`（Gemini 原生）。

但「只有一种」不等于「缺一种」：

- 本仓的落点是**兼容面网关**（实测环境走 `yunxinapi` 的 `/hub/v1`，官方端点也开 OpenAI 兼容面），
  也就是说「要接的模型」绝大部分都能从这一个协议面够到；
- 兼容面漏掉的那些**线协议差异**已经按需处理了，不是没看见：`reasoning_content`
  （deepseek 思维链）在传输层解析并**不进事件日志**（`LlmResult.reasoning` 的注释写明「非会话真相」）；
  `completion_tokens_details.reasoning_tokens` 进 usage；`stream_options.include_usage` 缺省开、
  可用 `DALUO_LLM_STREAM_USAGE=0` 关（不认这个字段的网关会 400，开关就是为它们留的）。

**为什么不做多协议适配层**：它的成本不在「多一个 HTTP 路径」，而在**每一层都要双份**——
工具调用格式（`tool_calls` vs `tool_use` 块）、流式事件翻译、多模态分块、错误分类、重试与
前缀缓存语义。而这些差异在兼容面上是**零成本**的。真做，等于给「同一件事」养两条真相路径。

**重估条件**（写清，不是「以后再说」）：真出现**只能用原生协议才够得到**的模型
（例如某模型只开 `/messages`、或在兼容面上丢掉关键能力位），那时先量「兼容面到底丢了什么」，
再决定是**加一层协议适配**还是**只补那一个字段的翻译**（后者通常是答案）。

## 演进：`response_format` 做成**手动开关**（2026-10-22）

外部宿主在 issue #5 里补了一条实测：DeepSeek 的 JSON Output（`response_format: {type:'json_object'}`）
可以**与 `tools` 同用**，`content` 会被强制成 JSON。于是「要不要默认发这个键」成了一个真问题。
结论是**做成三档配置、缺省关**，而不是默认开。下面是取证与取舍。

### 为什么默认关（不是保守，是量过）

用真凭证（`yunxinapi` 网关 + `deepseek-flash` + 真工具 schema）跑了 **24 次**请求：
不带 / 带 `response_format` 各 12 次。结果 **tool_calls 缺失 0 次、参数坏 0 次、`content` 全空**。

也就是说：**baseline 上零破坏，收益也测不出来**。既然量不到改善，默认开就是拿「有已知副作用」
（见下）去换一个测不出的收益。这条是「先有信号再加旋钮」的直接应用，与 opt-in 注册表里
`llm.response_format` 那一条写的触发条件同一句话。

另一个必须写清的事实：**工具轮的 `content` 空是正常形态**（24 次全空）。所以「空回复」这道检测
的判据必须窄到 `content === '' && 没有 tool_calls`，否则会在正常工具轮上误报。

### 三档语义（`DALUO_LLM_RESPONSE_FORMAT` / 设置 `llm.responseFormat`）

判断在 `resolveResponseFormat(mode, callLevel)`（`llm/generation.ts`，纯函数）：

| 档 | 主循环的纯文本轮 | 旁路（`completeStructured` / guardian / auto-memory） |
|---|---|---|
| `off`（缺省 / 未设） | 不发 | **不发**（用户说关就关，调用方无权越界） |
| `structured` | 不发（正文仍是人话） | 发 |
| `always` | **发**（代价：正文被强制成 JSON） | 发 |

`off` 压过调用级要求是刻意的：调用方只知道「我这次要结构化」，**「用户愿不愿意让整个 run 的正文
变成 JSON」只有配置知道**。合成一个布尔迟早写反，所以分成两个入参。

### prompt 守卫为什么是 fail loud，不是自动补 prompt

上游有硬前置：prompt 里必须含 `json` 字样，否则整个请求 400（实测原文
`Prompt must contain the word 'json'`）。本仓的选择是**一个请求都不发**，直接抛
`LlmResponseFormatError`（`fatal` / `retryable: false`，CLI 归 `config` 档并给出「设回 off
或说明 JSON 形状」的出路）。

自动往 system 里补一句「请用 JSON 回答」是**改用户的 prompt**，还会动缓存前缀（每次拼法不同 ⇒
前缀缓存全失效）。宁可让用户看见一条明确的配置错，也不静默篡改输入。

检查面是**所有 role 的文本**（system / user / assistant 正文 / tool 结果里任一处提到就算过）——
照上游的判据来，不自己发明更严的规则。

### 为什么这个键不放进 `generationBodyKeys`

`generationBodyKeys` 只映射 `max_tokens` / `temperature` / `tool_choice` 三个**调用级**键；
`response_format` 是**两级合成**（配置档 × 调用级意图），由 `fetchOnce` 单独展开。
把它塞进那个纯映射函数，就等于让一个「无状态的键名翻译器」开始读配置。

### 判据与变异

`core/test/llm/generation.test.ts` 9 条 + `cli/test/structured-output-e2e.test.ts` 4 条（真子进程 +
mock LLM，用 `MOCK_LLM_RECORD` 把线上请求体录下来比对）。变异 **6/6 真红**：
`always` 分支退化（3 条红）、`off` 不再压调用级（2 条）、删 prompt 守卫（1 条）、
`resolveLlmEnv` 不合成这个键（1 条）、设置与 env 优先级反转（1 条）、guardian 不带调用级要求（1 条）。

阴性对照单列一条：**缺省时请求体里根本没有 `response_format` 这个键**——防止后来者把它修成
「永远都发」。
