/**
 * 启动动画插件（daluo 适配版，移植自 `dsh-boot-animation@0.2.0`）。
 *
 * **两半的划分**（与 dsh 版一致，但换成了 daluo 的页面侧接缝）：
 *
 * - 宿主半（本文件）：把**用户素材目录**挂成静态资源、把清单 + 当前设置算成 `boot.json`、
 *   在有可用素材且总开关打开时注入页面脚本；再把设置以 `pluginUi` 行暴露给 daluo 设置页。
 * - 浏览器半（`src/client/boot-screen.js`）：覆盖层本体。它只认两个同源 URL——自己的脚本
 *   （`/plugin-assets/boot-animation/plugin/boot-screen.js`）与清单
 *   （`/plugin-data/boot-animation/boot.json`）——不认识插件、不认识 React，也不发外部请求。
 *
 * **不移植的部分**（dsh 版有、daluo 版没有）：React 设置卡片（设置走 `pluginUi` 行）、
 * 进度弧读取（daluo 页面没有内核启动页可读）、`namespace.preview`（设置卡片的预览按钮）、
 * moov 优化的 POST 路由（那是卡片上「优化」按钮的服务端，本版没有按钮）。理由见 README。
 *
 * **为什么 clipsDir 缺失要告警而不是静默**：没有素材时脚本没有意义。dsh 版的行为是
 * 「空池 → 渐变底 + 就绪即进」；daluo 这版更严格：**目录不可用就不注入脚本**（不铺一层
 * 空渐变盖住正在启动的页面），并在设置行的 note 里写明路径——用户要能自己看出「为什么没动画」。
 */
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  ASSETS_PREFIX,
  BOOT_JSON_NAME,
  CLIPS_MOUNT,
  PLUGIN_MOUNT,
  VIDEO_EXTENSIONS,
  buildManifest,
  listClips,
  type ClipEntry,
} from './clips.ts'
import {
  DEFAULT_SETTINGS,
  defaultConfigDir,
  openSettingsStore,
  sanitizeSettingsPatch,
  settingsFilePath,
  type BootAnimationSettings,
  type EnterMode,
} from './settings.ts'

/** 插件在配置/审计里的身份（`daluo.plugins.ts` 的条目 id 也用这个）。 */
export const PLUGIN_NAME = 'boot-animation'

/**
 * 页面侧接缝（`ctx.pluginPage`）的**最小结构契约**。
 *
 * 为什么不用 `import type { PluginPageRegistry } from '@daluo/core/internal'`：
 * 本包是**零依赖**的插件包（`package.json` 里没有 dependencies，运行时只允许 `node:` 内置模块）；
 * 而 `scripts/check-module-hygiene.ts` 的 P1 把 `src` 里的**任何**跨包说明符（含 `import type`）
 * 都算幽灵依赖。结构类型 + 真装配集成用例（`test/seam.integration.test.ts`）是这里的替代保证：
 * 宿主接缝改名/改形，集成用例会在装配阶段红，而不是在真跑时才静默失效。
 */
export interface PluginPageSeam {
  script(entry: { id: string; src: string }): () => void
  assets(entry: { id: string; mount: string; dir: string }): () => void
  json(entry: { id: string; name: string; get: () => unknown }): () => void
  /** 客户端模块（设置分区页用；老夹具/老装配可能不提供，缺了只是少设置页）。 */
  clientModule?(entry: { id: string; src: string }): () => void
}

/** 一行设置的形状（`spec/plugin-ui.md`；与宿主的 `PluginUiRow` 结构一致）。 */
export interface BootUiRow {
  id: string
  label: string
  /** 设置面板按插件分区用的展示名。 */
  pluginTitle?: string
  kind: 'toggle' | 'select'
  options?: readonly { value: string; label: string }[]
  get(): unknown
  set(value: boolean | string): void | Promise<void>
  note?: string
}

/** 设置行注册表（`ctx.pluginUi`）的最小结构契约（理由同上）。 */
export interface PluginUiSeam {
  register(row: BootUiRow): () => void
}

/** 插件 apply 的 ctx 形状（logger 缺失/被替换时也要能装——日志是旁路）。 */
export interface BootAnimationHostContext {
  pluginPage: PluginPageSeam
  pluginUi: PluginUiSeam
  logger?: { warn(...args: unknown[]): void }
}

/** 页面脚本的同源 URL（宿主把它作为 `<script src>` 注入 React 入口 module script 之前）。 */
export const SCRIPT_SRC = `${ASSETS_PREFIX}/${PLUGIN_MOUNT}/boot-screen.js`

/**
 * 本包 `src/client/` 的绝对路径——即 `mount: 'plugin'` 的挂载目录。
 *
 * 用 `import.meta.url` 而不是 `process.cwd()`：插件是从配置文件按路径/index.js 装载的，
 * cwd 是**用户打开 daluo 的工作区**，两者无关（dsh 版同样用 `import.meta.url`，见其 `BOOT_SCREEN_PATH`）。
 */
export const CLIENT_DIR = fileURLToPath(new URL('./client', import.meta.url))

/** 插件 config（`daluo.plugins.ts` 里 `config: {...}` 的形状）。 */
export interface BootAnimationConfig {
  /**
   * 素材目录（绝对路径；相对路径按进程 cwd 解析）。
   * 缺省 = `<userConfigDir>/boot-animation/clips`（XDG 规则）。
   */
  clipsDir?: string
  enabled?: boolean
  fadeMs?: number
  enterMode?: EnterMode
  sound?: boolean
  clickToEnter?: boolean
  showHint?: boolean
  disabledClips?: string[]
}

/** boot.json 的形状（页面脚本唯一的输入）。 */
export interface BootJsonPayload {
  clips: ClipEntry[]
  settings: BootAnimationSettings
}

/** 日志走 cordis 的 logger；**日志失败不能拖垮插件**（dsh 版对注入失败也是同样的底线）。 */
function warn(ctx: BootAnimationHostContext, message: string): void {
  try {
    ctx.logger?.warn(`boot-animation: ${message}`)
  } catch {
    // 日志本身失败（被替换的 logger / 已卸载的 fiber）：不影响注册与页面。
  }
}

/** 把插件 config 变成「缺省设置」：非法字段告警并回退默认，不阻止插件装载。 */
function defaultsFromConfig(config: BootAnimationConfig, ctx: BootAnimationHostContext): BootAnimationSettings {
  return sanitizeSettingsPatch(DEFAULT_SETTINGS, config, (message) => {
    warn(ctx, `config.${message}`)
  })
}

/**
 * 素材目录：`clipsDir` 显式给就用它（相对路径按 cwd 解析）；缺省落在
 * `<userConfigDir>/boot-animation/clips`。
 */
export function resolveClipsDir(config: BootAnimationConfig, env?: Record<string, string | undefined>): string {
  const configured = config.clipsDir
  if (typeof configured === 'string' && configured.trim() !== '') return resolve(configured)
  return join(defaultConfigDir(env), PLUGIN_NAME, 'clips')
}

/** 一条设置行的公共部分（get/set 都接 `SettingsStore`，页面只画）。 */
/** 设置分区的展示名（网页设置面板按插件分区时用它当标题）。 */
const 插件展示名 = '启动动画'

function rowBase(id: string, label: string, kind: 'toggle' | 'select'): Pick<BootUiRow, 'id' | 'label' | 'kind' | 'pluginTitle'> {
  return { id: `${PLUGIN_NAME}:${id}`, label, pluginTitle: 插件展示名, kind }
}

/**
 * 插件 `apply`：注册页面侧资源 + 设置行。
 *
 * 注册失败（重复 key / 形状不合法）时**把已注册的撤掉再抛**——半套注册项留在注册表里，
 * 审计会报 failed，但页面仍能拉到一半的行与脚本，那种「看起来装上了」比装不上更糟。
 */
export function apply(ctx: BootAnimationHostContext, config: BootAnimationConfig = {}): () => void {
  const configDir = defaultConfigDir()
  const file = settingsFilePath(configDir)
  const clipsDir = resolveClipsDir(config)

  const defaults = defaultsFromConfig(config, ctx)
  const opened = openSettingsStore(file, defaults)
  for (const message of opened.warnings) warn(ctx, message)

  const listing = listClips(clipsDir)
  if (listing.error !== undefined) {
    warn(ctx, `${listing.error}；启动动画不会注入（把 .mp4/.webm/.m4v/.mov 放进该目录，或在插件条目里配 config.clipsDir）`)
  } else if (listing.names.length === 0) {
    warn(ctx, `素材目录里没有可用片段：${clipsDir}（支持 ${VIDEO_EXTENSIONS.join(' / ')}）；启动动画不会注入`)
  }

  const bootScreenPath = join(CLIENT_DIR, 'boot-screen.js')
  const bootScreenPresent = existsSync(bootScreenPath)
  if (!bootScreenPresent) warn(ctx, `找不到页面脚本：${bootScreenPath}；启动动画不会注入`)

  const initial = opened.store.get()
  const injectScript = initial.enabled && bootScreenPresent && buildManifest(clipsDir, initial.disabledClips).length > 0

  /** 设置行的 note：素材目录的路径与状态**必须**写在这儿（用户要能自己看出为什么没动画）。 */
  const clipsNote = ((): string => {
    if (listing.error !== undefined) return `素材目录不可用：${listing.error}（补上视频或在插件条目里配 clipsDir）`
    if (listing.names.length === 0) {
      return `素材目录里没有可用片段：${clipsDir}（支持 ${VIDEO_EXTENSIONS.join(' / ')}）`
    }
    return `素材目录：${clipsDir}（${listing.names.length} 个片段；关掉总开关 = 不注入脚本与素材请求）`
  })()

  /** 设置行的一次写入（`pluginUi` 的 set 期望 `Promise<void>`；错误照旧上抛给端点/页面）。 */
  function persist(patch: Record<string, unknown>): Promise<void> {
    return opened.store.patch(patch).then(() => undefined)
  }

  /** boot.json 的当前值：每次 GET 现算（清单与设置都是活的，不缓存）。 */
  function bootJson(): BootJsonPayload {
    const settings = opened.store.get()
    return { clips: buildManifest(clipsDir, settings.disabledClips), settings }
  }

  /** 设置行（`spec/plugin-ui.md`：行只有 toggle/select，get/set 在宿主侧）。 */
  function rows(): BootUiRow[] {
    const list: BootUiRow[] = [
      {
        ...rowBase('enabled', '启动动画', 'toggle'),
        note: clipsNote,
        get: () => opened.store.get().enabled,
        set: (value) => persist({ enabled: value === true }),
      },
      {
        ...rowBase('fade-ms', '淡出时长', 'select'),
        options: [
          { value: '1000', label: '1 秒' },
          { value: '1500', label: '1.5 秒' },
          { value: '2000', label: '2 秒' },
          { value: '3000', label: '3 秒' },
          { value: '4000', label: '4 秒' },
        ],
        get: () => String(opened.store.get().fadeMs),
        set: (value) => persist({ fadeMs: Number(value) }),
      },
      {
        ...rowBase('enter-mode', '进入方式', 'select'),
        options: [
          { value: 'tail', label: '片尾交叉溶解（默认）' },
          { value: 'end', label: '放完再淡' },
          { value: 'click', label: '点击才进' },
        ],
        get: () => opened.store.get().enterMode,
        set: (value) => persist({ enterMode: value }),
      },
      {
        ...rowBase('sound', '播放影片声音', 'toggle'),
        note: '先试带声，被浏览器拒绝再静音；关掉则彻底静音（不试、不建声音按钮）',
        get: () => opened.store.get().sound,
        set: (value) => persist({ sound: value === true }),
      },
      {
        ...rowBase('click-to-enter', '点鼠标直接进入', 'toggle'),
        note: '关（默认）：第一下点击用来开声音；开：第一下点击直接进入',
        get: () => opened.store.get().clickToEnter,
        set: (value) => persist({ clickToEnter: value === true }),
      },
      {
        ...rowBase('show-hint', '显示底部提示文字', 'toggle'),
        get: () => opened.store.get().showHint,
        set: (value) => persist({ showHint: value === true }),
      },
    ]
    // 每个片段一行开关（id 带文件名；行 id 与固定行不会撞——前缀不同）。
    for (const name of listing.names) {
      list.push({
        id: `${PLUGIN_NAME}:clip:${name}`,
        label: name,
        kind: 'toggle',
        get: () => !opened.store.get().disabledClips.includes(name),
        set: (value) => {
          const disabled = opened.store.get().disabledClips
          const next = value === true ? disabled.filter((item) => item !== name) : [...disabled, name]
          return persist({ disabledClips: next })
        },
      })
    }
    return list
  }

  // ---------------------------------------------------------------------------------------------
  // 注册（顺序：素材挂载 → boot.json → 页面脚本 → 设置行；失败整体回滚）
  // ---------------------------------------------------------------------------------------------
  const disposers: Array<() => void> = []
  let disposed = false
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    for (let index = disposers.length - 1; index >= 0; index -= 1) {
      try {
        disposers[index]!()
      } catch {
        // disposer 由宿主保证幂等；单个撤不掉也不该挡住其余撤销。
      }
    }
  }

  try {
    disposers.push(ctx.pluginPage.assets({ id: PLUGIN_NAME, mount: PLUGIN_MOUNT, dir: CLIENT_DIR }))
    // 目录不可用时**不挂**：挂一个不存在的目录只会在每次请求时让服务端报 500。
    if (listing.error === undefined) {
      disposers.push(ctx.pluginPage.assets({ id: PLUGIN_NAME, mount: CLIPS_MOUNT, dir: clipsDir }))
    }
    disposers.push(
      ctx.pluginPage.json({
        id: PLUGIN_NAME,
        name: BOOT_JSON_NAME,
        // 同步 plain object（宿主 `await` 后 JSON.stringify）：清单/设置在 GET 那一刻现算。
        get: bootJson,
      }),
    )
    // 总开关关闭 = **完全不注入**（与 dsh 版「关闭 = 0 行注入」同语义）：没有覆盖层、
    // 没有素材请求、设置里改了也要下一次装配/重启才生效——这是唯一真正关掉的版本。
    if (injectScript) disposers.push(ctx.pluginPage.script({ id: PLUGIN_NAME, src: SCRIPT_SRC }))
    // 设置分区页（客户端模块，`spec/plugin-client.md`）：只读 boot.json + 设置行，写走 POST /plugin-ui
    if (typeof ctx.pluginPage.clientModule === 'function') {
      disposers.push(ctx.pluginPage.clientModule({ id: PLUGIN_NAME, src: `${ASSETS_PREFIX}/${PLUGIN_MOUNT}/page.js` }))
    }
    for (const row of rows()) disposers.push(ctx.pluginUi.register(row))
  } catch (error) {
    dispose()
    throw error
  }
  return dispose
}

/** cordis 插件对象（`name` 只用于审计/日志；`inject` 保证两个注册表都在时才激活）。 */
export const plugin = {
  name: PLUGIN_NAME,
  inject: ['pluginUi', 'pluginPage'],
  apply,
}

export default plugin
