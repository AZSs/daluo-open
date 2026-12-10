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
 * **运行时零跨包依赖**：运行时只 import `node:` 内置模块与包内文件；渠道契约 `@daluo/channel`
 * 只以 `import type` 出现在发送适配文件里（类型擦除，不改变运行时依赖面）。`check:module-hygiene`
 * 认声明全集（`dependencies` / `devDependencies` / `peerDependencies` / `optionalDependencies`）；
 * 本包按 `dependencies` 记（类型耦合也是耦合，且契约包随产品一起可用）。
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
import { PopoChannelAdapter } from './channel-adapter.ts'
import type { ChannelAdapter } from '@daluo/channel'
import { acquireInstanceLock } from './instance-lock.ts'
import { ChatStateStore, loadState, stateFilePath } from './state.ts'
import { STATUS_JSON_NAME, buildStatus, type PopoChannelStatus, type RuntimeSnapshot } from './status.ts'

/** 插件在配置/审计里的身份（`daluo.plugins.ts` 的条目 id 也用这个）。 */
export const PLUGIN_NAME = 'popo-channel'

/** 渠道契约的 POPO 发送面适配（V-05 首片；`@daluo/channel` 只作 type-only 依赖）。 */
export { PopoChannelAdapter, type PopoSender } from './channel-adapter.ts'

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
  /**
   * 渠道契约的出站适配器（判据/多实现注入；缺省 = `new PopoChannelAdapter(api)`）。
   * 换掉它即可验证「回复路径真的走契约的 `send`」而不依赖 POPO 网络。
   */
  channelAdapter?: ChannelAdapter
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
  /**
   * **实例锁**（`spec/popo-channel.md` 决策 7）：本进程是不是那个「负责收 POPO 消息」的进程。
   *
   * 现场（2026-11-26）：插件由每个 daluo 进程装载，而长连接去重只在进程内 ⇒ 本机开三个 daluo
   * 就三份长连接、一条消息回三遍。这里让非首个进程**让路**，并把「谁在跑」如实写进状态面。
   */
  let releaseLock: (() => void) | undefined
  let heldElsewhere: { pid: number } | undefined

  /**
   * 停掉当前连接。
   *
   * **这里不放锁**（第二轮审查 P1-1 纠正了第一轮的判断）：`startRuntime()` 每次都先调它再抢锁，
   * 若在这里放锁，「改一行设置」就等于**掉锁 → 重抢**，中间给别的进程留了一个可以插队的窗口。
   * 锁只在**真的不再收消息**时放：关总开关 / 清凭据（见 `startRuntime` 的早退分支）与 `dispose`。
   */
  function stopRuntime(): void {
    connection?.stop()
    connection = null
    bridge = null
    heldElsewhere = undefined
    if (重试 !== undefined) {
      clearTimeout(重试)
      重试 = undefined
    }
  }

  /** 放锁（只有「确定不再收消息」的路径调它）。幂等，且**不抛**。 */
  function 放锁(): void {
    // **不许抛**（第二轮审查 P2）：`unlinkSync` 的 EACCES 之类会跳过 `dispose` 后面的 disposers，
    // 把 page/ui 注册项留在注册表里——那比装不上更糟（见本文件头注）。锁是保护，不是依赖。
    try {
      releaseLock?.()
    } catch (error) {
      日志(ctx, 'warn', `放实例锁失败：${error instanceof Error ? error.message : String(error)}`)
    }
    releaseLock = undefined
  }

  /**
   * **让路后的有界重试**（第一轮审查 P1-3）：持有者退出后本进程不必重启就能接回。
   *
   * 只有一次观察不够：那个持有者可能是个**短命进程**（`daluo run` 跑完就退），它抢到锁会让常驻的
   * `serve` 一直让路。重试间隔取 `HELD_RETRY_MS`（一次就够：再密的轮询对「人改主意」没有意义），
   * `dispose` / `stopRuntime` 会清掉它。
   */
  let 重试: ReturnType<typeof setTimeout> | undefined
  const HELD_RETRY_MS = 60_000

  /** 按当前配置启停：配置缺 / 关闭 ⇒ 不建连接；否则建 API/大罗客户端/桥/长连接。 */
  function startRuntime(): void {
    stopRuntime()
    if (disposed) return
    const cfg = opened.store.get()
    if (!cfg.enabled || cfg.appKey === '' || cfg.appSecret === '') {
      // 不再收消息 ⇒ **让出锁**（否则「持有者不收、别人永远让路」）
      放锁()
      runtimeError = ''
      return
    }
    /**
     * **抢实例锁**（配置齐全、真要连的时候才抢——没配凭据的进程不该占坑）。
     *
     * `acquireInstanceLock` 对**同 pid** 幂等（`reconfigure` 会重复走到这里），所以不必先放再抢。
     * 抢不到 ⇒ **不建连接**、不报 error（这不是故障），把「谁是持有者」交给状态面。
     */
    const 锁 = acquireInstanceLock({
      file: `${configDir}/popo-channel.lock`,
      pid: process.pid,
      ...(ctx.logger === undefined ? {} : { warn: (message: string) => 日志(ctx, 'warn', message) }),
    })
    if (!锁.ok) {
      heldElsewhere = { pid: 锁.holder.pid }
      runtimeError = ''
      日志(ctx, 'warn', `本机已有 daluo 实例（pid ${String(锁.holder.pid)}）在收 POPO 消息，本进程让路（不重复回复）`)
      // 有界重试：持有者退出后能自己接回（不必重启）；dispose/stopRuntime 会清掉
      if (重试 === undefined) {
        重试 = setTimeout(() => {
          重试 = undefined
          if (disposed) return
          // **必须包 try**（第二轮审查 P2）：`startRuntime` 会碰文件系统（抢锁、读配置），
          // 未捕获的异常在定时器里等于把常驻的 `serve` 直接崩掉 —— 而这条路的全部意义只是「再试一次」。
          try {
            startRuntime()
          } catch (error) {
            runtimeError = error instanceof Error ? error.message : String(error)
            日志(ctx, 'warn', `重试抢通道失败：${runtimeError}`)
          }
        }, HELD_RETRY_MS)
        重试.unref?.()
      }
      return
    }
    heldElsewhere = undefined
    releaseLock = 锁.release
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
      // 回复路径**真接到渠道契约**（V-05）：PopoBridge 的 sendText 依赖 → 契约 ChannelAdapter.send。
      // 映射与改动前逐字一致（receiver→conversationId、content→text），因此既有 POPO 判据行为不变。
      const 渠道 = overrides.channelAdapter ?? new PopoChannelAdapter(api)
      bridge = new PopoBridge({
        chat: (prompt, logFile) => daluo.chat(prompt, logFile),
        sendText: (input) => 渠道.send({ conversationId: input.receiver, text: input.content }),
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
        onEvent: (event, meta) => bridge?.handleEvent(event, meta) ?? Promise.resolve(),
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
      ...(heldElsewhere === undefined ? {} : { heldElsewhere }),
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
    // **放锁**：只有 dispose 才放（`stopRuntime` 会紧跟一次 `startRuntime`，在那里放会开一个
    // 「两个进程都可能抢到」的窗口）。进程崩溃时不靠这条——锁靠「判活」自愈（见 `instance-lock.ts`）。
    放锁()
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
        // 装配被 dispose 时要放锁（第二轮审查 P2）：否则那个锁跟着一个已经不收消息的进程一直占着
        放锁()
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
