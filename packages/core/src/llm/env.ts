/**
 * LLM 环境配置解析（spec/llm-transport.md 决策 1 + 回炉1 演进）。
 * zod 单一来源：schema + .transform 派生 LlmConfig（snake→camel），不手工双写类型。
 * 回炉1：可选 retry 旋钮（DALUO_LLM_MAX_RETRIES / DALUO_LLM_FALLBACK_MODELS）——env 可配不强制；
 * 缺省不 set 键 → LlmConfig 保持 v1 三键（既有 toEqual 不破）。loadLlmConfig 收 env 对象入参（注入）。
 */
import { z } from 'zod'

/** 环境变量 schema（私有）。LlmConfig 由它 transform 派生，单一来源。 */
const EnvSchema = z.object({
  DALUO_LLM_BASE_URL: z.string().url(),
  DALUO_LLM_API_KEY: z.string().min(1),
  DALUO_LLM_MODEL: z.string().min(1),
  // 回炉1 可选旋钮：单请求最大重试次数（0=只试 1 次）；模型 fallback 链（逗号分隔）
  DALUO_LLM_MAX_RETRIES: z.coerce.number().int().min(0).max(20).optional(),
  DALUO_LLM_FALLBACK_MODELS: z.string().optional(),
}).transform((env) => {
  const out: {
    baseUrl: string
    apiKey: string
    model: string
    maxRetries?: number
    fallbackModels?: string[]
  } = {
    baseUrl: env.DALUO_LLM_BASE_URL,
    apiKey: env.DALUO_LLM_API_KEY,
    model: env.DALUO_LLM_MODEL,
  }
  if (env.DALUO_LLM_MAX_RETRIES !== undefined) out.maxRetries = env.DALUO_LLM_MAX_RETRIES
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
