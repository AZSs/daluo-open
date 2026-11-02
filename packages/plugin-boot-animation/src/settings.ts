/**
 * 设置存储：`<userConfigDir>/boot-animation.json`——**插件自己维护自己的真相**
 * （`spec/plugin-ui.md` Out of Scope 7：宿主不替插件存值，想持久化就自己存）。
 *
 * 三条口径都跟着本仓既有实现走，但**不能 import 它们**：本包是**零依赖**的插件包，
 * 运行时只允许 `node:` 内置模块（插件要被装到任意 daluo 里，不能把宿主源码当运行时依赖）。
 * 于是这里逐条照抄语义，并在注释里点明出处：
 *
 * 1. **XDG 路径规则** = `packages/core/src/session/user-config.ts:194-200` 的 `userConfigDir`
 *    （`XDG_CONFIG_HOME` 非空则用它，否则 `~/.config`，再加 `daluo`）。第二套规则是不允许的：
 *    设了 XDG 的机器上「设置」与「凭证」必须落在同一个目录。
 * 2. **原子写 + 0600** = `packages/core/src/session/storage/atomic-file.ts:67-102`
 *    （同目录 `wx` tmp → write → fsync → rename；tmp 以 0600 创建，rename 后目标继承该权限）。
 *    **差异如实记**：这里不清理上次崩溃残留的旧 tmp（core 会按 mtime 清）；每次写用新的随机名，
 *    残留文件不影响正确性，只是可能多几个 `.tmp`。
 * 3. **坏文件回退而不覆盖**（同 `loadUserConfig` 的「手改坏一份配置不该让产品完全不可用」）：
 *    加载阶段**从不写盘**；只有用户显式改一行设置时才落盘。
 */
import { randomBytes } from 'node:crypto'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** 进入方式（与 `spec`/上游同值；`tail` = 片尾交叉溶解，默认）。 */
export const ENTER_MODES = ['tail', 'end', 'click'] as const
export type EnterMode = (typeof ENTER_MODES)[number]

/** 淡入时长选项（设置行是一个 select；毫秒值写进 boot.json）。 */
export const FADE_CHOICES = [1000, 1500, 2000, 3000, 4000] as const
export type FadeMs = (typeof FADE_CHOICES)[number]

/** 设置形状（与 dsh 版 `DEFAULT_SETTINGS` 逐字段同名，见上游 `entry.js:72-111`）。 */
export interface BootAnimationSettings {
  /** 总开关：关掉 = 宿主不注入脚本、不发素材请求（与上游「关闭 = 不注入」同语义）。 */
  enabled: boolean
  /** 淡出时长（毫秒）；只能取 `FADE_CHOICES` 里的值。 */
  fadeMs: number
  enterMode: EnterMode
  /** 被用户关掉的片段文件名（manifest 里整条不出现；设置行每条一个开关）。 */
  disabledClips: string[]
  /** 是否允许出声（关掉 = 彻底静音，不试带声、不建声音按钮）。 */
  sound: boolean
  /** 指针按下即进入（默认关，保留「第一下解锁声音」的两步语义）。 */
  clickToEnter: boolean
  /** 底部提示文字（关掉只隐藏那行，标题与进度条不动）。 */
  showHint: boolean
}

/** 文档化的默认值（与上游 `entry.js` 的 `DEFAULT_SETTINGS` 逐项一致）。 */
export const DEFAULT_SETTINGS: BootAnimationSettings = {
  enabled: true,
  fadeMs: 2000,
  enterMode: 'tail',
  disabledClips: [],
  sound: true,
  clickToEnter: false,
  showHint: true,
}

/** 设置文件名（与 dsh 版同一个名字，便于用户从旧配置迁移）。 */
export const SETTINGS_FILE_NAME = 'boot-animation.json'

/** 所有设置字段（**只有这些**会从文件里读；手写进去的其它键一律忽略）。 */
const SETTINGS_KEYS = ['enabled', 'fadeMs', 'enterMode', 'disabledClips', 'sound', 'clickToEnter', 'showHint'] as const

/** 值不合法（设置行的 `set` 据此让端点评 400；插件侧不会静默吞掉）。 */
export class InvalidSettingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidSettingError'
  }
}

/**
 * 用户级配置目录（`XDG_CONFIG_HOME` 优先，否则 `~/.config`，再加 `daluo`）。
 *
 * 与 `packages/core/src/session/user-config.ts:194-200` 的 `userConfigDir` **同规则**；
 * 参数化 `env`/`home` 是为了判据能注入（core 那边同样如此，见其注释）。
 */
export function defaultConfigDir(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  const xdg = env.XDG_CONFIG_HOME
  return join(xdg !== undefined && xdg.trim() !== '' ? xdg : join(home, '.config'), 'daluo')
}

/** 设置文件绝对路径。 */
export function settingsFilePath(configDir: string): string {
  return join(configDir, SETTINGS_FILE_NAME)
}

/** 深拷贝（`disabledClips` 是数组，不能把内部引用交给调用方/页面）。 */
export function cloneSettings(settings: BootAnimationSettings): BootAnimationSettings {
  return {
    enabled: settings.enabled,
    fadeMs: settings.fadeMs,
    enterMode: settings.enterMode,
    disabledClips: [...settings.disabledClips],
    sound: settings.sound,
    clickToEnter: settings.clickToEnter,
    showHint: settings.showHint,
  }
}

/** `enterMode` 的运行时守卫（枚举只有一个来源 `ENTER_MODES`）。 */
export function isEnterMode(value: unknown): value is EnterMode {
  return typeof value === 'string' && (ENTER_MODES as readonly string[]).includes(value)
}

/** `fadeMs` 的运行时守卫（只认设置行能选的那五个值，避免 select 与真值漂移）。 */
export function isFadeMs(value: unknown): value is FadeMs {
  return typeof value === 'number' && (FADE_CHOICES as readonly number[]).includes(value)
}

/** 片段名归一化（trim、去空、去重，**保序**——设置行按目录顺序列出）。 */
function normalizeClipNames(raw: readonly unknown[]): { names: string[]; dropped: number } {
  const names: string[] = []
  const seen = new Set<string>()
  let dropped = 0
  for (const item of raw) {
    if (typeof item !== 'string') {
      dropped += 1
      continue
    }
    const name = item.trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }
  return { names, dropped }
}

/** 严格版片段名：设置行送来的值必须**全是**字符串（否则是调用方 bug，不替它猜）。 */
function strictClipNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new InvalidSettingError('disabledClips 要是字符串数组')
  for (const item of raw) {
    if (typeof item !== 'string') throw new InvalidSettingError('disabledClips 的成员必须都是字符串（被关掉的片段名）')
  }
  return normalizeClipNames(raw).names
}

/**
 * 严格合并一次 patch：**非法值抛错**（给设置行的 `set` 用——页面送错值不能被静默改成默认，
 * 那会让「我改的那一行」和「实际生效的值」分离）。未知键忽略（插件 config 里还带 `clipsDir`）。
 */
export function applySettingsPatch(
  current: BootAnimationSettings,
  patch: Record<string, unknown>,
): BootAnimationSettings {
  const next = cloneSettings(current)
  for (const key of SETTINGS_KEYS) {
    if (!(key in patch)) continue
    const raw = patch[key]
    switch (key) {
      case 'enabled':
        if (typeof raw !== 'boolean') throw new InvalidSettingError('enabled 只收布尔值')
        next.enabled = raw
        break
      case 'fadeMs':
        if (!isFadeMs(raw)) throw new InvalidSettingError(`fadeMs 只能取 ${FADE_CHOICES.join(' / ')}`)
        next.fadeMs = raw
        break
      case 'enterMode':
        if (!isEnterMode(raw)) throw new InvalidSettingError(`enterMode 只能取 ${ENTER_MODES.join(' / ')}`)
        next.enterMode = raw
        break
      case 'disabledClips':
        next.disabledClips = strictClipNames(raw)
        break
      case 'sound':
        if (typeof raw !== 'boolean') throw new InvalidSettingError('sound 只收布尔值')
        next.sound = raw
        break
      case 'clickToEnter':
        if (typeof raw !== 'boolean') throw new InvalidSettingError('clickToEnter 只收布尔值')
        next.clickToEnter = raw
        break
      case 'showHint':
        if (typeof raw !== 'boolean') throw new InvalidSettingError('showHint 只收布尔值')
        next.showHint = raw
        break
    }
  }
  return next
}

/**
 * 宽松合并（给**插件 config** 用）：非法字段告警并保留当前值，其余照常合并。
 *
 * 为什么 config 可以宽松而设置行必须严格：config 是用户手写在 `plugins.ts` 里的，
 * 写错一个字段不该让整个 daluo 页面/插件装不上（与 `loadUserConfig` 的「坏一份配置不该
 * 让产品不可用」同口径）；设置行送来的值则应当被严格校验（`spec/plugin-ui.md` 决策 3）。
 */
export function sanitizeSettingsPatch(
  current: BootAnimationSettings,
  patch: object,
  warn: (message: string) => void,
): BootAnimationSettings {
  // `patch: object` 而不是 `Record<string, unknown>`：插件 config 是一个 **interface**
  // （没有索引签名），直接传 interface 给 Record 参数需要先摊开成字面量；这里只按键读，
  // 摊成 record 是安全的，且让调用方（`src/index.ts`）保持「原样传 config」。
  const record = patch as Record<string, unknown>
  let next = cloneSettings(current)
  for (const key of SETTINGS_KEYS) {
    if (!(key in record)) continue
    try {
      next = applySettingsPatch(next, { [key]: record[key] })
    } catch (error) {
      warn(`${key} 非法（${(error as Error).message}），保留默认值 ${JSON.stringify(current[key])}`)
    }
  }
  return next
}

/** 一次加载的结果（`corrupt` = 文件存在但读不懂；`found` = 文件是否存在）。 */
export interface LoadedSettings {
  settings: BootAnimationSettings
  warnings: string[]
  corrupt: boolean
  found: boolean
}

/** 逐字段从 JSON 记录里读一个布尔值。 */
function readBoolean(
  record: Record<string, unknown>,
  key: 'enabled' | 'sound' | 'clickToEnter' | 'showHint',
  settings: BootAnimationSettings,
  warnings: string[],
  file: string,
): void {
  if (!(key in record)) return
  const raw = record[key]
  if (typeof raw === 'boolean') {
    settings[key] = raw
    return
  }
  warnings.push(`设置文件 ${file} 的 ${key} 非法（只收布尔值），回退默认值`)
}

/** 逐字段读 `fadeMs`。 */
function readFadeMs(record: Record<string, unknown>, settings: BootAnimationSettings, warnings: string[], file: string): void {
  if (!('fadeMs' in record)) return
  const raw = record.fadeMs
  if (isFadeMs(raw)) {
    settings.fadeMs = raw
    return
  }
  warnings.push(`设置文件 ${file} 的 fadeMs 非法（只能取 ${FADE_CHOICES.join(' / ')}），回退默认值`)
}

/** 逐字段读 `enterMode`。 */
function readEnterMode(record: Record<string, unknown>, settings: BootAnimationSettings, warnings: string[], file: string): void {
  if (!('enterMode' in record)) return
  const raw = record.enterMode
  if (isEnterMode(raw)) {
    settings.enterMode = raw
    return
  }
  warnings.push(`设置文件 ${file} 的 enterMode 非法（只能取 ${ENTER_MODES.join(' / ')}），回退默认值`)
}

/** 逐字段读 `disabledClips`：字符串成员保留（trim/去空/去重），坏成员丢掉并告警。 */
function readDisabledClips(record: Record<string, unknown>, settings: BootAnimationSettings, warnings: string[], file: string): void {
  if (!('disabledClips' in record)) return
  const raw = record.disabledClips
  if (!Array.isArray(raw)) {
    warnings.push(`设置文件 ${file} 的 disabledClips 非法（要是字符串数组），回退默认值`)
    return
  }
  const { names, dropped } = normalizeClipNames(raw)
  settings.disabledClips = names
  if (dropped > 0) warnings.push(`设置文件 ${file} 的 disabledClips 有 ${dropped} 个非字符串成员，已忽略`)
}

/**
 * 读设置。**从不写盘**——
 * 文件不存在 ⇒ `found:false` 且返回 fallback；文件读不懂 ⇒ `corrupt:true` + warning 且返回 fallback；
 * 单个字段非法 ⇒ 该字段回退 fallback 并 warning（其余字段照常保留）。
 */
export function loadSettings(file: string, fallback: BootAnimationSettings = DEFAULT_SETTINGS): LoadedSettings {
  const base = cloneSettings(fallback)
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { settings: base, warnings: [], corrupt: false, found: false }
    }
    return {
      settings: base,
      warnings: [`设置文件不可读：${file}（${(error as NodeJS.ErrnoException).code ?? String(error)}），回退默认值`],
      corrupt: true,
      found: true,
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { settings: base, warnings: [`设置文件不是合法 JSON：${file}，回退默认值（不覆盖它）`], corrupt: true, found: true }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { settings: base, warnings: [`设置文件不是 JSON 对象：${file}，回退默认值（不覆盖它）`], corrupt: true, found: true }
  }
  const record = raw as Record<string, unknown>
  const settings = cloneSettings(base)
  const warnings: string[] = []
  readBoolean(record, 'enabled', settings, warnings, file)
  readFadeMs(record, settings, warnings, file)
  readEnterMode(record, settings, warnings, file)
  readDisabledClips(record, settings, warnings, file)
  readBoolean(record, 'sound', settings, warnings, file)
  readBoolean(record, 'clickToEnter', settings, warnings, file)
  readBoolean(record, 'showHint', settings, warnings, file)
  return { settings, warnings, corrupt: false, found: true }
}

/**
 * 整文件原子写（同目录 `wx` tmp → write → fsync → rename，tmp 创建即 0600）。
 *
 * 崩溃语义：rename 之前崩 ⇒ 目标文件还是旧内容；rename 之后崩 ⇒ 新内容已完整落盘。
 * 目录 fsync 尽力而为（部分平台不支持，不让保存失败）。
 */
export async function writeSettings(file: string, settings: BootAnimationSettings): Promise<void> {
  const content = `${JSON.stringify(cloneSettings(settings), null, 2)}\n`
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
    // 目录 fsync 平台差异：文件本体已 sync，不让保存失败。
  }
}

/**
 * 设置的内存真相 + 串行落盘。
 *
 * 为什么串行：两次快速切换（例如声音开着又立刻拖淡入时长）若并发写，后 rename 的那份
 * 会覆盖前一份的快照——看起来是「有一次点击没生效」。队列让每次 patch 都基于上一次的结果。
 * `current` 只在**落盘成功之后**才更新：写失败时进程内值不变（与页面 `POST` 失败后重拉一致）。
 */
export class SettingsStore {
  readonly file: string
  private current: BootAnimationSettings
  private queue: Promise<void> = Promise.resolve()

  constructor(file: string, settings: BootAnimationSettings) {
    this.file = file
    this.current = cloneSettings(settings)
  }

  /** 当前值（深拷贝：调用方改不到内部状态）。 */
  get(): BootAnimationSettings {
    return cloneSettings(this.current)
  }

  /** 改一组字段并落盘；返回落盘后的新值。非法值抛 `InvalidSettingError`（不落盘）。 */
  patch(patch: Record<string, unknown>): Promise<BootAnimationSettings> {
    const run = async (): Promise<BootAnimationSettings> => {
      const next = applySettingsPatch(this.current, patch)
      await writeSettings(this.file, next)
      this.current = next
      return cloneSettings(this.current)
    }
    const result = this.queue.then(run)
    this.queue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
}

/** 打开设置存储：加载（含坏文件/非法值告警）+ 得到可写 store。 */
export function openSettingsStore(
  file: string,
  fallback: BootAnimationSettings = DEFAULT_SETTINGS,
): LoadedSettings & { store: SettingsStore } {
  const loaded = loadSettings(file, fallback)
  return { ...loaded, store: new SettingsStore(file, loaded.settings) }
}
