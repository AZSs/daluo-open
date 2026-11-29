# 多协议传输：Anthropic Messages（`X-02`）

> 状态：**accepted（第一版已实现，2026-11-26）**。契约面：`DALUO_LLM_PROTOCOL=anthropic`（缺省 `openai`）。

## 用户故事

- 作为**手上只有只开 `/v1/messages` 的部署**的使用者，我要**把同一个 daluo 指过去就能跑**，以便**不必为了协议差异换一套客户端或自建网关**。

## Problem Statement

2026-10-14 那版裁定是「**不做**多协议适配层」，理由写得明确：要接的模型大多能从一个 OpenAI 兼容面够到，
而多协议等于给同一件事养两条真相路径。**但它同时写了重估条件**：

> 真出现**只能用原生协议才够得到**的模型（例如某模型只开 `/messages`、或在兼容面上丢掉关键能力位），
> 那时先量「兼容面到底丢了什么」，再决定是**加一层协议适配**还是**只补那一个字段的翻译**。

条件到了。**先量**（这一步不能跳过，否则就退化成「上游有所以我也有」）：

| 差异 | OpenAI 兼容面 | Anthropic Messages | 能不能「只补一个字段」 |
|---|---|---|---|
| 端点 | `POST /chat/completions` | `POST /messages` | ✗ 端点不同 |
| 鉴权头 | `Authorization: Bearer` | `x-api-key` + `anthropic-version` | ✗ |
| system | `messages` 里的一个角色 | 顶层 `system` 字段 | ✗ |
| 工具调用 | `tool_calls[]`（`function.arguments` 是 JSON 字符串） | `content[]` 的 `tool_use` 块（`input` 是对象） | ✗ 形状不同 |
| 工具结果 | `role:'tool'` 消息 | **user 轮**上的 `tool_result` 块 | ✗ |
| 流式 | `choices[0].delta` / `[DONE]` | `content_block_delta` / `message_stop` | ✗ |
| 必填项 | 无 | `max_tokens` **必填** | ✗ |

七行里没有一行是「补一个字段」能解决的 ⇒ 结论是**加一层协议适配**。量这一步本身也进了判据
（`protocol-anthropic.test.ts` 的「形状差异」一组），免得下次有人凭印象再裁一次。

## 决策

### 决策 1：**只加翻译层**，不复制第二套运行时

`packages/core/src/llm/protocol-anthropic.ts` 只做三件纯事：**请求体形状**、**响应体形状**、
**流式事件形状**。重试、超时、模型 fallback、错误分类、idle watchdog **全部留在** `client.ts`，两条协议共用一份。
**usage 要说准**：字段**映射**在翻译层（`input/output_tokens → prompt/completionTokens`），
但**纪律**与 OpenAI 侧同源（缺省项不写、不伪造 0）——不是「第二套口径」，是一个映射 + 同一条纪律。

这条正是上一版裁定里最成立的那半条（「不能养两条真相路径」）——所以它不是被推翻了，而是**被遵守了**：
推翻了「不做」，没推翻「不做两套」。

### 决策 2：两条协议**必须产出同一个 `LlmResponse`**

上层（runner / 压缩 / 计价 / 事件）看到的形状只有一种。差异在翻译层抹平：
`stop_reason` 映射成 `finishReason`（`tool_use → tool_calls`、`end_turn → stop`、`max_tokens → length`），
`input_tokens/output_tokens` 映射成 `promptTokens/completionTokens`。

### 决策 3：缺省 `openai`，且**不设这个键**时逐字节等价

`protocol` 只在 env 设过时才出现（与 `generation` / `responseFormatMode` 同一条纪律）——既有请求、
既有 `toEqual` 三键判据**全不破**。

### 决策 4：不引 SDK

请求/响应都是普通 JSON。引 SDK 会把「协议」变成「依赖」（版本、传递依赖、打包体积），
而我们需要的只是七行形状差异。

### 决策 5：结构化输出（`response_format`）在 Anthropic 侧 **fail loud**

那是 OpenAI 兼容面的键，Anthropic Messages 没有等价物。**不能静默降级**（第一轮审查 P1）：
静默忽略的后果是「调用方以为要到了 JSON，其实没有」= 假成功。所以有生效档时报错并指明出口
（把 `DALUO_LLM_RESPONSE_FORMAT` 设 `off`，或改回 openai 面）。

### 决策 6：工具选择 `tool_choice` **必须翻译**

本仓有一处**结构性禁工具**（压缩摘要那次调用用 `toolChoice:'none'`）。不翻译就是**语义反转**
（「禁」变成「许」），比不生效更坏。映射：`none → {type:'none'}`、`auto → {type:'auto'}`、
**`required → {type:'any'}`**（Anthropic 的「必须调一个」叫 `any`）。

### 决策 7：首条消息**必须**是 user —— 压缩投影是助手开头，补一个最小 user 轮

Anthropic 要求 messages 以 `user` 开头；而本仓压缩投影**以助手摘要开头**
（`session/fold.ts` 的 `summaryMessage` 是 `role:'assistant'`）。取舍：在最前面补一个
`(继续)` 的 user 轮。**为什么不是 fail loud**：那会让 anthropic 协议在**任何压缩过的会话**里不可用；
**为什么不把摘要改成 user 轮**：摘要是「助手说过的话」，改它会污染压缩语义（别处也在读）。

### 决策 8：自定义头先过 `sendableExtraHeaders`

`Authorization` / `Cookie` / `Host` 这类头不许被配置面塞进任何协议（`env.ts` 立的第二道防线）。
anthropic 分支与 openai 分支**同一份过滤**。

## 验收场景

- AC-1：假设调 `anthropicRequest()`，当看它产出，则是 `/messages` 端点、`x-api-key` + `anthropic-version` 头、
  顶层 `system`、**必填** `max_tokens`。
- AC-2：假设拿本仓消息去翻译，当看结果，则 system 被抽出、assistant 的 `tool_calls` → `tool_use` 块、`role:'tool'` → user 轮的
  `tool_result` 块、**连续同角色合并**（Anthropic 要求交替）。
- AC-3：假设给 `parseAnthropicResponse()` 一份响应，当解析，则把 `content[]` 拼成 `content`、`tool_use` → `tool_calls`、
  `stop_reason`/`usage` 映射成本仓命名；形状不对或响应里带 `error` ⇒ **抛**。
- AC-4：假设给流式翻译器 `content_block_delta` / `input_json_delta` / `message_delta` / `message_stop`，当它跑完，则
  合成与 `complete()` 同形的响应（含跨块拼接的 tool 参数与两处合起来的 usage）。
- AC-5：假设 `protocol:'anthropic'`，当 `LlmClient` 发请求（注入的假 `fetch`），则走 `/messages`，
  非流式与流式都拿到同形的 `LlmResponse`（含流式 **tool_use**）；`listModels()` 如实拒绝；
  **非 2xx 走同一段处置**（429 ⇒ `LlmHttpError`，会被重试/换模型）；结构化输出档 **fail loud**；
  非 SSE 回退按各自协议解析；缺省仍走 OpenAI 面。
- AC-6：假设 `DALUO_LLM_PROTOCOL`（哪怕只写在项目 `.env` 里），当调 `resolveLlmEnv`，则把它带出来 —— 否则 TUI 切模型会静默丢协议。
- AC-7：假设 `baseUrl` 指向 `127.0.0.1`/`localhost`/`[::1]`，当不设 `DALUO_LLM_API_KEY`，则配置校验通过且客户端请求**没有** `Authorization` 头。
- AC-8：假设 `baseUrl` 指向非 loopback 主机，当不设（或设空）`DALUO_LLM_API_KEY`，则配置校验失败并点名缺的是 key。
- AC-9：假设 loopback 端点同时给了 key，当发请求，则仍带 `Authorization: Bearer <key>`（放宽不等于禁用）。
- AC-10：假设 `daluo doctor` 在 loopback 无 key 的环境，则「llm-credentials」判 `ok`；非 loopback 无 key 仍 `warn`。

## 不做（明确否决）

- **不做**「协议自动探测」（先试 openai 再试 anthropic）：失败一次就是一次真请求 + 一次真计费，
  而且「401 到底是头写错还是端点不存在」分不清。用配置明说。
- **不做**第三、第四种协议（OpenAI Responses / Gemini 原生）：没有触发条件，不铺空壳。
- **不做** `thinking` 内容块入上下文：本仓思维链只有 `reasoning_content` 一个来源，
  收 `thinking` 就要决定「进不进日志」——那是另一条判断，不搭车。
- **不做** Anthropic 的 prompt caching 断点（`cache_control`）：本仓的缓存断点是 OpenAI 形状，
  跨协议统一需要独立设计。

## 边界（如实记）

- **没有连过真的 Anthropic 端点**：判据用注入的假 `fetch` 与真形状的样本（本机无该部署的凭证）。
  这是「能跑」与「跑过」的差别，如实写在这里。
- **`max_tokens` 缺省 4096，且一律夹进已知窗口**（`anthropicMaxTokens`：显式值优先，但不超过
  `contextWindowTokens` 的一成——窗口是输入+输出的总量）。不知道窗口就不夹。
  不夹的后果不是「回复短了些」而是**开箱 400**，而那一步既不命中溢出分类也不会重试（第二轮审查 P1）。
- **`anthropic-version` 硬编码** `2023-06-01`：它是契约的一部分（换版本是 breaking），
  故写成常量而不是配置——要换版本是一次显式改动，不该被环境变量悄悄改掉。
- 图片按 `data:` URI 拆成 base64 源，否则按 `url` 源给——**图片字节数上限没做校验**（上游会拒，
  报错原文透传）。
- 工具参数不是合法 JSON 时，塞进 `{__raw: "<原文>"}`——**这是我们的选择**，不是协议要求；
  目的是让上游看到原文而不是被我们伪造的结构。
- `max_tokens` 缺省 8192：小窗口模型可能直接拒（400），大回复可能被截断（`length`）。两者都如实报。

## 演进：本机无密钥端点与兼容面接入（`V-03`，2026-11-29）

**量出来的事实（先量后加）**：三家都能从**同一张 OpenAI 兼容面**够到，不需要第三种协议——
Ollama `http://127.0.0.1:11434/v1`、DashScope `https://dashscope.aliyuncs.com/compatible-mode/v1`、
Gemini `https://generativelanguage.googleapis.com/v1beta/openai/`。**Gemini 原生不做**（维持本文
「不做第三、第四种协议」的裁定：没有触发条件，不铺空壳）。

**唯一真缺口是密钥必填**：`DALUO_LLM_API_KEY` 是 `z.string().min(1)`，本机 Ollama 根本没有 key
⇒ 被挡在配置校验之外。这不是协议问题，是校验问题。

**决策**：
1. **密钥可选，但只对 loopback 放宽**：`baseUrl` 的 hostname ∈ `localhost` / `127.0.0.1` / `::1`
   （含 `[::1]`）时允许缺 key；其它任何 host **仍强制**（缺/空 ⇒ fail loud）。
   为什么不更宽：key 是远端端点的唯一身份；对非 loopback 放宽等于把「没配好」变成「匿名请求」。
2. **无密钥时不发 `Authorization`**（不是发一个 `Bearer ` 空值）：请求头里干脆没有这个键。
   自定义头仍在前、协议头在后（既有顺序不变）。
3. `daluo doctor` 的「已配置」判定同步：baseUrl + model 齐，且（有 key 或 loopback）。
4. 文档给出三个兼容端点的接入示例；**DashScope/Gemini 未真连**（本轮无 key），如实标注。

**边界（如实记）**：`x-api-key` **不在** `RESERVED_EXTRA_HEADERS` —— 用户可用自定义头显式设置它
（那是用户自己选择的凭证，不算客户端伪造身份）；本切片只保证「key 为空时客户端**不自动发空凭证**」。
