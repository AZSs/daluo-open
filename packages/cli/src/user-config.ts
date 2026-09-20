/**
 * 用户级配置（spec：首次体验批次2）：LLM 凭证存 `<configHome>/config.json`，跨项目复用。
 *
 * **为什么需要**：此前只有「项目根 `.env`」一个来源——用户每换一个项目都要重新配，
 * 且必须知道要创建 `.env` 并手写三个变量名。用户级配置让「配一次，到处能用」。
 *
 * **优先级链**（对齐 sirius 的 env 自动点亮 / dsh 的 credentials 分层）：
 * ```
 * process.env  >  用户配置  >  项目 .env
 * ```
 * 环境变量最高——已用 env 配好的用户（CI、临时覆盖）不被用户配置顶掉；
 * 这也是「零配置可跑」的落点：env 里已有三键时，引导完全跳过（不打扰已配好的人）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { loadDotEnv } from './cli-shared.ts'

/** 凭证的存储面已搬到 core（server 要用：spec/web-ui.md 决策 42）——这里只 re-export，
 * 调用点（onboarding/trust/cli-shared/serve）一处不动；下面是**解析面**（优先级链），它留在 cli。 */
export {
  type UserConfig,
  type ProviderEntry,
  activeProvider,
  providerNameOf,
  userConfigDir,
  configFilePath,
  loadUserConfig,
  saveUserConfig,
  hasCredentials,
} from '@daluo/core/internal'

// 本文件的 `resolveLlmEnv` 要用它们（re-export 不把名字带进本作用域）
import { activeProvider, configFilePath, loadUserConfig, userConfigDir } from '@daluo/core/internal'

export interface ResolveLlmEnvInput {
  cwd: string
  processEnv: Record<string, string | undefined>
  /** 用户配置目录（缺省按 XDG 规则推）。 */
  configHome?: string
}

/**
 * 按优先级链解析 LLM 环境（返回可直接喂 `loadLlmConfig` 的对象）。
 * 三者都缺时返回空壳——调用方据此决定是否走首次引导。
 */
export async function resolveLlmEnv(input: ResolveLlmEnvInput): Promise<{
  DALUO_LLM_BASE_URL?: string
  DALUO_LLM_API_KEY?: string
  DALUO_LLM_MODEL?: string
  DALUO_LLM_MAX_RETRIES?: string
  DALUO_LLM_FALLBACK_MODELS?: string
  /** 模型上下文窗口（token）——**模型/提供商属性**，由客户在配置 provider 时声明（2026-09-15 用户裁定）。 */
  DALUO_LLM_CONTEXT_WINDOW_TOKENS?: string
  /** 视觉能力位（**模型条目 > 提供方条目 > env**；缺省不写键 = 不发图）——spec/mcp-client.md 决议节。 */
  DALUO_LLM_VISION?: string
}> {
  const configHome = input.configHome ?? userConfigDir(input.processEnv)
  const user = await loadUserConfig(configFilePath(configHome))
  const dotenv = loadDotEnv(join(input.cwd, '.env'))

  const pick = (key: 'DALUO_LLM_BASE_URL' | 'DALUO_LLM_API_KEY' | 'DALUO_LLM_MODEL', fromUser?: string): string | undefined =>
    input.processEnv[key] ?? fromUser ?? dotenv[key]

  const out: {
    DALUO_LLM_BASE_URL?: string
    DALUO_LLM_API_KEY?: string
    DALUO_LLM_MODEL?: string
    DALUO_LLM_MAX_RETRIES?: string
    DALUO_LLM_FALLBACK_MODELS?: string
    DALUO_LLM_CONTEXT_WINDOW_TOKENS?: string
    DALUO_LLM_VISION?: string
  } = {}
  // **唯一规则**：用户配置那一层取**当前提供方**（activeProvider 一个函数说了算）
  const provider = activeProvider(user)
  const baseUrl = pick('DALUO_LLM_BASE_URL', provider?.baseUrl)
  const apiKey = pick('DALUO_LLM_API_KEY', provider?.apiKey)
  const model = pick('DALUO_LLM_MODEL', provider?.model)
  if (baseUrl) out.DALUO_LLM_BASE_URL = baseUrl
  if (apiKey) out.DALUO_LLM_API_KEY = apiKey
  if (model) out.DALUO_LLM_MODEL = model
  // 窗口是 provider 属性，**与三键同链**（process.env > 用户配置 > 项目 .env）——它属于「配置提供商」这件事
  const win = input.processEnv.DALUO_LLM_CONTEXT_WINDOW_TOKENS ?? provider?.contextWindowTokens ?? dotenv.DALUO_LLM_CONTEXT_WINDOW_TOKENS
  if (win) out.DALUO_LLM_CONTEXT_WINDOW_TOKENS = win
  // 视觉能力位：**模型条目 > 提供方条目 > env/.env**。
  // 与上面窗口那条**故意相反**：窗口层是「process.env 最强」，视觉这里 env 退成**兜底**——
  // 因为「哪个模型能看图」是模型自己的属性，客户在面板里给模型打的那个勾比一条全局 env 更可信
  // （spec/mcp-client.md 决议节：env 保留只为兼容既有配置）。
  const activeModel = (provider?.models ?? []).find((m) => m.name === provider?.model)
  const vision = activeModel?.vision ?? provider?.vision ?? (input.processEnv.DALUO_LLM_VISION ?? dotenv.DALUO_LLM_VISION)
  if (vision !== undefined) out.DALUO_LLM_VISION = vision === true ? '1' : vision === false ? '0' : vision
  // 其余可选旋钮只从 env/.env 取（用户配置不存它们）
  const retries = input.processEnv.DALUO_LLM_MAX_RETRIES ?? dotenv.DALUO_LLM_MAX_RETRIES
  const fallback = input.processEnv.DALUO_LLM_FALLBACK_MODELS ?? dotenv.DALUO_LLM_FALLBACK_MODELS
  if (retries) out.DALUO_LLM_MAX_RETRIES = retries
  if (fallback) out.DALUO_LLM_FALLBACK_MODELS = fallback
  return out
}
