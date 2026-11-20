/**
 * 通道配置：`<userConfigDir>/popo-channel.json`——**插件自己维护自己的真相**
 * （`spec/plugin-ui.md` Out of Scope 7：宿主不替插件存值，想持久化就自己存）。
 *
 * 三条口径跟着本仓既有实现走，但**不能 import 它们**：本包是**零依赖**的插件包，运行时只允许
 * `node:` 内置模块（`scripts/check-module-hygiene.ts` 把 src 里任何跨包说明符都算幽灵依赖）。
 * 于是这里逐条照抄语义并注明出处：
 *
 * 1. **XDG 路径规则** = `packages/core/src/session/user-config.ts` 的 `userConfigDir`
 *    （`XDG_CONFIG_HOME` 非空用它，否则 `~/.config`，再加 `daluo`）。
 * 2. **原子写 + 0600** = `packages/core/src/session/storage/atomic-file.ts` 的做法
 *    （同目录 `wx` tmp → write → fsync → rename；tmp 创建即 0600，rename 后目标继承）。
 * 3. **坏文件回退而不覆盖**：加载阶段**从不写盘**；只有用户显式改一行设置时才落盘。
 *
 * 与 dsh 版的对应（`dsh-popo-channel` 0.1.20，`~/dsh-plugins`）：dsh 用 schemastery 的
 * `volatile()` 字段 + 插件配置合并；本包用「文件 + 插件 config 缺省」两段，设置行走
 * `pluginUi` 的 `text`/`secret` 行（2026-11-20 扩，见 `spec/plugin-ui.md`）。凭据不落 daluo 设置。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { writeJsonAtomically } from './json-file.ts'

/** 收消息方式（与 dsh 版同值）。 */
export const TRANSPORTS = ['long-connection', 'webhook'] as const
export type Transport = (typeof TRANSPORTS)[number]

/**
 * 通道配置（只有这些字段会被持久化；更细的长连接/回调/agent 参数留给插件 `config`，
 * 见 README「配置边界」——切片 1 不做一张什么都往里塞的全量表）。
 */
export interface PopoConfig {
  /** 总开关：关掉 = 通道不启（切片 1 只影响状态面；切片 2 起是不建连接）。 */
  enabled: boolean
  transport: Transport
  /** POPO 开发者后台 → 机器人 → 凭证。 */
  appKey: string
  appSecret: string
  /** 事件加密密钥：32 个字符（前 16 位 AES key、后 16 位 iv）；不加密可留空。 */
  aesKey: string
  /** REST 基址；私有化 / 测试环境可整体替换。 */
  apiBaseUrl: string
  /** 大罗 HTTP 服务的基址（切片 2 的桥打 `/chat` 用；与 REST 基址无关）。 */
  daluoBaseUrl: string
  /** 大罗 serve 的 Bearer token（loopback 免 token 时可留空；留空 = 不带 Authorization）。 */
  daluoToken: string
}

/** 文档化的缺省值（与 dsh 版 `Config` 的 default 一致；`enabled` 是本包新增的总开关）。 */
export const DEFAULT_CONFIG: PopoConfig = {
  enabled: true,
  transport: 'long-connection',
  appKey: '',
  appSecret: '',
  aesKey: '',
  apiBaseUrl: 'https://open.popo.example.com',
  daluoBaseUrl: 'http://127.0.0.1:3000',
  daluoToken: '',
}

/** 插件 `config:`（`daluo.plugins.ts` 条目里的 config）——宽松合并用，字段都可省。 */
export type PopoConfigPatch = Partial<PopoConfig>

/** 与 dsh 版同名（便于用户从旧配置迁移）。 */
export const CONFIG_FILE_NAME = 'popo-channel.json'

/** 会被读/写的字段（**只有这些**；手写进去的其它键一律忽略）。 */
const CONFIG_KEYS = ['enabled', 'transport', 'appKey', 'appSecret', 'aesKey', 'apiBaseUrl', 'daluoBaseUrl', 'daluoToken'] as const

/** 字段长度上限：凭据不是自由文本，无上限的输入面等于任意大的请求体（同 R4 口径）。 */
export const LIMITS = {
  appKey: 256,
  appSecret: 1024,
  aesKey: 32,
  apiBaseUrl: 500,
  daluoBaseUrl: 500,
  daluoToken: 1024,
} as const

/** 值不合法（设置行的 `set` 据此让端点评 400；插件侧不会看到非法值）。 */
export class InvalidConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidConfigError'
  }
}

/** 用户级配置目录（`XDG_CONFIG_HOME` 优先，否则 `~/.config`，再加 `daluo`；参数化便于判据注入）。 */
export function defaultConfigDir(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  const xdg = env.XDG_CONFIG_HOME
  return join(xdg !== undefined && xdg.trim() !== '' ? xdg : join(home, '.config'), 'daluo')
}

/** 配置文件绝对路径。 */
export function configFilePath(configDir: string): string {
  return join(configDir, CONFIG_FILE_NAME)
}

/** 深拷贝（调用方改不到内部状态）。 */
export function cloneConfig(config: PopoConfig): PopoConfig {
  return {
    enabled: config.enabled,
    transport: config.transport,
    appKey: config.appKey,
    appSecret: config.appSecret,
    aesKey: config.aesKey,
    apiBaseUrl: config.apiBaseUrl,
    daluoBaseUrl: config.daluoBaseUrl,
    daluoToken: config.daluoToken,
  }
}

/** `transport` 的运行时守卫（枚举只有一个来源 `TRANSPORTS`）。 */
export function isTransport(value: unknown): value is Transport {
  return typeof value === 'string' && (TRANSPORTS as readonly string[]).includes(value)
}

/** AES 密钥：空（= 不加密）或恰好 32 个字符（与 dsh 版 `isValidAesKey` 同判据）。 */
export function isValidAesKey(value: string): boolean {
  return value === '' || value.length === LIMITS.aesKey
}

/** 凭据只允许可见 ASCII（不进换行/控制字符——那是粘贴错了，不是密钥）。 */
function 检查凭据文本(字段: string, value: string, 上限: number): string {
  const trimmed = value.trim()
  if (trimmed.length > 上限) throw new InvalidConfigError(`${字段} 超过 ${上限} 字符`)
  for (const char of trimmed) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) throw new InvalidConfigError(`${字段} 含控制字符（多半是粘贴多了东西）`)
  }
  return trimmed
}

/** 地址字段（`apiBaseUrl` / `daluoBaseUrl`）：只收 http(s) 绝对地址（相对路径当配置错误）。 */
function 检查地址(字段: string, value: string, 上限: number): string {
  const trimmed = value.trim()
  if (trimmed.length > 上限) throw new InvalidConfigError(`${字段} 超过 ${上限} 字符`)
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new InvalidConfigError(`${字段} 要是绝对地址（例如 https://open.popo.example.com / http://127.0.0.1:3000）`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new InvalidConfigError(`${字段} 只支持 http/https`)
  }
  return trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed
}

/**
 * 严格合并一次 patch（设置行的 `set` 用）：**非法值抛错**——页面送错值不能被静默改成默认，
 * 那会让「我改的那一行」和「实际生效的值」分离。未知键忽略（插件 config 里还有别的字段）。
 */
export function applyConfigPatch(current: PopoConfig, patch: Record<string, unknown>): PopoConfig {
  const next = cloneConfig(current)
  for (const key of CONFIG_KEYS) {
    if (!(key in patch)) continue
    const raw = patch[key]
    switch (key) {
      case 'enabled':
        if (typeof raw !== 'boolean') throw new InvalidConfigError('enabled 只收布尔值')
        next.enabled = raw
        break
      case 'transport':
        if (!isTransport(raw)) throw new InvalidConfigError(`transport 只能取 ${TRANSPORTS.join(' / ')}`)
        next.transport = raw
        break
      case 'appKey':
        if (typeof raw !== 'string') throw new InvalidConfigError('appKey 只收字符串')
        next.appKey = 检查凭据文本('appKey', raw, LIMITS.appKey)
        break
      case 'appSecret':
        if (typeof raw !== 'string') throw new InvalidConfigError('appSecret 只收字符串')
        next.appSecret = 检查凭据文本('appSecret', raw, LIMITS.appSecret)
        break
      case 'aesKey':
        if (typeof raw !== 'string') throw new InvalidConfigError('aesKey 只收字符串')
        next.aesKey = 检查凭据文本('aesKey', raw, LIMITS.aesKey)
        if (!isValidAesKey(next.aesKey)) throw new InvalidConfigError(`aesKey 要么留空（不加密），要么恰好 ${LIMITS.aesKey} 个字符`)
        break
      case 'apiBaseUrl':
        if (typeof raw !== 'string') throw new InvalidConfigError('apiBaseUrl 只收字符串')
        next.apiBaseUrl = 检查地址('apiBaseUrl', raw, LIMITS.apiBaseUrl)
        break
      case 'daluoBaseUrl':
        if (typeof raw !== 'string') throw new InvalidConfigError('daluoBaseUrl 只收字符串')
        next.daluoBaseUrl = 检查地址('daluoBaseUrl', raw, LIMITS.daluoBaseUrl)
        break
      case 'daluoToken':
        if (typeof raw !== 'string') throw new InvalidConfigError('daluoToken 只收字符串')
        next.daluoToken = 检查凭据文本('daluoToken', raw, LIMITS.daluoToken)
        break
    }
  }
  return next
}

/**
 * 宽松合并（给**插件 config** 用）：非法字段告警并保留当前值，其余照常合并。
 *
 * 为什么 config 宽松而设置行严格：config 是用户手写在 `plugins.ts` 里的，写错一个字段不该让
 * 插件装不上；设置行送来的值则应当严格校验（`spec/plugin-ui.md` 决策 3）。
 */
export function sanitizeConfigPatch(
  current: PopoConfig,
  patch: object,
  warn: (message: string) => void,
): PopoConfig {
  const record = patch as Record<string, unknown>
  let next = cloneConfig(current)
  for (const key of CONFIG_KEYS) {
    if (!(key in record)) continue
    try {
      next = applyConfigPatch(next, { [key]: record[key] })
    } catch (error) {
      warn(`${key} 非法（${(error as Error).message}），保留当前值 ${JSON.stringify(current[key])}`)
    }
  }
  return next
}

/** 一次加载的结果（`corrupt` = 文件存在但读不懂；`found` = 文件是否存在）。 */
export interface LoadedConfig {
  config: PopoConfig
  warnings: string[]
  corrupt: boolean
  found: boolean
}

/** 逐字段赋值（按 key switch：`PopoConfig` 的字段类型不同，索引写入会触发联合属性的 never 限制）。 */
function 抄字段(目标: PopoConfig, 源: PopoConfig, key: (typeof CONFIG_KEYS)[number]): void {
  switch (key) {
    case 'enabled':
      目标.enabled = 源.enabled
      break
    case 'transport':
      目标.transport = 源.transport
      break
    case 'appKey':
      目标.appKey = 源.appKey
      break
    case 'appSecret':
      目标.appSecret = 源.appSecret
      break
    case 'aesKey':
      目标.aesKey = 源.aesKey
      break
    case 'apiBaseUrl':
      目标.apiBaseUrl = 源.apiBaseUrl
      break
    case 'daluoBaseUrl':
      目标.daluoBaseUrl = 源.daluoBaseUrl
      break
    case 'daluoToken':
      目标.daluoToken = 源.daluoToken
      break
  }
}

/** 从 JSON 记录里逐字段宽松读（坏字段回退 fallback 并告警；其余字段照常）。 */
function 读字段(record: Record<string, unknown>, config: PopoConfig, warnings: string[], file: string): void {
  for (const key of CONFIG_KEYS) {
    if (!(key in record)) continue
    try {
      const 试 = applyConfigPatch(config, { [key]: record[key] })
      抄字段(config, 试, key)
    } catch (error) {
      warnings.push(`配置文件 ${file} 的 ${key} 非法（${(error as Error).message}），回退默认值`)
    }
  }
}

/**
 * 读配置。**从不写盘**——文件不存在 ⇒ `found:false` + fallback；读不懂 ⇒ `corrupt:true` + warning + fallback；
 * 单个字段非法 ⇒ 该字段回退 + warning（其余字段照常保留）。
 */
export function loadConfig(file: string, fallback: PopoConfig = DEFAULT_CONFIG): LoadedConfig {
  const base = cloneConfig(fallback)
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { config: base, warnings: [], corrupt: false, found: false }
    return {
      config: base,
      warnings: [`配置文件不可读：${file}（${(error as NodeJS.ErrnoException).code ?? String(error)}），回退默认值`],
      corrupt: true,
      found: true,
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { config: base, warnings: [`配置文件不是合法 JSON：${file}，回退默认值（不覆盖它）`], corrupt: true, found: true }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { config: base, warnings: [`配置文件不是 JSON 对象：${file}，回退默认值（不覆盖它）`], corrupt: true, found: true }
  }
  const config = cloneConfig(base)
  const warnings: string[] = []
  读字段(raw as Record<string, unknown>, config, warnings, file)
  return { config, warnings, corrupt: false, found: true }
}

/**
 * 整文件原子写（同目录 `wx` tmp → write → fsync → rename，tmp 创建即 0600）。
 * 崩溃语义：rename 前崩 ⇒ 目标还是旧内容；rename 后崩 ⇒ 新内容已完整落盘。
 */
export async function writeConfig(file: string, config: PopoConfig): Promise<void> {
  await writeJsonAtomically(file, cloneConfig(config))
}

/**
 * 配置的内存真相 + 串行落盘：两次快速点保存若并发写，后 rename 的会覆盖前一份快照
 * （看起来像「有一次点击没生效」）。`current` 只在**落盘成功之后**更新。
 */
export class ConfigStore {
  readonly file: string
  private current: PopoConfig
  private queue: Promise<void> = Promise.resolve()

  constructor(file: string, config: PopoConfig) {
    this.file = file
    this.current = cloneConfig(config)
  }

  /** 当前值（深拷贝）。 */
  get(): PopoConfig {
    return cloneConfig(this.current)
  }

  /** 改一组字段并落盘；非法值抛 `InvalidConfigError`（不落盘）。 */
  patch(patch: Record<string, unknown>): Promise<PopoConfig> {
    const run = async (): Promise<PopoConfig> => {
      const next = applyConfigPatch(this.current, patch)
      await writeConfig(this.file, next)
      this.current = next
      return cloneConfig(this.current)
    }
    const result = this.queue.then(run)
    this.queue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
}

/** 打开配置存储：加载（含坏文件/非法值告警）+ 得到可写 store。 */
export function openConfigStore(
  file: string,
  fallback: PopoConfig = DEFAULT_CONFIG,
): LoadedConfig & { store: ConfigStore } {
  const loaded = loadConfig(file, fallback)
  return { ...loaded, store: new ConfigStore(file, loaded.config) }
}
