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
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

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
  /** 上下文窗口（token）——**提供方属性**（2026-09-15 用户裁定），随条目一起声明。 */
  contextWindowTokens?: string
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
        list.push({
          id: p.id,
          name: typeof p.name === 'string' && p.name.trim() !== '' ? p.name : providerNameOf(p.baseUrl),
          baseUrl: p.baseUrl,
          ...(typeof p.apiKey === 'string' && p.apiKey !== '' ? { apiKey: p.apiKey } : {}),
          ...(typeof p.model === 'string' && p.model !== '' ? { model: p.model } : {}),
          ...(typeof p.contextWindowTokens === 'string' && p.contextWindowTokens !== '' ? { contextWindowTokens: p.contextWindowTokens } : {}),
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
  mkdirSync(dirname(file), { recursive: true })
  const out: Record<string, unknown> = {}
  if (config.providers && config.providers.length > 0) out.providers = config.providers
  if (config.activeProviderId) out.activeProviderId = config.activeProviderId
  if (config.trustedDirs && config.trustedDirs.length > 0) out.trustedDirs = config.trustedDirs
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n', { mode: 0o600 }) // 含密钥 → 仅属主可读
  // `mode` 只在**创建**时生效（POSIX）：已存在的文件若权限更宽，重写不会把它收紧。
  // 判据抓到的真事：测试预置了一份 0644 的 config.json，保存后仍是 0644——「含密钥 ⇒ 0600」
  // 这条纪律在"重写"这一路上失守。所以写完显式 chmod（幂等，代价一次系统调用）。
  try {
    chmodSync(file, 0o600)
  } catch {
    /* 非属主或特殊文件系统：做不到就保持原样（不因为改权限失败而让保存整体失败） */
  }
}

/** 三键是否齐备（**首次运行判定**与引导跳过都据此）。 */
export function hasCredentials(env: {
  DALUO_LLM_BASE_URL?: string | undefined
  DALUO_LLM_API_KEY?: string | undefined
  DALUO_LLM_MODEL?: string | undefined
}): boolean {
  return Boolean(env.DALUO_LLM_BASE_URL && env.DALUO_LLM_API_KEY && env.DALUO_LLM_MODEL)
}
