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
    streamIncludeUsage?: boolean
    /**
     * 配置面的生成参数。**只收 `maxTokens` / `temperature`**（`Pick` 是刻意的）：
     * `toolChoice` 是**具体某次调用**的意图（如摘要那次「结构性禁工具」），不是全局口味
     * ——配置面上放它等于铺一个没人设的空壳。
     */
    generation?: Pick<LlmGenerationParams, 'maxTokens' | 'temperature'>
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
  // 只有显式关才 set 键（缺省「不 set」= 开，既有 toEqual 与 v1 三键不破）
  if (env.DALUO_LLM_STREAM_USAGE !== undefined) {
    out.streamIncludeUsage = env.DALUO_LLM_STREAM_USAGE === '1' || env.DALUO_LLM_STREAM_USAGE === 'true' || env.DALUO_LLM_STREAM_USAGE === 'on'
  }
  // 生成参数：**只把设过的键放进去**（缺省连 `generation` 都不出现 ⇒ 既有 toEqual 三键不破）
  const generation: { maxTokens?: number; temperature?: number } = {}
  if (env.DALUO_LLM_MAX_TOKENS !== undefined) generation.maxTokens = env.DALUO_LLM_MAX_TOKENS
  if (env.DALUO_LLM_TEMPERATURE !== undefined) generation.temperature = env.DALUO_LLM_TEMPERATURE
  if (Object.keys(generation).length > 0) out.generation = generation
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

export type LlmConfig = z.infer<typeof EnvSchema>

/** 解析 LLM 配置；缺失/非法 → throw（fail loud）。 */
export function loadLlmConfig(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): LlmConfig {
  return EnvSchema.parse(env)
}
