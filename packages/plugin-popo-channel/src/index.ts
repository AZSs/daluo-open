/**
 * POPO 机器人通道（daluo 适配版，移植自 `dsh-popo-channel@0.1.20`）。
 *
 * **本切片（2026-11-20，切片 1）只做宿主半的「配置 + 状态面」**：
 * - 6 行设置（`pluginUi`）：总开关 / 收消息方式 / appKey / appSecret / aesKey / REST 基址；
 * - 一个只读状态 JSON（`pluginPage.json`）：`GET /plugin-data/popo-channel/status.json`；
 * - 不做传输（长连接 / HTTP 回调）——阶段字段如实写 `config-only`，不假装已连接。
 *
 * **与 dsh 版的差异**（详细表见 README）：dsh 用 schemastery 配置 + 客户端 React 面板
 * （slot `plugins.bundle.config` / `settings.section`）+ `webServer` 路由；大罗用
 * `pluginUi` 的 `text`/`secret` 行（2026-11-20 扩）+ `pluginPage.json`。传输层（`lib/popo-*`、
 * stomp、outbox、审批回调）在切片 2 移植，按 `spec/dsh-plugin-adaptation.md` 的 C 类车道处理。
 *
 * **零跨包依赖**：本包运行时只 import `node:` 内置模块（`scripts/check-module-hygiene.ts` 的 P1
 * 把 src 里任何跨包说明符都算幽灵依赖）。宿主接缝用结构类型声明，由真装配集成用例兜底
 * （`test/seam.integration.test.ts`）——注册形状对不上，装配阶段就红。
 */
import {
  DEFAULT_CONFIG,
  configFilePath,
  defaultConfigDir,
  openConfigStore,
  sanitizeConfigPatch,
  type PopoConfig,
  type PopoConfigPatch,
} from './config.ts'
import { STATUS_JSON_NAME, buildStatus, type PopoChannelStatus } from './status.ts'

/** 插件在配置/审计里的身份（`daluo.plugins.ts` 的条目 id 也用这个）。 */
export const PLUGIN_NAME = 'popo-channel'

/** 插件 `config:`（`daluo.plugins.ts` 里的 `config`）——字段都可省，非法值告警回退。 */
export type PopoChannelConfig = PopoConfigPatch

/** 页面侧 JSON 接缝（`ctx.pluginPage`）的最小结构契约（理由见文件头「零跨包依赖」）。 */
export interface PluginPageSeam {
  json(entry: { id: string; name: string; get: () => unknown }): () => void
}

/** 一行设置的形状（`spec/plugin-ui.md`；与宿主的 `PluginUiRow` 结构一致）。 */
export interface PopoUiRow {
  id: string
  label: string
  kind: 'toggle' | 'select' | 'text' | 'secret'
  options?: readonly { value: string; label: string }[]
  get(): unknown
  set(value: boolean | string): void | Promise<void>
  note?: string
}

/** 设置行注册表（`ctx.pluginUi`）的最小结构契约。 */
export interface PluginUiSeam {
  register(row: PopoUiRow): () => void
}

/** 插件 apply 的 ctx 形状（logger 缺失/被替换时也要能装——日志是旁路）。 */
export interface PopoChannelHostContext {
  pluginPage: PluginPageSeam
  pluginUi: PluginUiSeam
  logger?: { warn(...args: unknown[]): void }
}

/** 日志走 cordis 的 logger；**日志失败不能拖垮插件**（同 boot-animation 的底线）。 */
function warn(ctx: PopoChannelHostContext, message: string): void {
  try {
    ctx.logger?.warn(`popo-channel: ${message}`)
  } catch {
    // 日志本身失败（被替换的 logger / 已卸载的 fiber）：不影响注册与状态面。
  }
}

/** 一条设置行的公共部分。 */
function rowBase(id: string, label: string, kind: PopoUiRow['kind']): Pick<PopoUiRow, 'id' | 'label' | 'kind'> {
  return { id: `${PLUGIN_NAME}:${id}`, label, kind }
}

/**
 * 插件 `apply`：注册状态 JSON + 设置行。
 *
 * 注册失败（重复 key / 形状不合法）时**先撤掉已注册项再抛**——半套注册项留在注册表里，
 * 审计会报 failed，但页面仍能拉到一半的行，那种「看起来装上了」比装不上更糟。
 */
export function apply(ctx: PopoChannelHostContext, config: PopoChannelConfig = {}): () => void {
  const file = configFilePath(defaultConfigDir())
  const opened = openConfigStore(file, sanitizeConfigPatch(DEFAULT_CONFIG, config, (message) => warn(ctx, message)))
  for (const message of opened.warnings) warn(ctx, message)

  /** 设置行的一次写入（`pluginUi` 的 set 期望 `Promise<void>`；错误照旧上抛给端点/页面）。 */
  function persist(patch: Record<string, unknown>): Promise<void> {
    return opened.store.patch(patch).then(() => undefined)
  }

  /** 状态面的当前值：每次 GET 现算（配置是活的，不缓存；也只给只读摘要）。 */
  function status(): PopoChannelStatus {
    return buildStatus(opened.store.get())
  }

  /** 设置行（值以 store 为准；`appSecret`/`aesKey` 的 get 返回明文只为让宿主算「有没有值」，
   *  `pluginUi` 的视图层会把 `secret` 行的 value 恒置空、只给 configured——见 `spec/plugin-ui.md`）。 */
  function rows(): PopoUiRow[] {
    return [
      {
        ...rowBase('enabled', 'POPO 通道', 'toggle'),
        note: '关掉 = 通道不启用（配置仍保留）；切片 2 起关掉就不建连接',
        get: () => opened.store.get().enabled,
        set: (value) => persist({ enabled: value === true }),
      },
      {
        ...rowBase('transport', '收消息方式', 'select'),
        options: [
          { value: 'long-connection', label: '长连接（推荐，无需公网回调）' },
          { value: 'webhook', label: 'HTTP 事件回调（需公网/隧道）' },
        ],
        note: '长连接走 POPO 的 STOMP WebSocket；回调模式需要把回调路径暴露到公网',
        get: () => opened.store.get().transport,
        set: (value) => persist({ transport: value }),
      },
      {
        ...rowBase('app-key', 'appKey', 'text'),
        note: 'POPO 开发者后台 → 机器人 → 凭证；留空 = 通道休眠（不报错）',
        get: () => opened.store.get().appKey,
        set: (value) => persist({ appKey: value }),
      },
      {
        ...rowBase('app-secret', 'appSecret', 'secret'),
        note: '与 appKey 成对；宿主不回显明文，只显示「已设置 / 未设置」',
        get: () => opened.store.get().appSecret,
        set: (value) => persist({ appSecret: value }),
      },
      {
        ...rowBase('aes-key', '事件加密密钥 aesKey', 'secret'),
        note: '32 个字符（前 16 位 AES key、后 16 位 iv）；不加密可留空',
        get: () => opened.store.get().aesKey,
        set: (value) => persist({ aesKey: value }),
      },
      {
        ...rowBase('api-base-url', 'REST 基址', 'text'),
        note: '缺省 https://open.popo.example.com；私有化/测试环境可整体替换',
        get: () => opened.store.get().apiBaseUrl,
        set: (value) => persist({ apiBaseUrl: value }),
      },
    ]
  }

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
    disposers.push(ctx.pluginPage.json({ id: PLUGIN_NAME, name: STATUS_JSON_NAME, get: status }))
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
