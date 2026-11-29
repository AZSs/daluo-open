/**
 * 用户级凭证存储（`<configHome>/config.json`）：LLM 三键 + 上下文窗口 + 已信任目录。
 *
 * **为什么在 core**（2026-09-17 从 `packages/cli/src/user-config.ts` 搬来）：网页要**设置提供方**
 * （spec/web-ui.md 决策 42），而 server 依赖不到 cli（cli → server 是单向的）。
 * 搬的只是**存储面**（路径规则 + 读 + 写 + 三键齐备判定，全是纯 fs/path）；
 * **解析面**（`resolveLlmEnv` 的优先级链）留在 cli——它要用 cli 的 `loadDotEnv`。
 * 搬完 cli 那侧改成 re-export，调用点一处不动。
 *
 * **两条纪律原样带过来**：①文件含密钥 ⇒ `mode 0600`；②读写只认已知字段
 * （所以「设置」另起一份 settings.json——混一起会被下一次保存静默抹掉）。
 */
import { 是回环地址 } from '../llm/env.ts'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { atomicWriteFile } from './storage/atomic-file.ts'

/**
 * 一个模型条目（spec/web-ui.md 决策 64，2026-09-19 用户指定参考图）。
 *
 * **为什么要有它**：提供方级的那**一个** `contextWindowTokens` 装不下「同一端点下 1M 与 128k 两个模型」——
 * 而窗口是**模型属性**（2026-09-15 用户裁定），压缩阈值该按会话当前用的那个模型算。
 * 判据：同一提供方下两个模型声明不同窗口，会话切到哪个就用哪个（`server.ts` 的 run 装配处）。
 */
export interface ProviderModelEntry {
  name: string
  /** 该模型的上下文窗口（token）。声明后**优先于提供方级那个**（会话用的模型决定压缩阈值）。 */
  contextWindowTokens?: string
  /**
   * **这个模型支不支持图像输入**（spec/mcp-client.md 决议节）。缺省 undefined = 没声明 ⇒ **不发图**（fail-closed）。
   * 为什么放模型条目：视觉是模型属性——同一条 provider 下的模型可以一个能看图、一个不能；
   * 放在提供方级会在「换模型」时把能力位也带错（codex 也是每模型一个 `InputModality::Image`）。
   */
  vision?: boolean
  /**
   * **token 密度**：1 个 token 约等于多少字符（`spec/token-meter.md` §Solution 3，`P1-28`）。
   * 缺省不声明 ⇒ 回落提供方级 / 仓库缺省 4（`context-budget.ts` 的既有近似）。
   * 为什么放模型条目：密度是**模型/词表属性**——中文密集的模型一个 token 装不下 4 个字符，
   * 声明它能让压缩阈值一上来就准（否则要等 `TokenEstimator` 的 EMA 收敛，而冷启动那几轮
   * 正是阈值最容易踩偏的时候）。
   */
  charsPerToken?: string
  /** `false` = 不进选择器（配置留着、随时开回来）。缺省视作开。 */
  enabled?: boolean
}

/**
 * 一个提供方（**多提供方**，2026-09-17 用户口径「设置面板要能设置提供商」+ 原型那张提供方列表）。
 * 每个条目自带连接信息与可选的模型/窗口——所以「换提供方」= 换 `activeProviderId`，
 * 不是每次重填一遍地址与密钥（那正是单条目形态的痛点）。
 */
export interface ProviderEntry {
  id: string
  /** 显示名（用户自定义标签；缺省用 baseUrl 的 host）。 */
  name: string
  baseUrl: string
  apiKey?: string
  /** 这个提供方的默认模型（可选）；会话内切换仍走 `POST /session-model`。 */
  model?: string
  /** 上下文窗口（token）——**提供方属性**（2026-09-15 用户裁定），随条目一起声明。
   *  **每模型窗口**（`models[].contextWindowTokens`）更具体，命中时以那条为准。 */
  contextWindowTokens?: string
  /** **视觉能力位**（提供方级兜底）：`models[].vision` 更具体，命中时以那条为准；缺省不声明 = 不发图。 */
  vision?: boolean
  /** **token 密度兜底**：`models[].charsPerToken` 更具体，命中时以那条为准；缺省 ⇒ 仓库缺省 4。 */
  charsPerToken?: string
  /** 模型清单（**顺序 = 选择器里的顺序**，用户在界面上排的）。 */
  models?: ProviderModelEntry[]
  /** `false` = 这个提供方不能被设为当前（配置留着）。缺省视作开。 */
  enabled?: boolean
}

/** 用户配置内容（凭证部分：**提供方列表 + 当前用哪个**）。 */
export interface UserConfig {
  providers?: ProviderEntry[]
  /**
   * 当前提供方。**只有一条规则**（用户口径「只准有一个规则」）：解析时取它指向的那条；
   * 没有它（或指向不存在的 id）就取列表第一条——**不做"哪个字段有值用哪个"的第二套推断**。
   */
  activeProviderId?: string
  /**
   * 已信任的目录（绝对路径）。**存用户级、绝不存项目内**——放项目里等于让陌生仓库
   * 自己签发信任状，trust 防线归零（见 trust.ts）。
   */
  trustedDirs?: string[]
}

/** 显示名缺省：地址的 host（用户没起名时至少能分辨是哪个端点）。 */
export function providerNameOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return baseUrl
  }
}

/**
 * 模型清单归一化（spec/web-ui.md 决策 64）：只留「有名字」的条目；窗口只留正整数（坏值丢掉而不是报错）；
 * 同名去重（后者覆盖前者——手改重复一行不该在选择器里出现两次）。顺序**原样保留**（那是用户排的）。
 */
/**
 * token 密度归一化（`spec/token-meter.md` §边界 6）：**字符串与数字都收**——密度是「写 `2` 还是 `"2"`」
 * 都自然的地方，静默丢掉尤其没道理（`contextWindowTokens` 只收字符串，手写数字会被丢，那是已知弱点）。
 * 坏值（非有限 / 非正 / 超上限 64）丢掉返回 undefined。上限与 env 面的 zod 区间**同值**，别让两处漂移。
 */
export function normalizeCharsPerToken(raw: unknown): string | undefined {
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined
  const s = String(raw).trim()
  if (s === '') return undefined
  const n = Number(s)
  if (!Number.isFinite(n) || n <= 0 || n > 64) return undefined
  return s
}
export function normalizeProviderModels(raw: unknown): ProviderModelEntry[] {
  if (!Array.isArray(raw)) return []
  const out: ProviderModelEntry[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const m = item as Record<string, unknown>
    const name = typeof m.name === 'string' ? m.name.trim() : ''
    if (name === '') continue
    const win = typeof m.contextWindowTokens === 'string' ? m.contextWindowTokens.trim() : String(m.contextWindowTokens ?? '').trim()
    const 合法窗口 = /^[0-9]+$/.test(win) && Number(win) > 0 ? win : ''
    const entry: ProviderModelEntry = { name }
    if (合法窗口 !== '') entry.contextWindowTokens = 合法窗口
    // 视觉位过白名单（归一化器是白名单：不显式搬一次就会**静默丢掉**——判据当场抓到过）
    if (typeof m.vision === 'boolean') entry.vision = m.vision
    // token 密度同理（同一个白名单陷阱）：坏值丢掉而不是报错
    const 密度 = normalizeCharsPerToken(m.charsPerToken)
    if (密度 !== undefined) entry.charsPerToken = 密度
    if (m.enabled === false) entry.enabled = false
    const at = out.findIndex((e) => e.name === name)
    if (at >= 0) out[at] = entry
    else out.push(entry)
  }
  return out
}

/**
 * 某个模型该用多大的窗口（spec/web-ui.md 决策 64）：**模型级 > 提供方级 > undefined**。
 *
 * undefined = 「没有声明」——由 `sessionCompactBudget` 落到缺省（128k）。
 * **为什么模型级优先**：窗口是模型属性，同一端点下 1M 与 128k 两个模型必须各按各的算
 * （替客户猜一个会在一半的组合上错，这正是 2026-09-15 那条裁定的原话）。
 * 只认**启用**的条目：关掉的模型不该还能凭它改阈值。
 */
export function windowTokensForModel(provider: ProviderEntry | undefined, model: string | undefined): string | undefined {
  if (provider === undefined) return undefined
  const name = (model ?? '').trim()
  if (name !== '') {
    const hit = (provider.models ?? []).find((m) => m.name === name && m.enabled !== false)
    if (hit?.contextWindowTokens !== undefined) return hit.contextWindowTokens
  }
  return provider.contextWindowTokens
}

/**
 * 某个模型该用多密的 token 估算（`spec/token-meter.md` §Solution 3）：**模型级 > 提供方级 > undefined**。
 *
 * undefined = 「没有声明」——由 `charsPerTokenOf`（`llm/env.ts`）落到仓库缺省 4 字符/token。
 * 查找规则与 `windowTokensForModel` **故意长得一样**（模型属性优先、只认启用的条目）：
 * 两者服务的是同一件事——客户在一个地方声明，系统在同一个地方找。
 */
export function charsPerTokenForModel(provider: ProviderEntry | undefined, model: string | undefined): string | undefined {
  if (provider === undefined) return undefined
  const name = (model ?? '').trim()
  if (name !== '') {
    const hit = (provider.models ?? []).find((m) => m.name === name && m.enabled !== false)
    if (hit?.charsPerToken !== undefined) return hit.charsPerToken
  }
  return provider.charsPerToken
}

/**
 * 这个模型声明了图片输入没有（2026-11-05 用户裁定「本模型不支持图片」的发送闸用的就是它）。
 *
 * 口径：**当前提供方下该模型的 `vision` > 当前提供方的 `vision` > false（fail-closed）**——
 * 与 CLI 生成 `DALUO_LLM_VISION_MODELS` / `DALUO_LLM_VISION` 同源（`cli/user-config.ts`），
 * 也与「换模型 = 在同一个连接上换 model」这条实际发送语义一致：连接还是当前提供方那条，
 * 能力位就该在当前提供方里找。**模型级优先**的理由和窗口一样：视觉是模型属性，同一家可以一个能看、一个不能。
 * `undefined` 只用于「用户配置里一个提供方都没有」——交给调用方退回运行连接自己的能力位。
 * 只认**启用**的条目：关掉的模型不该还能凭它影响提示。
 */
export function visionForModel(provider: ProviderEntry | undefined, model: string | undefined): boolean | undefined {
  if (provider === undefined) return undefined
  const name = (model ?? '').trim()
  if (name !== '') {
    const hit = (provider.models ?? []).find((m) => m.name === name && m.enabled !== false)
    if (hit?.vision !== undefined) return hit.vision === true
  }
  if (provider.vision !== undefined) return provider.vision === true
  return false
}

/** 当前提供方（**唯一规则**：activeProviderId 指的那条；缺省/悬空时取第一条）。 */
export function activeProvider(config: UserConfig): ProviderEntry | undefined {
  const list = config.providers ?? []
  if (list.length === 0) return undefined
  return list.find((p) => p.id === config.activeProviderId) ?? list[0]
}

/**
 * **用户级状态目录的唯一规则**（`XDG_CONFIG_HOME` 或 `~/.config` + `daluo`，对齐其它 CLI 惯例）。
 *
 * 搬进 core 的同时**收掉了第二套规则**（2026-09-17 用户口径「只准有一个规则」）：此前
 * `project-paths.ts` 的 `globalSettingsFile`/`globalWorkspaceRegistryFile` 直接写死
 * `homedir()/.config/daluo`（**忽略 XDG**），而凭证这边honors XDG ⇒ 设了 XDG 的机器上
 * 「设置」与「凭证」会落在两个目录里。现在三处（settings / workspaces / config）都走这一个函数。
 *
 * `processEnv` 是显式入参（测试要能注入）；不传时用 `process.env`——与 `homedir()` 同一性质
 * （它同样从环境推），这也正是「库不读 env」那条纪律在这里的**唯一例外**：这两个路径是
 * **daluo 自己的**用户级目录，让每个宿主各推一次恰恰会产生多套规则。
 */
export function userConfigDir(
  processEnv: Record<string, string | undefined> = process.env,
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
    if (Array.isArray(rec.providers)) {
      const list: ProviderEntry[] = []
      for (const raw of rec.providers) {
        if (typeof raw !== 'object' || raw === null) continue
        const p = raw as Record<string, unknown>
        // id + baseUrl 是硬要求（少了哪条都定位不到一个端点）；name 缺省用 host
        if (typeof p.id !== 'string' || p.id === '' || typeof p.baseUrl !== 'string' || p.baseUrl === '') continue
        const 密度 = normalizeCharsPerToken(p.charsPerToken)
        list.push({
          id: p.id,
          name: typeof p.name === 'string' && p.name.trim() !== '' ? p.name : providerNameOf(p.baseUrl),
          baseUrl: p.baseUrl,
          ...(typeof p.apiKey === 'string' && p.apiKey !== '' ? { apiKey: p.apiKey } : {}),
          ...(typeof p.model === 'string' && p.model !== '' ? { model: p.model } : {}),
          ...(typeof p.contextWindowTokens === 'string' && p.contextWindowTokens !== '' ? { contextWindowTokens: p.contextWindowTokens } : {}),
          ...(typeof p.vision === 'boolean' ? { vision: p.vision } : {}),
          ...(密度 !== undefined ? { charsPerToken: 密度 } : {}),
          // 模型清单（决策 64）：**逐条归一化**——手改坏一条不该让整份配置读不出来，
          // 缺 name 的条目丢掉（没有名字的模型列不出来也选不了），坏窗口丢掉（不是数据，是噪声）。
          ...(normalizeProviderModels(p.models).length > 0 ? { models: normalizeProviderModels(p.models) } : {}),
          ...(p.enabled === false ? { enabled: false } : {}),
        })
      }
      if (list.length > 0) out.providers = list
    }
    if (typeof rec.activeProviderId === 'string' && rec.activeProviderId !== '') out.activeProviderId = rec.activeProviderId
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
  const out: Record<string, unknown> = {}
  if (config.providers && config.providers.length > 0) out.providers = config.providers
  if (config.activeProviderId) out.activeProviderId = config.activeProviderId
  if (config.trustedDirs && config.trustedDirs.length > 0) out.trustedDirs = config.trustedDirs
  // 同目录 tmp + fsync + rename（G3-08）：崩溃不留半截 JSON；tmp 以 0600 创建，rename 后目标
  // 文件继承该权限——比“先写目标再 chmod”少一个可见宽权限窗口。
  await atomicWriteFile(file, JSON.stringify(out, null, 2) + '\n')
}

/** 三键是否齐备（**首次运行判定**与引导跳过都据此）。 */
export function hasCredentials(env: {
  DALUO_LLM_BASE_URL?: string | undefined
  DALUO_LLM_API_KEY?: string | undefined
  DALUO_LLM_MODEL?: string | undefined
}): boolean {
  // 与 `loadLlmConfig` 同口径（`V-03`）：本机回环端点可以没有 key（Ollama / 本地 vLLM）。
  const 有key = (env.DALUO_LLM_API_KEY ?? '').trim() !== ''
  return Boolean(env.DALUO_LLM_BASE_URL && env.DALUO_LLM_MODEL && (有key || 是回环地址(env.DALUO_LLM_BASE_URL)))
}
