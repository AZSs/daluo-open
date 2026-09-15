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

/** 用户配置内容。 */
export interface UserConfig {
  baseUrl?: string
  apiKey?: string
  model?: string
  /** 模型上下文窗口（token）——**模型/提供商属性**，随三键一起在「配置提供商」时声明（2026-09-15 用户裁定）。 */
  contextWindowTokens?: string
  /**
   * 已信任的目录（绝对路径）。**存用户级、绝不存项目内**——放项目里等于让陌生仓库
   * 自己签发信任状，trust 防线归零（见 trust.ts）。
   */
  trustedDirs?: string[]
}

/** 用户配置目录（`XDG_CONFIG_HOME` 或 `~/.config` + `daluo`，对齐其它 CLI 惯例）。 */
export function userConfigDir(
  processEnv: Record<string, string | undefined>,
  home = homedir(),
): string {
  const xdg = processEnv.XDG_CONFIG_HOME
  return join(xdg && xdg.trim() !== '' ? xdg : join(home, '.config'), 'daluo')
}

/** 用户配置文件绝对路径。 */
export function configFilePath(configHome: string): string {
  return join(configHome, 'config.json')
}

/** 读用户配置。不存在/损坏 → 空对象（**不抛**——手改坏一份配置不该让 CLI 完全不可用）。 */
export async function loadUserConfig(file: string): Promise<UserConfig> {
  if (!existsSync(file)) return {}
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (typeof raw !== 'object' || raw === null) return {}
    const rec = raw as Record<string, unknown>
    const out: UserConfig = {}
    if (typeof rec.baseUrl === 'string' && rec.baseUrl) out.baseUrl = rec.baseUrl
    if (typeof rec.apiKey === 'string' && rec.apiKey) out.apiKey = rec.apiKey
    if (typeof rec.model === 'string' && rec.model) out.model = rec.model
    if (typeof rec.contextWindowTokens === 'string' && rec.contextWindowTokens) out.contextWindowTokens = rec.contextWindowTokens
    if (Array.isArray(rec.trustedDirs)) {
      const dirs = rec.trustedDirs.filter((d): d is string => typeof d === 'string' && d.length > 0)
      if (dirs.length > 0) out.trustedDirs = dirs
    }
    return out
  } catch {
    return {}
  }
}

/** 写用户配置（覆盖）。空字段不落盘（保持文件干净、便于人工查看）。自动建父目录。 */
export async function saveUserConfig(file: string, config: UserConfig): Promise<void> {
  mkdirSync(dirname(file), { recursive: true })
  const out: Record<string, string | string[]> = {}
  if (config.baseUrl) out.baseUrl = config.baseUrl
  if (config.apiKey) out.apiKey = config.apiKey
  if (config.model) out.model = config.model
  if (config.contextWindowTokens) out.contextWindowTokens = config.contextWindowTokens
  if (config.trustedDirs && config.trustedDirs.length > 0) out.trustedDirs = config.trustedDirs
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n', { mode: 0o600 }) // 含密钥 → 仅属主可读
}

/** 三键是否齐备（**首次运行判定**与引导跳过都据此）。 */
export function hasCredentials(env: {
  DALUO_LLM_BASE_URL?: string | undefined
  DALUO_LLM_API_KEY?: string | undefined
  DALUO_LLM_MODEL?: string | undefined
}): boolean {
  return Boolean(env.DALUO_LLM_BASE_URL && env.DALUO_LLM_API_KEY && env.DALUO_LLM_MODEL)
}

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
  } = {}
  const baseUrl = pick('DALUO_LLM_BASE_URL', user.baseUrl)
  const apiKey = pick('DALUO_LLM_API_KEY', user.apiKey)
  const model = pick('DALUO_LLM_MODEL', user.model)
  if (baseUrl) out.DALUO_LLM_BASE_URL = baseUrl
  if (apiKey) out.DALUO_LLM_API_KEY = apiKey
  if (model) out.DALUO_LLM_MODEL = model
  // 窗口是 provider 属性，**与三键同链**（process.env > 用户配置 > 项目 .env）——它属于「配置提供商」这件事
  const win = input.processEnv.DALUO_LLM_CONTEXT_WINDOW_TOKENS ?? user.contextWindowTokens ?? dotenv.DALUO_LLM_CONTEXT_WINDOW_TOKENS
  if (win) out.DALUO_LLM_CONTEXT_WINDOW_TOKENS = win
  // 其余可选旋钮只从 env/.env 取（用户配置不存它们）
  const retries = input.processEnv.DALUO_LLM_MAX_RETRIES ?? dotenv.DALUO_LLM_MAX_RETRIES
  const fallback = input.processEnv.DALUO_LLM_FALLBACK_MODELS ?? dotenv.DALUO_LLM_FALLBACK_MODELS
  if (retries) out.DALUO_LLM_MAX_RETRIES = retries
  if (fallback) out.DALUO_LLM_FALLBACK_MODELS = fallback
  return out
}
