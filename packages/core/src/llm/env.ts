/**
 * LLM 环境配置解析（spec/llm-transport.md 决策 1 + 演进）。
 * zod 单一来源：schema + .transform 派生 LlmConfig（snake→camel），不手工双写类型。
 * 演进：可选旋钮 DALUO_LLM_MAX_RETRIES / DALUO_LLM_FALLBACK_MODELS / **DALUO_LLM_TIMEOUT_MS**——env 可配不强制；
 * 缺省不 set 键 → LlmConfig 保持 v1 三键（既有 toEqual 不破）。loadLlmConfig 收 env 对象入参（注入）。
 */
import { z } from 'zod'

/**
 * 生成参数（spec/llm-transport.md「请求体生成参数」演进节，`G7-03`）。
 *
 * **只把设过的键写上线**：`temperature: 0` 是**有意义的值**（确定性），必须能与「没设」区分开
 * （同 `parseUsage` 的「缺省项不写」纪律）。`maxTokens` ≥ 1，`temperature` ∈ [0, 2]（协议区间）。
 */
export interface LlmGenerationParams {
  maxTokens?: number
  temperature?: number
  toolChoice?: 'none' | 'auto' | 'required'
  /**
   * **调用级**的结构化输出要求（`spec/llm-transport.md` 演进「`response_format` 开关」）。
   *
   * 语义只有半个：这里说「这次调用想要 JSON」，**发不发**由配置面的 `responseFormatMode` 定
   * （`off` 一律不发、`structured` 只发调用级要求的、`always` 全发）。两处分开是刻意的——
   * 调用方知道「我要结构化」，「用户愿不愿意为整个 run 承担 content 变 JSON」只有配置知道。
   */
  responseFormat?: 'json_object'
}

/** 环境变量 schema（私有）。LlmConfig 由它 transform 派生，单一来源。 */
const EnvSchema = z.object({
  DALUO_LLM_BASE_URL: z.string().url(),
  DALUO_LLM_API_KEY: z.string().min(1),
  DALUO_LLM_MODEL: z.string().min(1),
  // 可选旋钮：单请求最大重试次数（0=只试 1 次）；模型 fallback 链（逗号分隔）
  DALUO_LLM_MAX_RETRIES: z.coerce.number().int().min(0).max(20).optional(),
  DALUO_LLM_FALLBACK_MODELS: z.string().optional(),
  // 可选旋钮：单请求**首字节**超时 ms（spec/llm-transport.md 明写「默认如 120s，可配」——
  // 此前只有构造函数入参，产品入口从不传，于是 env 根本配不了）。慢端点 / 超大上下文下
  // 120s 首字节不够：实测 20 万 token 级上下文写产物的那次请求被 120s 掐死（前面读了 16 分钟全白烧）。
  DALUO_LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).optional(),
  // **模型的上下文窗口**（token）——**由客户在配置 provider 时声明**（2026-09-15 用户裁定）。
  // 为什么不下一个产品默认值：窗口是「模型/提供商」的属性，随 provider 而变；替客户猜（无论猜 64k 还是 1M）
  // 都会在某个组合上错——猜小则每轮压缩（实测活锁：阈值仅 31k → 200 轮零产出），猜大则撞窗口 400。
  // 未声明时按仓库既有保守默认（`DEFAULT_CONTEXT_WINDOW_TOKENS = 128k`）压缩，见 session/context-budget.ts。
  DALUO_LLM_CONTEXT_WINDOW_TOKENS: z.coerce.number().int().min(1000).optional(),
  /**
   * **模型支持图像输入吗（兜底层）**——同 `DALUO_LLM_CONTEXT_WINDOW_TOKENS`：由客户在配置 provider 时声明。
   * 为什么不下一个「大概支持」的默认值：视觉是模型/提供商的属性，替客户猜会在某个组合上错
   * （错的那一半是把图发给不会读图的模型：白烧 token，甚至 400）。**缺省不声明 = 不发图（fail-closed）**，
   * 并在请求里留一行说明（spec/mcp-client.md 决议节）。
   * 语义（2026-09-20 演进）：这是**兜底**；**模型级声明走 `DALUO_LLM_VISION_MODELS`**（解析点在
   * `LlmClient.supportsVision`：模型条目 ?? 这里兜底——换模型即换能力位，不用重解析 env）。
   */
  DALUO_LLM_VISION: z.enum(['1', '0', 'true', 'false', 'on', 'off']).optional(),
  /**
   * **每模型视觉能力表**：`模型=1|0` 逗号分隔（cli 由提供方条目的 `models[].vision` 生成）。
   * 坏格式 fail loud（loadLlmConfig 抛）——能力位是权限级声明，宽容解析会把「写错了」悄悄变成「没声明」。
   */
  DALUO_LLM_VISION_MODELS: z.string().optional(),
  /**
   * **每模型 token 密度表**：`模型=值` 逗号分隔（cli 由提供方条目的 `models[].charsPerToken` 生成）。
   * 坏格式 fail loud（`loadLlmConfig` 抛）——密度影响压缩阈值，宽容解析会把「写错了」悄悄变成「没声明」。
   */
  DALUO_LLM_CHARS_PER_TOKEN_MODELS: z.string().optional(),
  /**
   * **token 密度兜底**：1 个 token 约等于多少字符（`spec/token-meter.md`，`P1-28`）。
   * 为什么要有它：仓库缺省是 4 字符/token，对中文**低估** ⇒ 中文长会话压缩触发偏晚。
   * 中文密集的模型可以在这里（或提供方/模型条目里）声明真实密度。
   * 区间 (0, 64]：0 / 负 / 荒谬大值 fail loud，不给「悄悄夹到合法区间」的魔法。
   */
  DALUO_LLM_CHARS_PER_TOKEN: z.coerce.number().gt(0).max(64).optional(),
  /**
   * **流式请求要不要 `stream_options.include_usage`**（缺省要）——`DALUO_LLM_STREAM_USAGE=0` 关。
   *
   * 为什么缺省开：OpenAI 系只在要了它时才在流末块回 usage；不写 ⇒ 流式路径上 promptTokens **静默缺失**
   * ⇒ token 账、压缩预算的实测锚点、`tokenEstimator` 自校准全都没了（而流式是产品主路径）。
   * 为什么留这个关：有的自建网关对未知字段直接 400——**端点脾气不该由代码猜**（不做「400 就自动不写」
   * 那种魔法：它会让「字段被拒」与「端点坏了」表现为同一种故障），给一个显式开关。
   */
  DALUO_LLM_STREAM_USAGE: z.enum(['0', '1', 'false', 'true', 'off', 'on']).optional(),
  /**
   * **生成参数**（spec/llm-transport.md「请求体生成参数」演进节，`G7-03`）：输出长度上限与温度。
   *
   * 为什么现在才有：此前全仓**没有** `max_tokens`/`temperature` 的落点 ⇒ 用户与上层都**无法**控制
   * 输出长度与温度。这两个旋钮就是 `maxTokens` / `temperature` 在**配置面**上的消费方。
   * 非法值 fail loud（zod 直接拒）——不给「悄悄夹到合法区间」的魔法：那会把「配置写错了」
   * 变成「行为莫名其妙」。
   */
  DALUO_LLM_MAX_TOKENS: z.coerce.number().int().min(1).optional(),
  DALUO_LLM_TEMPERATURE: z.coerce.number().min(0).max(2).optional(),
  /**
   * **结构化输出开关**（`response_format`，`spec/llm-transport.md` 演进「`response_format` 开关」，2026-10-22）。
   *
   * 三档，缺省 `off`（一个字节都不发——与改动前逐字等价）：
   * - `off`：不发。**总开关**：即使调用级显式要求也不发（用户说关就关）。
   * - `structured`：只给**显式要求结构化**的调用发（`completeStructured`：guardian / auto-memory /
   *   council 席位）。主循环不受影响 ⇒ 助手正文仍是人话。
   * - `always`：所有请求都发。**代价如实记**：`content` 会被上游强制成 JSON，于是纯文本轮的回答
   *   在会话里就是一段 JSON 串（工具轮不受影响：照常返回 `tool_calls`）。
   *
   * **为什么做成开关而不是默认开**：①上游（DeepSeek 系）要求 prompt 里必须出现 `json` 字样，
   * 否则直接 400——这是**调用方的 prompt 责任**，不能由我们在 system 里硬塞一句（那是污染缓存前缀）；
   * ②实测（2026-10-22，同一网关 24 次带 tools 的请求）不带这个参数时工具参数**零破坏**，
   * 没有基线失败可修 ⇒ 默认开等于为一个测不出收益的东西改所有会话的请求体；
   * ③它有已知副作用（空 `content` 概率、正文变 JSON），必须由知道代价的人开。
   */
  DALUO_LLM_RESPONSE_FORMAT: z.enum(['off', 'structured', 'always']).optional(),
}).transform((env) => {
  const out: {
    baseUrl: string
    apiKey: string
    model: string
    maxRetries?: number
    fallbackModels?: string[]
    timeoutMs?: number
    contextWindowTokens?: number
    vision?: boolean
    visionByModel?: Record<string, boolean>
    /** token 密度（模型级表 > provider 值 > 缺省 4，见 `charsPerTokenOf`）。 */
    charsPerToken?: number
    charsPerTokenByModel?: Record<string, number>
    streamIncludeUsage?: boolean
    /**
     * 配置面的生成参数。**只收 `maxTokens` / `temperature`**（`Pick` 是刻意的）：
     * `toolChoice` 是**具体某次调用**的意图（如摘要那次「结构性禁工具」），不是全局口味
     * ——配置面上放它等于铺一个没人设的空壳。
     */
    generation?: Pick<LlmGenerationParams, 'maxTokens' | 'temperature'>
    /**
     * 结构化输出档（`DALUO_LLM_RESPONSE_FORMAT`）。**缺省不出现这个键** ⇒ 与改动前逐字等价，
     * 既有 `toEqual` 三键判据不破。`off` 与「不设」在行为上等价，但**设了 `off` 会写进来**——
     * 「用户显式关掉」与「从没设过」是两件事，读侧（诊断/设置面板）要分得开。
     */
    responseFormatMode?: 'off' | 'structured' | 'always'
  } = {
    baseUrl: env.DALUO_LLM_BASE_URL,
    apiKey: env.DALUO_LLM_API_KEY,
    model: env.DALUO_LLM_MODEL,
  }
  if (env.DALUO_LLM_MAX_RETRIES !== undefined) out.maxRetries = env.DALUO_LLM_MAX_RETRIES
  if (env.DALUO_LLM_TIMEOUT_MS !== undefined) out.timeoutMs = env.DALUO_LLM_TIMEOUT_MS
  if (env.DALUO_LLM_CONTEXT_WINDOW_TOKENS !== undefined) out.contextWindowTokens = env.DALUO_LLM_CONTEXT_WINDOW_TOKENS
  if (env.DALUO_LLM_VISION !== undefined) out.vision = env.DALUO_LLM_VISION === '1' || env.DALUO_LLM_VISION === 'true' || env.DALUO_LLM_VISION === 'on'
  if (env.DALUO_LLM_VISION_MODELS !== undefined) out.visionByModel = parseVisionModels(env.DALUO_LLM_VISION_MODELS)
  if (env.DALUO_LLM_CHARS_PER_TOKEN !== undefined) out.charsPerToken = env.DALUO_LLM_CHARS_PER_TOKEN
  if (env.DALUO_LLM_CHARS_PER_TOKEN_MODELS !== undefined) out.charsPerTokenByModel = parseCharsPerTokenModels(env.DALUO_LLM_CHARS_PER_TOKEN_MODELS)
  // 只有显式关才 set 键（缺省「不 set」= 开，既有 toEqual 与 v1 三键不破）
  if (env.DALUO_LLM_STREAM_USAGE !== undefined) {
    out.streamIncludeUsage = env.DALUO_LLM_STREAM_USAGE === '1' || env.DALUO_LLM_STREAM_USAGE === 'true' || env.DALUO_LLM_STREAM_USAGE === 'on'
  }
  // 生成参数：**只把设过的键放进去**（缺省连 `generation` 都不出现 ⇒ 既有 toEqual 三键不破）
  const generation: { maxTokens?: number; temperature?: number } = {}
  if (env.DALUO_LLM_MAX_TOKENS !== undefined) generation.maxTokens = env.DALUO_LLM_MAX_TOKENS
  if (env.DALUO_LLM_TEMPERATURE !== undefined) generation.temperature = env.DALUO_LLM_TEMPERATURE
  if (Object.keys(generation).length > 0) out.generation = generation
  // 结构化输出档：设过就写（含显式 `off`——「显式关」与「没设过」要分得开，见类型注释）
  if (env.DALUO_LLM_RESPONSE_FORMAT !== undefined) out.responseFormatMode = env.DALUO_LLM_RESPONSE_FORMAT
  const fallback = (env.DALUO_LLM_FALLBACK_MODELS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (fallback.length > 0) out.fallbackModels = fallback
  return out
})

/** 解析 `模型=1|0,模型=0,…`；整串空白 = 未设置（空表）；坏条目 throw（fail loud——见 env 键注释）。 */
function parseVisionModels(raw: string): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  if (raw.trim() === '') return out
  for (const item of raw.split(',')) {
    const m = /^([^=,\s]+)=(1|0)$/.exec(item.trim())
    if (m === null) throw new Error(`DALUO_LLM_VISION_MODELS 格式：模型=1|0 逗号分隔（坏条目：${JSON.stringify(item)}）`)
    out[m[1]!] = m[2] === '1'
  }
  return out
}

/** 密度上限（与配置面 `normalizeCharsPerToken` **同值**，别让两处漂移）。 */
const MAX_CHARS_PER_TOKEN = 64

/**
 * 解析 `模型=值,…`（值 = 正有限数、≤ 上限）；整串空白 = 未设置（空表）；坏条目 throw。
 * 正则刻意只收裸十进制：`1e3` / `+2` / `2.` 这类写法一律当坏条目（说清楚比猜好）。
 */
function parseCharsPerTokenModels(raw: string): Record<string, number> {
  const out: Record<string, number> = {}
  if (raw.trim() === '') return out
  for (const item of raw.split(',')) {
    const m = /^([^=,\s]+)=([0-9]*\.?[0-9]+)$/.exec(item.trim())
    if (m === null) throw new Error(`DALUO_LLM_CHARS_PER_TOKEN_MODELS 格式：模型=值 逗号分隔（坏条目：${JSON.stringify(item)}）`)
    const n = Number(m[2])
    if (!Number.isFinite(n) || n <= 0 || n > MAX_CHARS_PER_TOKEN) {
      throw new Error(`DALUO_LLM_CHARS_PER_TOKEN_MODELS 值非法：${JSON.stringify(item)}——须为 (0, ${MAX_CHARS_PER_TOKEN}] 的正数`)
    }
    out[m[1]!] = n
  }
  return out
}

export type LlmConfig = z.infer<typeof EnvSchema>

/** 解析 LLM 配置；缺失/非法 → throw（fail loud）。 */
export function loadLlmConfig(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): LlmConfig {
  return EnvSchema.parse(env)
}

/** 仓库缺省 token 密度（4 字符/token）——与 `session/context-budget.ts` 的 `estimateTokens` 同源。 */
export const DEFAULT_CHARS_PER_TOKEN = 4

/**
 * 某份配置该用多密的 token 估算（`spec/token-meter.md` §Solution 3）：**模型级 > provider 级 > 缺省 4**。
 *
 * 为什么是**纯函数**而不是 `LlmClient` 的 getter（`supportsVision` 那种）：`supportsVision` 是**行为开关**
 * （决定请求发不发图），属网络层；密度是**估算参数**（喂 `TokenEstimator`），属配置解析面。
 * 放这里还有个直接好处：`client.ts` 满篇 `file:line` 引用，加一个 getter 会把它们全部位移。
 */
export function charsPerTokenOf(config: LlmConfig): number {
  const perModel = config.charsPerTokenByModel?.[config.model]
  return perModel ?? config.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN
}
