/**
 * LlmClient 非流式 chat.completions + 流式 SSE（spec/llm-transport.md + streaming.md）。
 * 纯网络层：只发请求收响应，不碰 EventLog/step/session。fetch 注入便于测试。
 * （spec/llm-transport.md 演进）：retry/退避/jitter/Retry-After（llm/retry.ts withRetry）+
 * 流式 idle watchdog + 模型 fallback（capacity 529/429 逐模型重发；判定在 `fallback.ts`）+ 流式 usage 累计。
 * fetch 注入便于测试。
 */
import { sendableExtraHeaders, type LlmConfig, type LlmGenerationParams } from './env.ts'
import {
  anthropicRequest,
  createAnthropicStreamReader,
  parseAnthropicResponse,
  pushAnthropicToolCallDelta,
} from './protocol-anthropic.ts'
import { withRetry, type WithRetryOptions } from './retry.ts'
import { modelChainOf } from './fallback.ts'
import {
  classifyLlmError, describeUnexpectedBody, isCapacityError, isRetryableError, LlmHttpError,
  LlmResponseFormatError, LlmStreamError, LlmTimeoutError,
} from './error-classify.ts'

// 错误类定义在 `error-classify.ts`（分类词汇表与表同址），这里只 re-export 保持既有导入面不变。
export { LlmResponseFormatError } from './error-classify.ts'
// re-export 不把名字带进本作用域（与 `user-config.ts` 顶部同一坑）——`fetchOnce` 要直接调它们。
import { 读响应体 } from './body-timeout.ts'
import { generationBodyKeys, mergeGeneration, messagesMentionJson, resolveResponseFormat } from './generation.ts'
import {
  createToolCallAcc, finishToolCalls, pushToolCallDeltas, type ToolCallAcc, type ToolCallDelta,
} from './stream-tool-calls.ts'
import type { GenerationTelemetry, 遥测Span, 遥测值 } from '../telemetry/types.ts'

/**
 * 用户消息的内容块（OpenAI 兼容的多模态形态）。**图像只能挂在 `user` 消息上**：
 * chat-completions 的 tool role 载不了图（上游 dsh 的适配器对「载不了图的角色」**直接拒**），
 * 所以工具结果带回的图由请求侧另起一条 user 消息附上（见 `agent/to-llm.ts`、spec/mcp-client.md 演进节）。
 */
export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

/** LLM 消息（含 tool role——tool 循环用，spec/tool-loop.md）。 */
export type ChatMessage =
  | { role: 'user'; content: string | ChatContentPart[] }
  | { role: 'system'; content: string }
  /**
   * 助手轮。`reasoning_content` 是**线协议字段**（不是我们会话日志里的东西）：
   * 该 provider 在思考模式下明文要求把它回传（spec/llm-transport.md 演进3），
   * 所以它由 request step 从**上一轮响应**里带回来（只活在单次 run 的内存里，见那里的注释）。
   */
  | { role: 'assistant'; content: string | null; tool_calls?: LlmToolCallWire[]; reasoning_content?: string }
  | { role: 'tool'; tool_call_id: string; content: string }

/**
 * 请求发送的 tool_calls 协议形态（OpenAI）：function 是嵌套对象。
 * 区别于 LlmToolCall（响应解析的扁平形态，见下）。
 */
export interface LlmToolCallWire {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

/** LLM 要求的工具调用（响应解析扁平形态；name/arguments 直接取）。 */
export interface LlmToolCall {
  id: string
  type: 'function'
  name: string
  arguments: string
}

/** tools 请求参数声明（喂 LLM 知它能调什么）。 */
export interface LlmToolDef {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface LlmResponse {
  /** 最终正文（无 tool_calls 时）。 */
  content: string
  /** 思维链（deepseek reasoning_content）——transport 返回但不进事件日志（非会话真相）。 */
  reasoning?: string
  /** 非空 = LLM 要求调工具（content 通常为空/结束）。 */
  tool_calls?: LlmToolCall[]
  finishReason: string
  usage?: LlmUsage
  /**
   * **真发出去的那个模型**（由 transport 填，缺省只在伪 transport / 旧实现里没有）。
   *
   * 为什么调用方不能自己推：`options.model` 只是「请求方声明的」，主模型 capacity（429/529）
   * 持续超限时 `withModelFallback` 会**逐模型重发**，成功那一轮用的可能是 fallback 链里的另一个。
   * 此前 `message/assistant.model`、成本计价、缓存断裂归因三处都按「声明的模型」记账
   * ⇒ fallback 一旦发生，日志里的模型身份、按模型算的钱、归因点名的模型**全是错的**
   * （2026-10-23，`G1-04` 自审 M1 的第三半）。同理决策点（`before/request`）改过的 model 也经它体现。
   */
  servedModel?: string
}

/**
 * 真实 token 用量（spec/llm-transport.md 演进节 + spec/session-event.md 演进节）。
 * 字段名映射自真 provider 探针（**不是猜的**）：
 *   `prompt_tokens_details.cached_tokens` → `cachedTokens`（**缓存命中**：定价上通常便宜一个量级，
 *     也是「prompt cache 有没有生效」的唯一观测面）
 *   `completion_tokens_details.reasoning_tokens` → `reasoningTokens`（思维链占用的输出量——
 *     已含在 completionTokens 内，单独记是为了解释「为什么回复这么短」）
 * `total_tokens` **不记**（= prompt+completion，可派生；本仓不存冗余状态）。
 * 缺省 = provider 未回该项（**不写 0**：「没拿到」≠「是 0」）。
 */
export interface LlmUsage {
  promptTokens: number
  completionTokens: number
  cachedTokens?: number
  reasoningTokens?: number
}

interface RawChatCompletion {
  choices?: {
    finish_reason?: string
    message?: {
      content?: string | null
      reasoning_content?: string | null
      tool_calls?: {
        id?: string
        type?: string
        function?: { name?: string; arguments?: string }
      }[]
    }
  }[]
  usage?: RawUsage
}

/** 原始 usage 载荷（provider 字段名；经 parseUsage 映射为本仓命名）。 */
interface RawUsage {
  prompt_tokens?: number
  completion_tokens?: number
  /** provider 会发；**接收但不用**（= prompt+completion，可派生——本仓不存冗余状态）。 */
  total_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number } | null
  completion_tokens_details?: { reasoning_tokens?: number } | null
}

/** 原始 usage → 本仓命名（**两条路径单一来源**：非流式与流式都走它）。缺省项不写（不伪造 0）。 */
export function parseUsage(raw: RawUsage | null | undefined): LlmUsage | undefined {
  if (!raw || (raw.prompt_tokens === undefined && raw.completion_tokens === undefined)) return undefined
  const cached = raw.prompt_tokens_details?.cached_tokens
  const reasoning = raw.completion_tokens_details?.reasoning_tokens
  return {
    promptTokens: raw.prompt_tokens ?? 0,
    completionTokens: raw.completion_tokens ?? 0,
    ...(typeof cached === 'number' ? { cachedTokens: cached } : {}),
    ...(typeof reasoning === 'number' ? { reasoningTokens: reasoning } : {}),
  }
}

/** 流式 SSE chunk（spec/streaming.md §3：delta.content / reasoning_content / tool_calls 分片 / finish_reason / usage）。 */
interface RawStreamChunk {
  choices?: {
    delta?: {
      content?: string
      reasoning_content?: string
      /** 流式 tool_calls delta：按 index 关联，首块带 id/name，arguments 跨块拼接（聚合规则见 `stream-tool-calls.ts`）。 */
      tool_calls?: ToolCallDelta[]
    }
    finish_reason?: string
  }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
  /**
   * **上游把错误塞在 200 的流里**（实测：本地 codemaker 对不支持的模型就回这个形状）。
   * 有的网关给对象（`{code, message}`），有的给字符串——两种都认，见 `streamErrorOf`。
   */
  error?: unknown
}

/**
 * 从一个流式分片里认出「流内错误」（spec/llm-transport.md 演进节）。
 * 兼容两种形状：`{error:{code,message}}` 与 `{error:"…"}`。返回 null = 这一片正常。
 *
 * 抽成**导出纯函数**是为了判据能直接喂真形状（同 `parseUsage` 的做法）。
 */
export function streamErrorOf(chunk: unknown): { code: string | undefined; message: string } | null {
  if (typeof chunk !== 'object' || chunk === null) return null
  const err = (chunk as { error?: unknown }).error
  if (err === undefined || err === null) return null
  if (typeof err === 'string') return { code: undefined, message: err }
  if (typeof err !== 'object') return { code: undefined, message: String(err) }
  const rec = err as { code?: unknown; message?: unknown; type?: unknown }
  const code = typeof rec.code === 'string' ? rec.code : typeof rec.type === 'string' ? rec.type : undefined
  const message = typeof rec.message === 'string' ? rec.message : JSON.stringify(err)
  return { code, message }
}

/**
 * 默认请求超时（只盖首字节；流式正文另由 idle watchdog 兜）。可被 env `DALUO_LLM_TIMEOUT_MS` 覆盖。
 *
 * **导出**（`P0-03` 第四件 · 超时开枪次序）：这是**内层**——外层（停顿看门狗等）必须**严格晚于**
 * 它 + 一个 grace，否则外层抢先开枪会把这条可诊断的错误（`LlmTimeoutError`）换成一个笼统的
 * 「没进展」，而且丢掉部分产出（上游事故：外层 30s 早于内层预算开枪，`delegate` 调用被 reject）。
 * 故 `agent/timeout-ladder.ts` 要按**同一份数字**校验次序，不能各写一份。
 */
export const LLM_FIRST_BYTE_TIMEOUT_MS = 120_000
/** 默认流式 idle 阈值（无 chunk 超时 → abort，对齐上游 90s watchdog）。 */
export const LLM_STREAM_IDLE_MS = 90_000
/** 默认最大重试次数（0 = 只试 1 次；对齐上游可配，取小保交互延迟）。 */
const DEFAULT_MAX_RETRIES = 2

export interface LlmClientRetryOpts {
  /** 单请求最多重试次数（0 = 只试 1 次）。 */
  maxRetries?: number
  /** 指数退避基数 ms（测试缩倍保快；缺省 500）。 */
  baseDelayMs?: number
  /** 主模型 capacity 超限后逐一切换的重试模型链（529/429 触发；缺省无 fallback）。 */
  fallbackModels?: readonly string[]
  /** 流式 idle 阈值 ms（无 chunk 超时 abort；缺省 90s）。 */
  streamIdleTimeoutMs?: number
}

/**
 * `Retry-After` 解析（`G7-07`）：**三形态**都要认，认不出才退避兜底（`undefined`）。
 *
 * ① `retry-after-ms`（毫秒，OpenAI 的流式错误帧用这个名字）**优先**；
 * ② `retry-after` 的**整数秒**；③ `retry-after` 的 **HTTP-date**（RFC 7231，算出与 `now` 的差）。
 *
 * 为什么三形态都要：服务端**说多久就等多久**是我们的退避纪律——只认整数秒时，另外两种形态会被
 * 当成「没说要」而落到指数退避（可能比服务端要求的**更短**，于是立刻再撞一次限流；
 * 或**更长**，白等）。过去的时间点 ⇒ 0（立刻重试），不是负数。
 *
 * 导出只为判据直测（纯函数）。
 */
export function parseRetryAfterMs(
  retryAfter: string | null,
  retryAfterMs: string | null = null,
  now: number = Date.now(),
): number | undefined {
  if (retryAfterMs !== null && retryAfterMs.trim() !== '') {
    const ms = Number(retryAfterMs.trim())
    if (Number.isFinite(ms) && ms >= 0) return ms
  }
  if (retryAfter === null || retryAfter.trim() === '') return undefined
  const 原文 = retryAfter.trim()
  // 整数秒（HTTP 规范里的 delta-seconds）
  if (/^\d+$/.test(原文)) return Number(原文) * 1000
  // HTTP-date（RFC 7231 三种格式里最常见的一种 + Date.parse 能认的那些）
  const t = Date.parse(原文)
  if (Number.isFinite(t)) return Math.max(0, t - now)
  return undefined
}

export class LlmClient {
  private readonly config: LlmConfig
  private readonly doFetch: typeof fetch
  private readonly timeoutMs: number
  private readonly maxRetries: number
  private readonly baseDelayMs: number
  private readonly fallbackModels: readonly string[]
  private readonly streamIdleMs: number
  /** 遥测（无则零开销）；由载体经 `withTelemetry` 注入。 */
  private readonly 遥测?: GenerationTelemetry

  /** 构造时的 model（决策点默认用它；可经 complete options 覆盖）。 */
  /**
   * 这个客户端的模型是否支持图像输入：**模型条目（visionByModel）> provider/env 兜底**，**现算**——
   * `withModel` 换模型（成员/议事会席位/会话内切换）后能力位自动跟着换，不需要重解析 env，
   * 也不会把 A 模型的能力带到 B 模型上（spec/mcp-client.md 决议节：模型条目赢，env 只当兜底）。
   */
  get supportsVision(): boolean {
    const perModel = this.config.visionByModel?.[this.config.model]
    return perModel !== undefined ? perModel : this.config.vision === true
  }

  get model(): string {
    return this.config.model
  }

  /**
   * 本次生效的主模型 chain（`model` + `fallbackModels` 去重，顺序即切换顺序）。
   *
   * **装配期要用它**：capacity 错（429/529）时 transport 会换到链上后面的模型
   * （`withModelFallback`），所以「这一份 client 可能用哪些模型」是一个**集合**，不是一个名字。
   * 定价/能力位这类「按模型」的装配期校验只看 `model` 会漏掉链上其余模型（`G7-31` 的悬案就出在这）。
   */
  get modelChain(): readonly string[] {
    return modelChainOf(this.model, this.fallbackModels)
  }

  /**
   * 构造时的接口地址（**只读**，给「设置页显示当前进程在用哪个连接」用）。
   * 端点 URL 不是秘密（密钥才是）；设置页要能如实告诉用户「你改的这份**不是**现在跑的那份」——
   * 少了它，用户改完 config.json 却发现行为没变，只能猜。
   */
  get baseUrl(): string {
    return this.config.baseUrl
  }

  constructor(
    config: LlmConfig,
    doFetch: typeof fetch = fetch,
    timeoutMs?: number,
    retry: LlmClientRetryOpts = {},
    遥测?: GenerationTelemetry,
  ) {
    this.config = config
    this.doFetch = doFetch
    // 三级取超时：构造入参 > config（env `DALUO_LLM_TIMEOUT_MS`）> 默认 120s。
    // config 这级是补的：产品入口只 `new LlmClient(config)`、从不传入参，此前 env 配了也不生效
    // （spec/llm-transport.md 却写「默认如 120s，可配」）。maxRetries/fallbackModels 同款三级。
    this.timeoutMs = timeoutMs ?? config.timeoutMs ?? LLM_FIRST_BYTE_TIMEOUT_MS
    this.maxRetries = retry.maxRetries ?? config.maxRetries ?? DEFAULT_MAX_RETRIES
    this.baseDelayMs = retry.baseDelayMs ?? 500
    this.fallbackModels = retry.fallbackModels ?? config.fallbackModels ?? []
    this.streamIdleMs = retry.streamIdleTimeoutMs ?? LLM_STREAM_IDLE_MS
    this.遥测 = 遥测
  }

  /**
   * 派生一个**带遥测**的同配置客户端（`D-26`）：`LlmClient` 只认 `GenerationTelemetry` 这一半接口，
   * 不依赖任何 OTel 库。载体每 run 调一次（父 trace 由遥测的 AsyncLocalStorage 决定）。
   */
  withTelemetry(遥测: GenerationTelemetry | undefined): LlmClient {
    return new LlmClient(this.config, this.doFetch, this.timeoutMs, {
      maxRetries: this.maxRetries,
      baseDelayMs: this.baseDelayMs,
      fallbackModels: this.fallbackModels,
      streamIdleTimeoutMs: this.streamIdleMs,
    }, 遥测)
  }

  /**
   * 派生一个**同连接、不同模型**的客户端（spec/agent-team.md 决策 9：成员独立模型）。
   *
   * 用途：团队成员的**异构议事会**——约束席位用不同模型，才不会与提案席位共享同一盲区
   * （同一模型自审等于没审）。对齐 Tianshu `CouncilSeat.provider/model`
   * （`council-routing.ts:19-24`：「席位专属 provider/model…实现异构议事会」）。
   *
   * 复用 baseUrl/apiKey/fetch/超时/重试配置，仅换 model——成员与 Root 打同一个端点，
   * 只是模型不同（daluo 的 LlmConfig 是单一 endpoint，不引入多 provider 注册表；
   * 需要跨端点时由装配方传完整新 client）。
   */
  withModel(model: string): LlmClient {
    return this.withConfig({ model })
  }

  /**
   * 派生一个**带上厂商自定义请求头**的客户端（`spec/llm-transport.md` 演进「自定义请求头」）。
   * 派生而非改 this：头里有一类**每请求都变**（网关的归因 id），长事务实例不该被改。
   * 合并语义**新值覆盖旧值**；合法性由调用方把握（`env` 入口走 `assertExtraHeaders`）。
   */
  withHeaders(headers: Record<string, string>): LlmClient {
    return this.withConfig({ extraHeaders: { ...(this.config.extraHeaders ?? {}), ...headers } })
  }

  /**
   * 派生一个**只换连接参数**的客户端（baseUrl / apiKey / model / extraHeaders）：其余全复用
   * （doFetch、超时、重试、退避、fallback、流空闲上限）——**这是「设置页改完立刻生效」的落点**
   * （spec/web-ui.md 决策 43）：换连接不该顺带把传输层参数换成另一套。
   * @param patch - 要覆盖的连接字段（未给的保持原值）。
   * @returns 新客户端；原实例不变（在跑的那一轮继续用它，会话是长事务）。
   */
  withConfig(patch: { baseUrl?: string; apiKey?: string; model?: string; extraHeaders?: Record<string, string> }): LlmClient {
    return new LlmClient({ ...this.config, ...patch }, this.doFetch, this.timeoutMs, {
      maxRetries: this.maxRetries,
      baseDelayMs: this.baseDelayMs,
      fallbackModels: this.fallbackModels,
      streamIdleTimeoutMs: this.streamIdleMs,
    }, this.遥测)
  }

  /**
   * 派生一个**整套 LLM 配置都换掉**的客户端（连接 + 能力位 + 生成参数），传输层原样复用
   * （doFetch、超时、重试、退避、流空闲上限）。
   *
   * **为什么 `withConfig` 不够**（spec/tui.md 刀53 跨提供方切模型）：`withConfig` 只换 baseUrl/apiKey/model，
   * 而 `vision` / `visionByModel` / `charsPerToken` / `contextWindowTokens` 是**提供方属性**——
   * 只换连接会把 A 家的视觉能力位带到 B 家（模型会以为自己看得见图，请求里却没有图），
   * 窗口停在旧家则压缩阈值算错。所以跨家切换必须整份换，且**只换这一份**：传输层参数
   * （重试/超时/fallback）属于「这台机器怎么发请求」，不该跟着提供方漂。
   *
   * 保留经构造注入的 `doFetch`：测试与网页端（决策 43）注入的 fetch 不能被一次切换抹掉。
   */
  withLlmConfig(config: LlmConfig): LlmClient {
    return new LlmClient(config, this.doFetch, this.timeoutMs, {
      maxRetries: this.maxRetries,
      baseDelayMs: this.baseDelayMs,
      fallbackModels: this.fallbackModels,
      streamIdleTimeoutMs: this.streamIdleMs,
    }, this.遥测)
  }

  /**
   * 列这个 endpoint 的模型（OpenAI 兼容 `GET {baseUrl}/models`）——会话内模型切换的目录来源
   * （spec/session-model.md 决策 2）。复用同一份 baseUrl/apiKey/fetch/超时：**目录与调用走同一条路**，
   * 不给 UI 单开一条网络面。
   *
   * 失败**抛**（由调用方转成目录里的 `failure` 字段，而不是把整个目录变成 500）：
   * 上游同款态度——一个 provider 取不到，不该让别的（我们这里就是「当前值 + 已知清单」）也看不见。
   */
  async listModels(signal?: AbortSignal): Promise<string[]> {
    /**
     * **Anthropic 协议没有 `GET /models`**（`X-02`）：如实拒绝，而不是拿 `/models` 撞一个 404 再报
     * 「列模型失败：HTTP 404」——那会让人以为是网络/凭证问题。调用方拿到的仍是「抛」，
     * 由目录层转成 `failure`（同一条纪律：取不到就不假装有）。
     */
    if (this.config.protocol === 'anthropic') {
      throw new Error('列模型暂不支持 anthropic 协议（Anthropic Messages 没有 GET /models 端点）——请直接填模型名')
    }
    const url = `${this.config.baseUrl.replace(/\/+$/, '')}/models`
    const response = await this.doFetch(url, {
      method: 'GET',
      // 自定义头在**前**，`Authorization` 在**后**：即便静态表里混进了同名键，凭证也不会被它改写
      // （`assertExtraHeaders` 已在入口拒掉 authorization；这里是第二道，防的是代码级 `withHeaders`）
      // **无密钥（本机回环端点）⇒ 整个 Authorization 键不出现**（`V-03`）：不发空的 `Bearer `。
      headers: {
        ...sendableExtraHeaders(this.config.extraHeaders),
        ...(this.config.apiKey !== '' ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
      },
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) {
      // **把 provider 的原话带上**（截断防爆）：401/404/429 的差别全在响应体里
      // （`invalid api key` / `model not found` / 限流文案）——只报状态码等于让用户去猜，
      // 而「设置页的测试连接」正是要回答「为什么不通」。
      let detail = ''
      try {
        detail = (await response.text()).replace(/\s+/g, ' ').trim().slice(0, 300)
      } catch {
        /* 读不到就算了：状态码本身仍有信息 */
      }
      throw new Error(`列模型失败：HTTP ${response.status}（GET ${url}）${detail === '' ? '' : '：' + detail}`)
    }
    const body = (await response.json()) as unknown
    const data = typeof body === 'object' && body !== null ? (body as { data?: unknown }).data : undefined
    if (!Array.isArray(data)) throw new Error(`列模型失败：响应里没有 data 数组（GET ${url}）`)
    const ids = data
      .map((item) => (typeof item === 'object' && item !== null ? (item as { id?: unknown }).id : undefined))
      .filter((id): id is string => typeof id === 'string' && id.trim() !== '')
    if (ids.length === 0) throw new Error(`列模型失败：data 里没有可用的 id（GET ${url}）`)
    return [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  }

  /**
   * options.model 覆盖构造 model；options.tools 传工具声明（tool 循环，spec/tool-loop.md）。
   * 主模型 529/429 持续超限 → 逐模型 fallback 重发（capacity 判定，非 4xx 硬错）。
   */
  async complete(
    messages: readonly ChatMessage[],
    options: { model?: string; tools?: readonly LlmToolDef[]; signal?: AbortSignal } & LlmGenerationParams = {},
  ): Promise<LlmResponse> {
    // 链首 = 请求方覆盖的 model（before/request 决策点可改）——不是构造 model；fallback 从其后追加
    const primary = options.model ?? this.config.model
    // generation span 覆盖**整次调用**（含内部重试/fallback，与 `durationMs` 同口径）。
    const 生成 = this.遥测?.startGeneration({ model: primary, provider: this.config.protocol })
    if (this.遥测?.capturesContent === true) 生成?.setInput(请求正文(messages))
    try {
      const 结果 = await this.withModelFallback(primary, (model) => this.completeOnce(messages, { ...options, model }, 生成))
      if (this.遥测?.capturesContent === true) 生成?.setOutput(结果正文(结果))
      生成?.end({ status: 'ok', attributes: 生成属性(结果, primary) })
      return 结果
    } catch (error) {
      生成?.end({ status: 'error', message: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }

  /** 单模型一次完整非流式完成（含内部 retry）。 */
  private async completeOnce(
    messages: readonly ChatMessage[],
    options: { model?: string; tools?: readonly LlmToolDef[]; signal?: AbortSignal } & LlmGenerationParams,
    生成?: 遥测Span,
  ): Promise<LlmResponse> {
    const response = await this.fetchWithRetry(messages, { ...options, stream: false }, 生成)
    const 体 = await 读响应体<unknown>(response, this.timeoutMs)
    // 协议分叉（`X-02`）：解析器各自认自己的形状，但**产出同一个 `LlmResponse`**
    if (this.config.protocol === 'anthropic') return parseAnthropicResponse(体)
    const raw = 体 as RawChatCompletion
    const message = raw.choices?.[0]?.message
    // choices 缺失/空 = 上游异常（非正常完成），fail loud——不静默返回空成功（否则上层误当完成）。
    if (!message) {
      throw new Error(`LLM response missing choices[0].message${describeUnexpectedBody(raw)}`)
    }
    const toolCalls = (message.tool_calls ?? [])
      .filter((tc) => tc.id !== undefined && tc.function?.name !== undefined)
      .map((tc) => ({
        id: tc.id!,
        type: 'function' as const,
        name: tc.function!.name!,
        arguments: tc.function?.arguments ?? '',
      }))
    return {
      content: message.content ?? '',
      ...(message.reasoning_content ? { reasoning: message.reasoning_content } : {}),
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      finishReason: raw.choices?.[0]?.finish_reason ?? '',
      ...(parseUsage(raw.usage) ? { usage: parseUsage(raw.usage)! } : {}),
    }
  }

  /**
   * 流式 SSE（spec/streaming.md）：stream:true 逐块收，onDelta 实时回调内容/思维链增量，
   * 结束聚合出完整 LlmResponse（与 complete 同形）。delta 仅回调不外发（不进事件日志）。
   * 演进：idle watchdog（无 chunk 超 streamIdleMs → cancel + LlmTimeoutError）；usage 流式累计。
   */
  async completeStream(
    messages: readonly ChatMessage[],
    options: { model?: string; tools?: readonly LlmToolDef[]; onDelta?: (d: { kind: 'text' | 'reasoning'; text: string }) => void; signal?: AbortSignal } & LlmGenerationParams = {},
  ): Promise<LlmResponse> {
    const primary = options.model ?? this.config.model
    const 生成 = this.遥测?.startGeneration({ model: primary, provider: this.config.protocol })
    if (this.遥测?.capturesContent === true) 生成?.setInput(请求正文(messages))
    let 已首包 = false
    const 原delta = options.onDelta
    const 带上首包 = 生成 === undefined
      ? options
      : {
          ...options,
          onDelta: (d: { kind: 'text' | 'reasoning'; text: string }) => {
            if (!已首包) { 已首包 = true; 生成.markFirstToken() }
            原delta?.(d)
          },
        }
    try {
      const 结果 = await this.withModelFallback(primary, (model) => this.completeStreamOnce(messages, { ...带上首包, model }, 生成))
      if (this.遥测?.capturesContent === true) 生成?.setOutput(结果正文(结果))
      生成?.end({ status: 'ok', attributes: 生成属性(结果, primary) })
      return 结果
    } catch (error) {
      生成?.end({ status: 'error', message: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }

  private async completeStreamOnce(
    messages: readonly ChatMessage[],
    options: { model?: string; tools?: readonly LlmToolDef[]; onDelta?: (d: { kind: 'text' | 'reasoning'; text: string }) => void; signal?: AbortSignal } & LlmGenerationParams,
    生成?: 遥测Span,
  ): Promise<LlmResponse> {
    const response = await this.fetchWithRetry(messages, { ...options, stream: true }, 生成)
    if (!response.body) throw new Error('LLM streaming: response has no body')
    /**
     * **`stream:true` 被忽略 ⇒ 按非流式解析**（2026-09-19，被一条既有判据逼出来的）。
     *
     * 有的上游/网关不认 `stream`，照样回 **200 + 普通 JSON**（不是 SSE）。改前这里一律当 SSE 读：
     * 没有 `data:` 行 ⇒ 一个帧都没有 ⇒ 文本停在空串 ⇒ **静默空回复**。
     * 本仓的假 provider 就长这样，而那条判据此前一直是绿的（它只断言 200，不查回复内容）——
     * 是「全空就抛错」那条兜底把它照出来的。**真实世界同样存在**（网关不实现流式），
     * 所以正确的处置不是报错，而是**退回按非流式解析**：用户照样拿到回复。
     *
     * **判据看的是「体」而不是只看 `content-type`**：第一版只认头，结果把一批**没设 SSE 头、
     * 体却是 SSE** 的桩（本仓好几处这么写）全判成了非 SSE，4 条既有判据当场翻红。
     * 所以：头说是 SSE ⇒ 走下面的增量读；头没说 ⇒ 先把体读出来**看它像不像 SSE**（有 `data:` 行），
     * 像就按 SSE 批量解析、不像才按 JSON 解析。三条路都不猜、不丢内容。
     */
    const ctype = response.headers.get('content-type') ?? ''
    /** 头没说 SSE 但**体像 SSE**时，体已经在这一步读完了（下面用同一个解析器吃它）。 */
    let 预读 = ''
    if (!ctype.includes('text/event-stream')) {
      const text = await response.text()
      const 像SSE = /(^|\n)\s*data:/.test(text)
      if (!像SSE) {
        // 协议分叉（`X-02`）：上游不认 stream、回了一整条 JSON —— 按各自协议解析（不猜）
        if (this.config.protocol === 'anthropic') {
          const r = parseAnthropicResponse(JSON.parse(text))
          if (r.content !== '') options.onDelta?.({ kind: 'text', text: r.content })
          return r
        }
        const raw = JSON.parse(text) as RawChatCompletion
        const message = raw.choices?.[0]?.message
        if (!message) throw new LlmStreamError('LLM streaming: 上游返回了非 SSE、且没有 choices[0].message 的响应')
        const toolCalls = (message.tool_calls ?? [])
          .filter((tc) => tc.id !== undefined && tc.function?.name !== undefined)
          .map((tc) => ({ id: tc.id!, type: 'function' as const, name: tc.function!.name!, arguments: tc.function?.arguments ?? '' }))
        const content = message.content ?? ''
        // 增量回调照发一次（页面靠它渲染；非流式下就是「一次性一帧」）
        if (content !== '') options.onDelta?.({ kind: 'text', text: content })
        if (message.reasoning_content) options.onDelta?.({ kind: 'reasoning', text: message.reasoning_content })
        return {
          content,
          ...(message.reasoning_content ? { reasoning: message.reasoning_content } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          finishReason: raw.choices?.[0]?.finish_reason ?? '',
          ...(parseUsage(raw.usage) ? { usage: parseUsage(raw.usage)! } : {}),
        }
      }
      // 体像 SSE ⇒ 记下来，**走下面同一个解析器**（体已被 text() 读完，不能再取 reader）
      预读 = text
    }

    let content = ''
    let reasoning = ''
    let finishReason = ''
    let usage: LlmUsage | undefined
    /** 协议分叉（`X-02`）：Anthropic 的 SSE 事件翻译器（只持形式差异，聚合仍在下面）。 */
    const 读Anthropic = this.config.protocol === 'anthropic' ? createAnthropicStreamReader() : undefined
    // tool_calls 流式聚合：身份规则（id 优先、缺 index 也能分开多调用）在 `stream-tool-calls.ts`
    const toolCallsAcc = createToolCallAcc()
    const onDelta = options.onDelta
    // **预读过了就不能再取 reader**（`response.text()` 已经把 body 锁住——第一版把这一句写在上面，
    // 于是「头不是 SSE 但体是 SSE」那条路当场抛 `Invalid state: ReadableStream is locked`）。
    // 两条路互斥：预读有内容 ⇒ 只吃预读；否则才从流里逐块读。
    const reader = 预读 === '' ? response.body.getReader() : null
    const decoder = new TextDecoder()
    let buffer = ''
    /** 是否见到过**完成标记**：`finish_reason` 或真正的 `[DONE]`（2026-10-31，见 finishStream）。 */
    let 见到完成标记 = false
    /** 收尾（[DONE] 与「流读完」两条路共用）。 */
    const 收尾 = (): LlmResponse => this.finishStream({ content, reasoning, finishReason, toolCallsAcc, usage, 完成标记: 见到完成标记 })
    /**
     * **吃一段 SSE 文本**（真流式的每个 chunk、以及「头没说 SSE 但体是 SSE」时的整段体，
     * 都走这一个函数）——抽出来是因为「再写第二份」必然与第一份漂移，而这里每一条分支
     * 都对应一次真实事故（流内错误帧、tool_calls 跨块拼接、usage 末块累计、[DONE] 收尾）。
     */
    const 吃 = (text: string): boolean => {
      buffer += text
      let idx: number
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice('data:'.length).trim()
        if (data === '[DONE]') {
          见到完成标记 = true
          return true
        }
        let chunk: RawStreamChunk | null
        try {
          chunk = JSON.parse(data) as RawStreamChunk | null
        } catch {
          continue // 坏行忽略，不断流（流式是过程态，非真相）
        }
        // **流内错误必须报出来**（spec/llm-transport.md 演进节）：有的上游拿 200 回错误
        // （本地 codemaker 对不支持的模型就是这样）。不认这一帧的话，下面所有分支都不命中，
        // 文本停在空串 ⇒ 一轮"成功"结束、会话里落一条空 assistant、页面白屏无提示。
        if (读Anthropic !== undefined) {
          const 译 = 读Anthropic.吃(chunk)
          if (译.error !== undefined) throw new LlmStreamError(`LLM 流内错误：${译.error.message}`, 译.error.code)
          if (译.text !== undefined) {
            content += 译.text
            onDelta?.({ kind: 'text', text: 译.text })
          }
          pushAnthropicToolCallDelta(toolCallsAcc, 译.toolCallDelta)
          if (译.finishReason !== undefined) finishReason = 译.finishReason
          if (译.usage !== undefined) usage = 译.usage
          if (译.done === true || 读Anthropic.见到完成标记()) {
            见到完成标记 = true
            return true
          }
          continue
        }
        const 流错误 = streamErrorOf(chunk)
        if (流错误 !== null) throw new LlmStreamError(`LLM 流内错误：${流错误.message}`, 流错误.code)
        const choice = chunk?.choices?.[0]
        const delta = choice?.delta
        if (delta?.content) {
          content += delta.content
          onDelta?.({ kind: 'text', text: delta.content })
        }
        if (delta?.reasoning_content) {
          reasoning += delta.reasoning_content
          onDelta?.({ kind: 'reasoning', text: delta.reasoning_content })
        }
        // tool_calls delta 聚合（spec/streaming.md §3；身份规则与矛盾判定见 `stream-tool-calls.ts`）
        pushToolCallDeltas(toolCallsAcc, delta?.tool_calls ?? [])
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason
          见到完成标记 = true
        }
        // usage 流式累计（OpenAI 兼容常在末块带 usage）；解析与**非流式同一来源** parseUsage
        const parsed = parseUsage(chunk?.usage)
        if (parsed) usage = parsed
      }
      return false
    }
    // 头没说 SSE 但体像 SSE：体已经在上面读完了，**用同一个解析器吃它**（不复制第二份解析）
    if (预读 !== '') {
      吃(预读)
      return 收尾()
    }
    for (;;) {
      const { done, value } = await this.nextChunk(reader!)
      if (done) break
      if (吃(decoder.decode(value, { stream: true }))) return 收尾()
    }
    return 收尾()
  }

  /**
   * 流式读下一个 chunk（idle watchdog：超 streamIdleMs 无数据 → cancel 流 + LlmTimeoutError）。
   *
   * **超时一旦触发就是权威**（2026-09-19 修，被一条既有判据逼出来的）：`reader.cancel()` 会把
   * **挂起中的 `read()` 以 `{done:true}` 解掉**，于是 `Promise.race` 有时让「流正常结束」赢过超时
   * ——那条路改前是**静默返回空**（于是判据"侥幸绿"），加了「全空就抛错」的兜底才现形。
   * 现在用 `超时` 旗子把它钉死：超时之后即使 read 先落地，也照样抛 LlmTimeoutError。
   */
  private async nextChunk(
    reader: ReadableStreamDefaultReader<Uint8Array>,
  ): Promise<{ done: boolean; value?: Uint8Array }> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let 超时 = false
    const idle = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        超时 = true
        void reader.cancel().catch(() => {})
        reject(new LlmTimeoutError(`LLM streaming: idle 超过 ${this.streamIdleMs}ms 无数据（watchdog）`))
      }, this.streamIdleMs)
    })
    try {
      const r = await Promise.race([reader.read(), idle])
      if (超时) throw new LlmTimeoutError(`LLM streaming: idle 超过 ${this.streamIdleMs}ms 无数据（watchdog）`)
      return r
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /** 流式聚合收尾：合成完整 LlmResponse（含 tool_calls + usage）；finish=tool_calls 但无聚合 → fail loud（防误判）。 */
  private finishStream(r: {
    content: string
    reasoning: string
    finishReason: string
    toolCallsAcc: ToolCallAcc
    usage?: LlmUsage
    /** 流里见到过完成标记（`finish_reason` 或 `[DONE]`）——见下面的截断判据。 */
    完成标记: boolean
  }): LlmResponse {
    // 收尾的「拼接痕迹」检查也在里面（issue #20）：拼错的 arguments 不往下游传
    const toolCalls: LlmToolCall[] = finishToolCalls(r.toolCallsAcc).map((tc) => ({ ...tc, type: 'function' as const }))
    if (r.finishReason === 'tool_calls' && toolCalls.length === 0) {
      throw new Error('LLM streaming: finish_reason=tool_calls 但流式无 tool_calls delta（上游异常）')
    }
    /**
     * **一个有效帧都没收到 ⇒ 不当作「模型什么都没说」**（spec/llm-transport.md 演进节）。
     *
     * 为什么需要这条兜底：错误并不总是以 `{error:…}` 的形状出现（那一种上面已经单独报了）。
     * 剩下那些没被认出的异常形状（网关的 `{"detail":…}`、`{"status":"error"}`…）在解析循环里
     * 全都不命中任何分支 —— 于是「流读完了、什么都没拿到」会被当成一次**正常的空回答**，
     * 落一条空 assistant 消息。这条把它翻成 fail loud：文本、思维链、工具调用、finish_reason、usage
     * **五样全空**才算「什么都没收到」；只要上游给了其中任一样，就按正常完成走（例如只回思维链是合法的）。
     */
    if (r.content === '' && r.reasoning === '' && toolCalls.length === 0
      && r.finishReason === '' && r.usage === undefined) {
      throw new LlmStreamError('LLM streaming: 流已结束但一个有效帧都没收到（上游返回了无法识别的形状？）')
    }
    /**
     * **有产出、但没有完成标记就干净关流 ⇒ 判截断**（2026-10-31，上游复盘 wave-agent `2a60e49fd`）。
     *
     * 真实形态：网关在 SSE 已开流后发生 transport error，只能干净关流 ⇒ 客户端读到 EOF，既无错误帧、
     * 也无 `finish_reason`/`[DONE]` ⇒ 半截回答被当**正常完成**落进会话、loop 静默停止（静默假成功，
     * 比报错更坏）。idle watchdog 管不到这一路（它只在**无数据**时触发，干净 EOF 不触发）。
     *
     * 判据只认**协议标记**、不认内容像不像半截：`finish_reason` 与 `[DONE]` 任一到场即合格（有的
     * 合规上游只发 `[DONE]`、有的末块只带 `finish_reason`）。用户中止走 abort 路径（抛 AbortError），
     * 不会落到这里，故不需要额外的 aborted 判断。
     *
     * **只检测、不自动重发**：`spec/llm-transport.md` 的 `G7-33` 拒绝「流中断 ⇒ 改非流式重发」的
     * 两条理由（同一次请求的计费与副作用说不清）仍然成立；要谈重发先按那条触发条件量中断率与代价。
     */
    if (!r.完成标记 && r.finishReason === '' && (r.content !== '' || r.reasoning !== '' || toolCalls.length > 0)) {
      throw new LlmStreamError('LLM streaming: 流在收到完成标记（finish_reason 或 [DONE]）之前就结束了——内容可能被截断')
    }
    return {
      content: r.content,
      ...(r.reasoning ? { reasoning: r.reasoning } : {}),
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      finishReason: r.finishReason,
      ...(r.usage ? { usage: r.usage } : {}),
    }
  }

  /**
   * 主模型 chain（primary + fallbackModels 去重）逐一切换：单模型完整尝试（含内部 retry）失败
   * 且是 capacity 错（529/429）→ 换下一模型整轮重发；非 capacity 错/链耗尽 → 上抛最后错误。
   * primary = 本次请求生效的 model（决策点 override 或构造默认）；fallback 从其后追加。
   */
  private async withModelFallback(primary: string, fn: (model: string) => Promise<LlmResponse>): Promise<LlmResponse> {
    const chain = modelChainOf(primary, this.fallbackModels)
    let lastErr: unknown
    for (const model of chain) {
      try {
        // 成功那一轮**回填真发出去的模型**（`servedModel`）：上层据此记日志/算钱/归因。
        // 不改 `fn` 的返回形状，只在这一处加字段 ⇒ complete 与 completeStream 两条路同时兑现。
        return { ...(await fn(model)), servedModel: model }
      } catch (err) {
        lastErr = err
        if (!isCapacityError(err) || model === chain[chain.length - 1]) throw err // 非 capacity 或链耗尽 → 抛
        // 否则换下一模型重发
      }
    }
    throw lastErr
  }

  /**
   * 带 retry 的请求：withRetry 包单次 fetchOnce——
   * retryable 错（429/5xx/529/网络）指数退避重试，Retry-After 头优先；超时/用户 abort/4xx 硬错即时抛。
   */
  private async fetchWithRetry(
    messages: readonly ChatMessage[],
    options: { model?: string; tools?: readonly LlmToolDef[]; stream: boolean; signal?: AbortSignal } & LlmGenerationParams,
    生成?: 遥测Span,
  ): Promise<Response> {
    const retryOpts: WithRetryOptions<Response> = {
      maxRetries: this.maxRetries,
      baseDelayMs: this.baseDelayMs,
      isRetryable: isRetryableError,
      retryAfterMs: (err) => (err instanceof LlmHttpError ? err.retryAfterMs : undefined),
      signal: options.signal, // 外部 abort（subagent stop）在退避 sleep 期间也打断（withRetry abort-aware sleep）
      onRetry: () => { 生成?.markRetry() },
      attempt: async (attemptNo) => {
        // 每次尝试一个子 span（重试的起止可单独看）；流式下它止于**响应头**，整段流由 generation 覆盖。
        const 尝试 = 生成?.startAttempt(attemptNo)
        尝试?.setAttribute('gen_ai.request.model', options.model ?? this.config.model)
        try {
          const response = await this.fetchOnce(messages, options)
          尝试?.end({ status: 'ok' })
          return response
        } catch (error) {
          尝试?.end({ status: 'error', message: error instanceof Error ? error.message : String(error) })
          throw error
        }
      },
    }
    return withRetry(retryOpts)
  }

  /** 单次请求构造（attempt 内）：URL/header/AbortController+timeout/stream/tools/错误分类。返回 ok 的 Response。 */
  private async fetchOnce(
    messages: readonly ChatMessage[],
    options: { model?: string; tools?: readonly LlmToolDef[]; stream: boolean; signal?: AbortSignal } & LlmGenerationParams,
  ): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    // 外部 signal（子代理 stop）与内部超时 controller 合并——任一 abort 都断 fetch。
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal
    try {
      /**
       * **协议分叉**（`X-02`）：只分叉**请求形状**（端点 / 头 / 体）。
       *
       * **不能在这里 `return` 掉**：非 2xx 的处置（`LlmHttpError` + `Retry-After` + request-id）与
       * 重试/换模型全在下面那一段与本类里 —— 第一版在这个分支里直接 `return doFetch(...)`，
       * 于是 anthropic 的 429/5xx **不会被重试**、`prompt is too long` 也不会被识别成溢出
       * （第一轮审查 P0）。所以这里只算「请求是什么」，`doFetch` 与非 2xx 处置**两条协议共用**。
       */
      const 生成 = mergeGeneration(options, this.config.generation)
      let url: string
      let headers: Record<string, string>
      let body: string
      if (this.config.protocol === 'anthropic') {
        /**
         * **结构化输出在 anthropic 下不静默降级**（第一轮审查 P1）：`response_format` 是 OpenAI 兼容面的键，
         * Anthropic Messages 没有等价物。静默忽略的后果是「调用方以为要到了 JSON，其实没有」——
         * 那是**假成功**。所以这里 fail loud，并指明出口。
         */
        const 想要结构化 = resolveResponseFormat(this.config.responseFormatMode, 生成?.responseFormat)
        if (想要结构化 !== undefined) {
          throw new Error(
            `结构化输出（response_format=${想要结构化}）在 anthropic 协议下没有等价物——`
            + `要么把 DALUO_LLM_RESPONSE_FORMAT 设成 off，要么改用 openai 兼容面（DALUO_LLM_PROTOCOL=openai）`,
          )
        }
        const req = anthropicRequest({
          baseUrl: this.config.baseUrl,
          apiKey: this.config.apiKey,
          model: options.model ?? this.config.model,
          messages,
          ...(options.tools === undefined ? {} : { tools: options.tools }),
          stream: options.stream,
          ...(生成?.maxTokens === undefined ? {} : { maxTokens: 生成.maxTokens }),
          ...(生成?.temperature === undefined ? {} : { temperature: 生成.temperature }),
          ...(生成?.toolChoice === undefined ? {} : { toolChoice: 生成.toolChoice }),
          ...(this.config.contextWindowTokens === undefined ? {} : { contextWindowTokens: this.config.contextWindowTokens }),
          ...(this.config.extraHeaders === undefined ? {} : { extraHeaders: sendableExtraHeaders(this.config.extraHeaders) }),
        })
        url = req.url
        headers = req.headers
        body = JSON.stringify(req.body)
      } else {
        url = `${this.config.baseUrl.replace(/\/+$/, '')}/chat/completions`
        // 结构化输出那一档既可能来自调用级意图，也可能来自配置面 `responseFormatMode`
        // ——决策在 `resolveResponseFormat`（纯函数，判据直接喂它）。
        const 生效Format = resolveResponseFormat(this.config.responseFormatMode, 生成?.responseFormat)
        if (生效Format !== undefined && !messagesMentionJson(messages)) {
          throw new LlmResponseFormatError()
        }
        headers = {
          // 同上：自定义头在前，`Content-Type` / `Authorization` 在后（这两个不许被覆盖）
          ...sendableExtraHeaders(this.config.extraHeaders),
          'Content-Type': 'application/json',
          // 无密钥（本机回环端点）⇒ 键不出现，不发空的 `Bearer `（`V-03` AC-7）
          ...(this.config.apiKey !== '' ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
        }
        body = JSON.stringify({
          model: options.model ?? this.config.model,
          messages,
          stream: options.stream,
          ...(options.tools && options.tools.length > 0 ? { tools: [...options.tools] } : {}),
          // 生成参数（G7-03 演进节）：**只写设过的键**——`temperature: 0` 有意义，不能被真值判断吞掉。
          // 「没说要」与「要 0」在线上是两种语义（同 `parseUsage` 的「缺省项不写」纪律）。
          ...generationBodyKeys(生成),
          // 结构化输出（2026-10-22 演进节）：只在**生效档**要它时才出现这个键 ⇒ 缺省请求体逐字节不变。
          ...(生效Format !== undefined ? { response_format: { type: 生效Format } } : {}),
          // 流式 usage（G1-26 / D§2.3）：不写 `stream_options.include_usage` ⇒ 流式路径 promptTokens
          // **静默缺失** ⇒ token 账与压缩预算的实测源、`tokenEstimator` 自校准全没了（只剩估算）。
          ...(options.stream && this.config.streamIncludeUsage !== false
            ? { stream_options: { include_usage: true } }
            : {}),
        })
      }
      const response = await this.doFetch(url, { method: 'POST', headers, body, signal })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        // 可诊断上下文（`G7-34`）：把服务端的 request-id 带上（排障时是唯一能对上服务端日志的把手），
        // body 只截一段（**不整段回灌**：它可能很长，也可能带不该进日志的内容）。
        const 请求id = response.headers.get('x-request-id') ?? response.headers.get('request-id')
        throw new LlmHttpError(
          response.status,
          parseRetryAfterMs(response.headers.get('retry-after'), response.headers.get('retry-after-ms')),
          `LLM request failed: HTTP ${response.status}`
            + `${请求id !== null && 请求id !== '' ? ` (request-id: ${请求id})` : ''}`
            + ` ${text.slice(0, 200)}`,
        )
      }
      return response
    } catch (error) {
      // 超时主动 abort（timer 触发 controller）→ 转 LlmTimeoutError（不可重试）；外部 abort（options.signal）→ 传播 AbortError 让上层识别「被打断」。
      if (controller.signal.aborted && !options.signal?.aborted) {
        throw new LlmTimeoutError(`LLM request timeout after ${this.timeoutMs}ms`)
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}

// 生成参数那一族（合并 / 线上键 / 结构化输出档）在 `generation.ts`——纯函数，不碰网络。
// 这里 re-export 保持既有导入面（`@daluo/core/internal` 的 `export *` 面一个字不变）。
export {
  generationBodyKeys,
  mergeGeneration,
  messagesMentionJson,
  resolveResponseFormat,
  type LlmResponseFormatMode,
  type 可搜消息,
} from './generation.ts'


/** generation span 的收尾属性（Langfuse 映射：`gen_ai.usage.*` / `gen_ai.response.model`）。 */
function 生成属性(结果: LlmResponse, 请求模型: string): Record<string, 遥测值> {
  const attrs: Record<string, 遥测值> = {
    'gen_ai.response.model': 结果.servedModel ?? 请求模型,
  }
  if (结果.finishReason !== '') attrs['langfuse.observation.metadata.finish_reason'] = 结果.finishReason
  if (结果.usage !== undefined) {
    attrs['gen_ai.usage.input_tokens'] = 结果.usage.promptTokens
    attrs['gen_ai.usage.output_tokens'] = 结果.usage.completionTokens
    if (结果.usage.cachedTokens !== undefined) attrs['gen_ai.usage.cached_tokens'] = 结果.usage.cachedTokens
    if (结果.usage.reasoningTokens !== undefined) attrs['gen_ai.usage.reasoning_tokens'] = 结果.usage.reasoningTokens
  }
  return attrs
}


/** 请求正文（仅在显式 captureContent 时调用；Span 侧再截断 16k）。 */
function 请求正文(messages: readonly ChatMessage[]): string {
  try {
    return JSON.stringify(messages)
  } catch {
    return '[messages 无法序列化]'
  }
}

/** 回复正文：有正文给正文；只调工具时给工具调用（否则 trace 里看不到模型要求了什么）。 */
function 结果正文(结果: LlmResponse): string {
  if (结果.content.trim() !== '') return 结果.content
  if (结果.tool_calls !== undefined && 结果.tool_calls.length > 0) {
    try {
      return JSON.stringify(结果.tool_calls)
    } catch {
      return '[tool_calls 无法序列化]'
    }
  }
  return 结果.reasoning ?? ''
}
