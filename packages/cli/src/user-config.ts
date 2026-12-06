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
import {
  activeProvider,
  configFilePath,
  globalSettingsFile,
  loadSettingsSync,
  loadUserConfig,
  modelVisionOf,
  SETTING_LLM_RESPONSE_FORMAT,
  stringSetting,
  userConfigDir,
} from '@daluo/core/internal'

export interface ResolveLlmEnvInput {
  cwd: string
  processEnv: Record<string, string | undefined>
  /** 用户配置目录（缺省按 XDG 规则推）。 */
  configHome?: string
  /**
   * 按**指定提供方**解析（缺省 = 当前 active 那家）。TUI 的 `/model` 跨家切模型要用它
   * （spec/tui.md 刀53）：切过去之后连接、能力位（视觉/密度）、窗口**都得按那家重算**，
   * 只换 baseUrl 会把 A 家的视觉位带到 B 家（那是「同一件事两处规则」的老毛病）。
   */
  providerId?: string
  /** 覆盖模型名（缺省取提供方声明的那个）。同上：跨家切换时模型来自选择器而不是配置默认值。 */
  model?: string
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
  /** 视觉能力位（**兜底层**：提供方条目 > env；模型级走 MODELS 表，解析点在 LlmClient）——spec/mcp-client.md 决议节。 */
  DALUO_LLM_VISION?: string
  /** 每模型视觉能力表（`模型=1|0,…`，由 models[].vision 生成）。 */
  DALUO_LLM_VISION_MODELS?: string
  /** token 密度兜底（1 个 token 约多少字符，`spec/token-meter.md`，`P1-28`）。 */
  DALUO_LLM_CHARS_PER_TOKEN?: string
  /** 每模型密度表（`模型=值,…`，由 models[].charsPerToken 生成）。 */
  DALUO_LLM_CHARS_PER_TOKEN_MODELS?: string
  /** 生成参数（spec/llm-transport.md「请求体生成参数」演进节，`G7-03`）：只从 env/.env 取。 */
  DALUO_LLM_MAX_TOKENS?: string
  DALUO_LLM_TEMPERATURE?: string
  /** 结构化输出档（off / structured / always）：用户级设置优先，env/.env 兜底。 */
  DALUO_LLM_RESPONSE_FORMAT?: string
  /**
   * 线协议（`openai` / `anthropic`，`X-02`）。**必须在这里显式列出**——本函数自己的纪律
   * （下面那句「漏一个键 ⇒ 那个旋钮在产品入口上就是空壳」）：漏了它，只写在项目 `.env` 里的
   * 协议选择会在 TUI 切模型时被静默丢掉，切完回到 openai。
   */
  DALUO_LLM_PROTOCOL?: string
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
    /** 每模型视觉能力表（`模型=1|0,…`，由 models[].vision 生成；解析点在 LlmClient）。 */
    DALUO_LLM_VISION_MODELS?: string
    /** token 密度兜底（1 个 token 约多少字符，`spec/token-meter.md`，`P1-28`）。 */
    DALUO_LLM_CHARS_PER_TOKEN?: string
    /** 每模型密度表（`模型=值,…`，由 models[].charsPerToken 生成；解析点在 `charsPerTokenOf`）。 */
    DALUO_LLM_CHARS_PER_TOKEN_MODELS?: string
    /** 生成参数（输出侧）：只从 env/.env 取，用户配置不存它们。 */
    DALUO_LLM_MAX_TOKENS?: string
    DALUO_LLM_TEMPERATURE?: string
    /** 结构化输出档（用户级设置 > env > .env——见下面赋值处的理由）。 */
    DALUO_LLM_RESPONSE_FORMAT?: string
    /** 线协议（`openai` / `anthropic`）：只从 env/.env 取（与生成参数同层）。 */
    DALUO_LLM_PROTOCOL?: string
  } = {}
  // **唯一规则**：用户配置那一层取**当前提供方**（activeProvider 一个函数说了算）；
  // 显式点名了 `providerId` 就是那家（跨家切换的唯一入口，找不到 ⇒ 当没有，走 env/.env 兜底）
  const provider = input.providerId !== undefined
    ? (user.providers ?? []).find((p) => p.id === input.providerId)
    : activeProvider(user)
  const baseUrl = pick('DALUO_LLM_BASE_URL', provider?.baseUrl)
  const apiKey = pick('DALUO_LLM_API_KEY', provider?.apiKey)
  const model = input.model ?? pick('DALUO_LLM_MODEL', provider?.model)
  if (baseUrl) out.DALUO_LLM_BASE_URL = baseUrl
  if (apiKey) out.DALUO_LLM_API_KEY = apiKey
  if (model) out.DALUO_LLM_MODEL = model
  // 窗口是 provider 属性，**与三键同链**（process.env > 用户配置 > 项目 .env）——它属于「配置提供商」这件事
  const win = input.processEnv.DALUO_LLM_CONTEXT_WINDOW_TOKENS ?? provider?.contextWindowTokens ?? dotenv.DALUO_LLM_CONTEXT_WINDOW_TOKENS
  if (win) out.DALUO_LLM_CONTEXT_WINDOW_TOKENS = win
  // token 密度（spec/token-meter.md §Solution 3，P1-28）：与窗口**同链**（process.env > 用户配置 > 项目 .env）
  // ——「1 个 token 装多少字符」和「窗口多大」一样是**提供商/模型属性**，属于「配置提供商」这件事。
  // 模型级声明编成表（与 VISION_MODELS 同款），由 `charsPerTokenOf` 现算。
  const 密度 = input.processEnv.DALUO_LLM_CHARS_PER_TOKEN ?? provider?.charsPerToken ?? dotenv.DALUO_LLM_CHARS_PER_TOKEN
  if (密度) out.DALUO_LLM_CHARS_PER_TOKEN = 密度
  const declaredDensity = (provider?.models ?? []).filter((m) => m.charsPerToken !== undefined)
  if (declaredDensity.length > 0) out.DALUO_LLM_CHARS_PER_TOKEN_MODELS = declaredDensity.map((m) => `${m.name}=${m.charsPerToken}`).join(',')
  // 视觉能力位（spec/mcp-client.md 决议节）：这里只编**兜底**（提供方条目 > env/.env）；
  // 模型级声明编成一张表（DALUO_LLM_VISION_MODELS）交给 LlmClient **现算**——
  // 这样换模型（withModel/会话内切换）时能力位跟着换，而 env 解析点不必重跑。
  // env 仍保留为兜底：兼容既有配置（「哪个模型能看图」是模型自己的属性，面板那个勾更可信）。
  const visionFallback = provider?.vision ?? input.processEnv.DALUO_LLM_VISION ?? dotenv.DALUO_LLM_VISION
  if (visionFallback !== undefined) out.DALUO_LLM_VISION = visionFallback === true ? '1' : visionFallback === false ? '0' : visionFallback
  // 模型级的两种写法（`inputTypes` 新位 / `vision` 旧位）在这里**收成一位**（`modelVisionOf`）——
  // 面板写的是 `inputTypes`，手改过老配置的是 `vision`，两个都得进同一张表，否则面板勾完
  // 「图片」在 CLI 那条路上不生效（两处规则的老毛病）。
  const declaredVision = (provider?.models ?? [])
    .map((m) => ({ name: m.name, vision: modelVisionOf(m) }))
    .filter((m): m is { name: string; vision: boolean } => m.vision !== undefined)
  if (declaredVision.length > 0) out.DALUO_LLM_VISION_MODELS = declaredVision.map((m) => `${m.name}=${m.vision ? '1' : '0'}`).join(',')
  // 其余可选旋钮只从 env/.env 取（用户配置不存它们）
  const retries = input.processEnv.DALUO_LLM_MAX_RETRIES ?? dotenv.DALUO_LLM_MAX_RETRIES
  const fallback = input.processEnv.DALUO_LLM_FALLBACK_MODELS ?? dotenv.DALUO_LLM_FALLBACK_MODELS
  if (retries) out.DALUO_LLM_MAX_RETRIES = retries
  if (fallback) out.DALUO_LLM_FALLBACK_MODELS = fallback
  // 生成参数（spec/llm-transport.md「请求体生成参数」演进节，G7-03）：只从 env/.env 取。
  // ⚠️ 必须在这里**显式列出**——本函数是**逐键枚举**的，漏一个键 ⇒ 那个旋钮在产品入口上就是空壳
  // （下游 `loadLlmConfig(env)` 收的是本函数的返回值，不是 `process.env`）。
  // 用 `!== undefined` 而不是真值判断：`DALUO_LLM_TEMPERATURE=0` 是有意义的配置（确定性）。
  const maxTokens = input.processEnv.DALUO_LLM_MAX_TOKENS ?? dotenv.DALUO_LLM_MAX_TOKENS
  const temperature = input.processEnv.DALUO_LLM_TEMPERATURE ?? dotenv.DALUO_LLM_TEMPERATURE
  if (maxTokens !== undefined) out.DALUO_LLM_MAX_TOKENS = maxTokens
  if (temperature !== undefined) out.DALUO_LLM_TEMPERATURE = temperature
  /**
   * 结构化输出开关（`spec/llm-transport.md` 演进「response_format 开关」，2026-10-22）。
   *
   * **层级：用户级设置 > process.env > 项目 .env**——与 `compaction.*` 那几个旋钮同一口径
   * （设置 > env > 缺省）：设置文件是「持久 + 可发现 + 可审计」的那一面，env 是临时覆盖的**下位**。
   *
   * **只读用户级那份**：`llm.*` 不在 `可项目级键` 白名单里（`settings-schema.ts` 写明了理由——
   * 项目级设置是仓库带进来的内容，`git pull` 就能改你「请求长什么样」，那是必须默认拒绝的）。
   * `create: false`：读不到就当没设，绝不因为读配置而在用户家目录外造文件。
   */
  const 设置里的档 = stringSetting(
    loadSettingsSync(globalSettingsFile(configHome, { create: false })),
    SETTING_LLM_RESPONSE_FORMAT,
  )
  const responseFormat = 设置里的档 ?? input.processEnv.DALUO_LLM_RESPONSE_FORMAT ?? dotenv.DALUO_LLM_RESPONSE_FORMAT
  if (responseFormat !== undefined) out.DALUO_LLM_RESPONSE_FORMAT = responseFormat
  // 线协议：只从 env/.env 取（提供方条目里没有它——见 `ProviderEntry` 的注释）
  const 协议 = input.processEnv.DALUO_LLM_PROTOCOL ?? dotenv.DALUO_LLM_PROTOCOL
  if (协议 !== undefined) out.DALUO_LLM_PROTOCOL = 协议
  return out
}
