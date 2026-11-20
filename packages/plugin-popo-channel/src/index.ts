/**
 * POPO 机器人通道（daluo 适配版，移植自 `dsh-popo-channel@0.1.20`）。
 *
 * **两半**：
 * - 配置面（切片 1）：8 行设置（`pluginUi`）+ 只读状态 JSON（`pluginPage.json`）；
 *   配置文件 `<userConfigDir>/popo-channel.json`（XDG / 原子写 0600 / 坏文件不覆盖）。
 * - 传输面（切片 2）：长连接收 POPO 消息 → 大罗 `/chat` 跑一轮 → 回复发回原会话；
 *   会话映射持久化在 `<userConfigDir>/popo-channel-state.json`。
 *
 * **不做**（后续切片）：webhook 回调、会话指令（/new /model /history…）、审批转发、图片/文件、
 * 访问控制。状态面按运行时如实标阶段，不假装已连接。
 *
 * **零跨包依赖**：运行时只 import `node:` 内置模块与包内文件（`scripts/check-module-hygiene.ts` 的 P1）；
 * 宿主接缝用结构类型声明，真装配集成用例兜底（`test/seam.integration.test.ts`）。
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
import { fileURLToPath } from 'node:url'

import { DaluoClient } from './daluo-client.ts'
import { PopoBridge } from './bridge.ts'
import { PopoLongConnection, DEFAULT_LONG_CONNECTION, type Timers, type WebSocketLike } from './long-connection.ts'
import { 安全日志, type PopoLogger } from './logger.ts'
import { PopoApi } from './popo-api.ts'
import { ChatStateStore, loadState, stateFilePath } from './state.ts'
import { STATUS_JSON_NAME, buildStatus, type PopoChannelStatus, type RuntimeSnapshot } from './status.ts'

/** 插件在配置/审计里的身份（`daluo.plugins.ts` 的条目 id 也用这个）。 */
export const PLUGIN_NAME = 'popo-channel'

/** 插件 `config:`（`daluo.plugins.ts` 里的 `config`）——字段都可省，非法值告警回退。 */
export type PopoChannelConfig = PopoConfigPatch

/** 页面侧接缝（`ctx.pluginPage`）的最小结构契约：JSON 端点 + 客户端模块 + 素材挂载。 */
export interface PluginPageSeam {
  json(entry: { id: string; name: string; get: () => unknown }): () => void
  /** 可选：老装配/测试夹具可能只提供 json（缺了就只少设置页，不影响通道）。 */
  assets?(entry: { id: string; mount: string; dir: string }): () => void
  clientModule?(entry: { id: string; src: string }): () => void
}

/** 一行设置的形状（`spec/plugin-ui.md`；与宿主的 `PluginUiRow` 结构一致）。 */
export interface PopoUiRow {
  id: string
  label: string
  /** 设置面板按插件分区用的展示名。 */
  pluginTitle?: string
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

/** 插件 apply 的 ctx 形状（logger/effect 缺失时也要能装——日志与生命周期是旁路）。 */
export interface PopoChannelHostContext {
  pluginPage: PluginPageSeam
  pluginUi: PluginUiSeam
  logger?: PopoLogger
  /** cordis 的 effect：返回的 disposer 在 fiber 卸载时执行（没有就不注册，由 apply 的返回/dispose 兜底）。 */
  effect?(setup: () => (() => void) | void): void
}

/** 判据注入面：不传就用全局 fetch / WebSocket / 定时器。 */
export interface PopoApplyOverrides {
  fetchImpl?: typeof fetch
  createSocket?: (url: string) => WebSocketLike
  timers?: Timers
  now?: () => Date
  maxChats?: number
}

function 日志(ctx: PopoChannelHostContext, level: 'debug' | 'info' | 'warn', message: string): void {
  安全日志(ctx.logger, level, `popo-channel: ${message}`)
}

/** 一条设置行的公共部分。 */
/** 设置分区的展示名（网页设置面板按插件分区时用它当标题）。 */
const 插件展示名 = 'POPO 机器人通道'

function rowBase(id: string, label: string, kind: PopoUiRow['kind']): Pick<PopoUiRow, 'id' | 'label' | 'kind' | 'pluginTitle'> {
  return { id: `${PLUGIN_NAME}:${id}`, label, pluginTitle: 插件展示名, kind }
}

/**
 * 插件 `apply`：注册状态 JSON + 设置行，并按配置启停通道。
 *
 * 注册失败（重复 key / 形状不合法）时**先撤掉已注册项再抛**——半套注册项留在注册表里，
 * 审计会报 failed，但页面仍能拉到一半的行，那种「看起来装上了」比装不上更糟。
 */
export function apply(ctx: PopoChannelHostContext, config: PopoChannelConfig = {}, overrides: PopoApplyOverrides = {}): () => void {
  const configDir = defaultConfigDir()
  const file = configFilePath(configDir)
  const opened = openConfigStore(file, sanitizeConfigPatch(DEFAULT_CONFIG, config, (message) => 日志(ctx, 'warn', message)))
  for (const message of opened.warnings) 日志(ctx, 'warn', message)

  const stateLoaded = loadState(stateFilePath(configDir))
  for (const message of stateLoaded.warnings) 日志(ctx, 'warn', message)
  const stateStore = new ChatStateStore(stateFilePath(configDir), stateLoaded.state, {
    ...(overrides.maxChats === undefined ? {} : { maxChats: overrides.maxChats }),
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  })

  let connection: PopoLongConnection | null = null
  let bridge: PopoBridge | null = null
  let runtimeError = ''
  let disposed = false

  /** 停掉当前连接（幂等）。 */
  function stopRuntime(): void {
    connection?.stop()
    connection = null
    bridge = null
  }

  /** 按当前配置启停：配置缺 / 关闭 ⇒ 不建连接；否则建 API/大罗客户端/桥/长连接。 */
  function startRuntime(): void {
    stopRuntime()
    if (disposed) return
    const cfg = opened.store.get()
    if (!cfg.enabled || cfg.appKey === '' || cfg.appSecret === '') {
      runtimeError = ''
      return
    }
    try {
      const api = new PopoApi(
        { appKey: cfg.appKey, appSecret: cfg.appSecret, apiBaseUrl: cfg.apiBaseUrl },
        {
          ...(overrides.fetchImpl === undefined ? {} : { fetchImpl: overrides.fetchImpl }),
          ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
        },
      )
      const daluo = new DaluoClient({
        baseUrl: cfg.daluoBaseUrl,
        token: cfg.daluoToken,
        ...(overrides.fetchImpl === undefined ? {} : { fetchImpl: overrides.fetchImpl }),
        ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
      })
      bridge = new PopoBridge({
        chat: (prompt, logFile) => daluo.chat(prompt, logFile),
        sendText: (input) => api.sendText({ receiver: input.receiver, content: input.content }),
        state: stateStore,
        interrupt: (session) => daluo.interrupt(session),
        answer: (session, id, payload) => daluo.answer(session, id, payload),
        watch: (session, onEvent) => daluo.watchEvents(session, onEvent),
        ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
        ...(overrides.now === undefined ? {} : { now: overrides.now }),
      })
      connection = new PopoLongConnection({
        config: { ...DEFAULT_LONG_CONNECTION },
        api,
        aesKey: cfg.aesKey,
        onEvent: (event) => bridge?.handleEvent(event) ?? Promise.resolve(),
        ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
        ...(overrides.createSocket === undefined ? {} : { createSocket: overrides.createSocket }),
        ...(overrides.timers === undefined ? {} : { timers: overrides.timers }),
      })
      connection.start()
      runtimeError = ''
    } catch (error) {
      runtimeError = error instanceof Error ? error.message : String(error)
      日志(ctx, 'warn', `启动通道失败：${runtimeError}`)
    }
  }

  /** 设置改完之后重配（关掉/换凭据都要把旧连接收掉，不能留一个用旧凭据在跑的连接）。 */
  function reconfigure(): void {
    try {
      startRuntime()
    } catch (error) {
      runtimeError = error instanceof Error ? error.message : String(error)
      日志(ctx, 'warn', `重配通道失败：${runtimeError}`)
    }
  }

  function snapshot(): RuntimeSnapshot {
    return {
      connection: connection?.status ?? null,
      chats: stateStore.list(),
      lastError: runtimeError !== '' ? runtimeError : (bridge?.error ?? ''),
      pending: bridge?.pendingCount ?? 0,
    }
  }

  /** 设置行的一次写入（`pluginUi` 的 set 期望 `Promise<void>`；写失败照旧上抛给端点/页面）。 */
  function persist(patch: Record<string, unknown>): Promise<void> {
    return opened.store.patch(patch).then(() => {
      reconfigure()
    })
  }

  /** 设置行（值以 store 为准；secret 行的 get 返回明文只为让宿主算「有没有值」，视图层恒置空）。 */
  function rows(): PopoUiRow[] {
    return [
      {
        ...rowBase('enabled', 'POPO 通道', 'toggle'),
        note: '关掉 = 断开长连接（配置保留）；打开且凭据齐全时自动连接',
        get: () => opened.store.get().enabled,
        set: (value) => persist({ enabled: value === true }),
      },
      {
        ...rowBase('transport', '收消息方式', 'select'),
        options: [
          { value: 'long-connection', label: '长连接（推荐，无需公网回调）' },
          { value: 'webhook', label: 'HTTP 事件回调（切片 3，暂未接）' },
        ],
        note: '切片 2 只实现了长连接；选 webhook 时通道不会收消息（状态面如实说）',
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
        ...rowBase('api-base-url', 'POPO REST 基址', 'text'),
        note: '缺省 https://open.popo.example.com；私有化/测试环境可整体替换',
        get: () => opened.store.get().apiBaseUrl,
        set: (value) => persist({ apiBaseUrl: value }),
      },
      {
        ...rowBase('daluo-base-url', '大罗服务基址', 'text'),
        note: '桥打这个地址的 /chat（缺省 http://127.0.0.1:3000；改了端口就跟着改）',
        get: () => opened.store.get().daluoBaseUrl,
        set: (value) => persist({ daluoBaseUrl: value }),
      },
      {
        ...rowBase('daluo-token', '大罗服务 token', 'secret'),
        note: 'serve 设了 DALUO_SERVE_TOKEN 时填；本机 loopback 免 token 可留空',
        get: () => opened.store.get().daluoToken,
        set: (value) => persist({ daluoToken: value }),
      },
    ]
  }

  const disposers: Array<() => void> = []
  let registered = false
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    stopRuntime()
    for (let index = disposers.length - 1; index >= 0; index -= 1) {
      try {
        disposers[index]!()
      } catch {
        // disposer 由宿主保证幂等；单个撤不掉也不该挡住其余撤销。
      }
    }
  }

  try {
    disposers.push(ctx.pluginPage.json({ id: PLUGIN_NAME, name: STATUS_JSON_NAME, get: () => status() }))
    // 设置页（`settings.section`）：客户端模块 + 它的静态资源（同源 ESM，`spec/plugin-client.md`）
    if (typeof ctx.pluginPage.assets === 'function') {
      disposers.push(ctx.pluginPage.assets({
        id: PLUGIN_NAME,
        mount: 'client',
        dir: fileURLToPath(new URL('../client/', import.meta.url)),
      }))
    }
    if (typeof ctx.pluginPage.clientModule === 'function') {
      disposers.push(ctx.pluginPage.clientModule({ id: PLUGIN_NAME, src: `/plugin-assets/${PLUGIN_NAME}/client/page.js` }))
    }
    for (const row of rows()) disposers.push(ctx.pluginUi.register(row))
    registered = true
  } catch (error) {
    dispose()
    throw error
  }

  /** 状态面（现算；不缓存）。 */
  function status(): PopoChannelStatus {
    return buildStatus(opened.store.get(), snapshot(), overrides.now?.() ?? new Date())
  }

  // 生命周期：有 cordis 的 effect 就挂在 fiber 上（装配 dispose 时断连），否则由 apply 返回的 dispose 兜底。
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      startRuntime()
      return () => {
        if (!registered) return
        stopRuntime()
      }
    })
  } else {
    startRuntime()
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
