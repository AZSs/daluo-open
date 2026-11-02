/**
 * provider 引导：把 codewave 端点**幂等**写进 daluo 的用户配置（`<configHome>/config.json`）。
 *
 * dsh 版用 `cordis.patch.yml` 给 `llm-pi-ai` 加 provider；大罗没有那层 patch，等价物是
 * 用户配置里的 `providers` 列表（`packages/core/src/session/user-config.ts` 的 `ProviderEntry`）。
 * 本模块只做**一件事**：没有同 id 的 provider 就追加一条；已有就**一个字段都不动**。
 *
 * 四条纪律（都由判据钉住）：
 * 1. **保留未知字段**：配置文件可能有本版本不认识的键（其它工具/未来版本写的），不能洗掉；
 * 2. **幂等**：已有同 id provider ⇒ 原样返回、不写盘——用户改过的 name/baseUrl/models 不能被
 *    每次启动覆盖；
 * 3. **坏 JSON 不覆盖**：读不出来就抛可行动错误，绝不「先清空再重写」（那会丢用户全部 provider）；
 * 4. **原子写**：同目录 tmp + fsync + rename（0600）——写到一半崩溃不会留下半截 JSON。
 *
 * 零运行时依赖：只 import `node:` 内置模块。真令牌不在本模块出现（provider 的 `apiKey` 是占位值，
 * 真令牌只在代理进程内存里）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { DEFAULT_MODELS } from './proxy.ts'

/** 本地代理的占位 key：大罗侧永远拿不到真令牌（真令牌只在代理进程内存里）。 */
export const PLACEHOLDER_API_KEY = 'codewave-local'

/** daluo 用户配置里一条 provider 的最小形状（与 core 的 `ProviderEntry` 同形；这里只写需要的字段）。 */
export interface CodewaveProviderSpec {
  id: string
  name: string
  /** 指向本地代理的 OpenAI 兼容地址（`http://127.0.0.1:<port>/v1`）。 */
  baseUrl: string
  /** 占位 key（大罗发给代理，代理换成真令牌）。 */
  apiKey: string
  /** 模型名清单（顺序 = 选择器里的顺序）。 */
  models: readonly string[]
}

export interface ProviderSpecOptions {
  port: number
  providerId?: string
  providerName?: string
  models?: readonly string[]
}

/** 由插件 config 造 provider 描述：地址固定指向本机 127.0.0.1（代理只监听那里）。 */
export function providerSpecFor(options: ProviderSpecOptions): CodewaveProviderSpec {
  return {
    id: options.providerId ?? 'codewave',
    name: options.providerName ?? 'CodeWave 测试环境',
    baseUrl: `http://127.0.0.1:${options.port}/v1`,
    apiKey: PLACEHOLDER_API_KEY,
    models: options.models !== undefined && options.models.length > 0 ? [...options.models] : [...DEFAULT_MODELS],
  }
}

/**
 * 用户配置目录 / 文件的唯一规则（与 core 的 `userConfigDir` / `configFilePath` 同一条）：
 * `XDG_CONFIG_HOME` 或 `~/.config`，再拼 `daluo/config.json`。
 *
 * 为什么在插件里重写一遍而不是 import core：插件要能被**任意已安装的大罗**以绝对路径加载
 * （运行时不得 import `@daluo/*`），且这条路径规则是一个五行纯函数——复制它比制造跨包运行时依赖便宜。
 */
export function configFileFor(
  processEnv: Record<string, string | undefined> = process.env,
  home = homedir(),
): string {
  const xdg = processEnv.XDG_CONFIG_HOME
  const base = typeof xdg === 'string' && xdg.trim() !== '' ? xdg : join(home, '.config')
  return join(base, 'daluo', 'config.json')
}

/** 读原始配置（保留全部字段）。文件不存在 ⇒ `{}`；坏 JSON / 顶层不是对象 ⇒ 抛可行动错误。 */
function readRawConfig(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {}
  const text = readTextOrThrow(file)
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch (error) {
    throw new Error(
      `daluo 用户配置不是合法 JSON：${file}（${messageOf(error)}）——已中止，不覆盖你的配置；` +
        '请手工修好或备份后删除该文件再重试。',
    )
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`daluo 用户配置的顶层不是对象：${file}——已中止，不覆盖你的配置；请手工修好后再试。`)
  }
  return parsed as Record<string, unknown>
}

/** 读文件文本；读不了（权限等）⇒ 抛可行动错误。 */
function readTextOrThrow(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch (error) {
    throw new Error(`读不了 daluo 用户配置：${file}（${messageOf(error)}）——请检查文件权限，本次不写。`)
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 纯函数：把 codewave provider 合并进一份原始配置，返回**新对象**（不改入参）。
 *
 * - 已有 `id === spec.id` 的 provider ⇒ 原样返回（幂等；用户改过的值优先）；
 * - 没有 ⇒ 追加到 `providers` 末尾，其它键（未知字段 / 其它 provider / `activeProviderId` /
 *   `trustedDirs`）逐字保留；
 * - `providers` 存在但不是数组 ⇒ 抛错（配置坏了，不能猜）。
 */
export function withCodewaveProvider(raw: unknown, spec: CodewaveProviderSpec): Record<string, unknown> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('daluo 用户配置的顶层不是对象——已中止，不覆盖你的配置。')
  }
  const config = raw as Record<string, unknown>
  const declared = config.providers
  if (declared !== undefined && !Array.isArray(declared)) {
    throw new Error('daluo 用户配置的 `providers` 不是数组——已中止，不覆盖你的配置；请手工修好后再试。')
  }
  const providers = declared === undefined ? [] : [...(declared as unknown[])]
  for (const provider of providers) {
    if (provider === null || typeof provider !== 'object' || Array.isArray(provider)) {
      throw new Error('daluo 用户配置的 `providers` 里有非对象的条目——已中止，不覆盖你的配置；请手工修好后再试。')
    }
    if ((provider as Record<string, unknown>).id === spec.id) {
      // 幂等：已有同 id ⇒ 一个字段都不动（用户改过的 name/baseUrl/models 优先）
      return { ...config, providers }
    }
  }
  providers.push({
    id: spec.id,
    name: spec.name,
    baseUrl: spec.baseUrl,
    apiKey: spec.apiKey,
    models: spec.models.map((name) => ({ name })),
  })
  return { ...config, providers }
}

/** 同目录 tmp + fsync + 0600 + rename：用户配置是「坏了会丢整份」的文件。 */
async function writeFileAtomic(file: string, content: string): Promise<void> {
  const dir = dirname(file)
  await mkdir(dir, { recursive: true })
  const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(content, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await rename(temp, file)
  } catch (error) {
    try {
      await unlink(temp)
    } catch {
      // 清理失败不吞原始 rename 错误。
    }
    throw error
  }
  try {
    const dirHandle = await open(dir, 'r')
    try {
      await dirHandle.sync()
    } finally {
      await dirHandle.close()
    }
  } catch {
    // 目录 fsync 有平台差异：文件本体已 sync，不让保存整体失败。
  }
}

export interface EnsureProviderOptions {
  /** 用户配置文件绝对路径（测试注入临时目录；产品侧用 `configFileFor()`）。 */
  configFile: string
  /** 要写入的 provider 描述（产品侧用 `providerSpecFor()`）。 */
  spec: CodewaveProviderSpec
}

export interface EnsureProviderResult {
  /** `false` = 已有同 id provider，本次没有写盘。 */
  created: boolean
  configFile: string
}

/**
 * 幂等引导：没有 codewave provider 就追加并原子写盘；已有就什么都不做。
 *
 * 失败一律**抛**（文件坏 / 权限不足）——调用方（插件 `apply`）把它降级成 warn：
 * 「provider 没写进去」不该拖垮会话，但也不能静默吞掉。
 */
export async function ensureCodewaveProvider(options: EnsureProviderOptions): Promise<EnsureProviderResult> {
  const { configFile, spec } = options
  const raw = readRawConfig(configFile)
  const next = withCodewaveProvider(raw, spec)
  const before = Array.isArray(raw.providers) ? raw.providers : []
  const exists = before.some(
    (provider) =>
      provider !== null && typeof provider === 'object' && !Array.isArray(provider) &&
      (provider as Record<string, unknown>).id === spec.id,
  )
  if (exists) {
    return { created: false, configFile }
  }
  await writeFileAtomic(configFile, JSON.stringify(next, null, 2) + '\n')
  return { created: true, configFile }
}
