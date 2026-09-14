/**
 * LLM 环境配置解析（spec/llm-transport.md 决策 1 + 演进）。
 * zod 单一来源：schema + .transform 派生 LlmConfig（snake→camel），不手工双写类型。
 * 演进：可选旋钮 DALUO_LLM_MAX_RETRIES / DALUO_LLM_FALLBACK_MODELS / **DALUO_LLM_TIMEOUT_MS**——env 可配不强制；
 * 缺省不 set 键 → LlmConfig 保持 v1 三键（既有 toEqual 不破）。loadLlmConfig 收 env 对象入参（注入）。
 */
import { z } from 'zod'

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
}).transform((env) => {
  const out: {
    baseUrl: string
    apiKey: string
    model: string
    maxRetries?: number
    fallbackModels?: string[]
    timeoutMs?: number
  } = {
    baseUrl: env.DALUO_LLM_BASE_URL,
    apiKey: env.DALUO_LLM_API_KEY,
    model: env.DALUO_LLM_MODEL,
  }
  if (env.DALUO_LLM_MAX_RETRIES !== undefined) out.maxRetries = env.DALUO_LLM_MAX_RETRIES
  if (env.DALUO_LLM_TIMEOUT_MS !== undefined) out.timeoutMs = env.DALUO_LLM_TIMEOUT_MS
  const fallback = (env.DALUO_LLM_FALLBACK_MODELS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (fallback.length > 0) out.fallbackModels = fallback
  return out
})

export type LlmConfig = z.infer<typeof EnvSchema>

/** 解析 LLM 配置；缺失/非法 → throw（fail loud）。 */
export function loadLlmConfig(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): LlmConfig {
  return EnvSchema.parse(env)
}
