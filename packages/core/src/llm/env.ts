/**
 * LLM 环境配置解析（spec/llm-transport.md 决策 1）。
 * zod 单一来源：schema + .transform 派生 LlmConfig（snake→camel），不手工双写类型。
 * loadLlmConfig 收 env 对象入参（注入），core 不直接读 process.env——可测。
 */
import { z } from 'zod'

/** 环境变量 schema（私有）。LlmConfig 由它 transform 派生，单一来源。 */
const EnvSchema = z.object({
  DALUO_LLM_BASE_URL: z.string().url(),
  DALUO_LLM_API_KEY: z.string().min(1),
  DALUO_LLM_MODEL: z.string().min(1),
}).transform((env) => ({
  baseUrl: env.DALUO_LLM_BASE_URL,
  apiKey: env.DALUO_LLM_API_KEY,
  model: env.DALUO_LLM_MODEL,
}))

export type LlmConfig = z.infer<typeof EnvSchema>

/** 解析 LLM 配置；缺失/非法 → throw（fail loud）。 */
export function loadLlmConfig(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): LlmConfig {
  return EnvSchema.parse(env)
}
