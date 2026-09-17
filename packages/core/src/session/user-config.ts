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
