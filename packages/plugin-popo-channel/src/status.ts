/**
 * 通道状态（`pluginPage.json`：`GET /plugin-data/popo-channel/status.json`）。
 *
 * **只读、不含凭据与消息正文**：`appKey` 只给头尾各 2 位的遮罩；`appSecret`/`aesKey`/`daluoToken`
 * 只报「有没有值」。阶段（`phase`）如实反映运行时：没配凭据就是 `unconfigured`、连接断了就是
 * `reconnecting`/`error`——**不假装已连接**，否则真跑验收就没有意义。
 */
import { isValidAesKey, type PopoConfig, type Transport } from './config.ts'
import type { LongConnectionStatus } from './long-connection.ts'
import type { ChatBinding } from './state.ts'

/** 状态面里的会话条目（不含消息正文）。 */
export interface ChatStatusItem {
  key: string
  chatId: string
  sessionType: number
  logFile: string
  lastUsed: string
}

/** 阶段（状态面的唯一枚举；页面/判据都读它）。 */
export type PopoPhase =
  | 'disabled'
  | 'unconfigured'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  /** **让路给别的实例**（2026-11-26）：同一台机器上已有一个 daluo 在收 POPO 消息，本进程主动不连。
   *  这不是错误——是「同一份消息不该被两个进程各回一遍」的落点（`spec/popo-channel.md` 决策 7）。 */
  | 'held-elsewhere'
  | 'error'

/** 运行时快照（由 `index.ts` 的 runtime 提供；纯函数据此算状态）。 */
export interface RuntimeSnapshot {
  connection: LongConnectionStatus | null
  chats: readonly ChatBinding[]
  /** 运行时层（装配/构造）的错误；连接层错误在 `connection.lastError`。 */
  lastError: string
  /** 回合中途待应答的审批/提问数（切片 3 起）。 */
  pending?: number
  /**
   * 谁是那个占着通道的进程（`phase: 'held-elsewhere'` 的原因）。
   *
   * **要进状态 JSON**（第一轮审查 P1-4）：spec 说「状态面会说 pid X 在收」，而只写日志时
   * 用户在页面上看不到是谁——那就得去翻 stderr。pid 不是凭据，写出来没有安全问题。
   */
  heldElsewhere?: { pid: number }
}

/** 状态面（JSON 形状）。 */
export interface PopoChannelStatus {
  generatedAt: string
  phase: PopoPhase
  enabled: boolean
  configured: boolean
  transport: Transport
  connection: LongConnectionStatus | null
  lastError: string
  /** 待应答的审批/提问数（>0 表示有回合在等 POPO 回话）。 */
  pending: number
  /** 让路时：谁在收（`phase: 'held-elsewhere'` 的 pid；其它阶段为 `null`）。 */
  heldBy: number | null
  webhookPath: string
  chats: readonly ChatStatusItem[]
  config: {
    appKeyMasked: string
    appKeySet: boolean
    appSecretSet: boolean
    aesKeySet: boolean
    aesKeyValid: boolean
    apiBaseUrl: string
    daluoBaseUrl: string
    daluoTokenSet: boolean
  }
  note: string
}

/** 状态 JSON 的文件名（`pluginPage.json` 的 `name`；URL 为 `/plugin-data/popo-channel/status.json`）。 */
export const STATUS_JSON_NAME = 'status.json'

/** dsh 版 webhook 的缺省回调路径（切片 2 只展示；回调模式本身还没接）。 */
export const DEFAULT_WEBHOOK_PATH = '/popo/robot/event'

/** 凭据遮罩：只留头尾各 2 位，够人确认「填过哪个」但不泄露（同 dsh 版 `maskSecret`）。 */
export function maskSecret(value: string): string {
  const text = String(value ?? '')
  if (!text) return ''
  if (text.length <= 6) return '••••'
  return `${text.slice(0, 2)}••••${text.slice(-2)}`
}

/** 阶段 → 给页面看的一句话（缺省/连接/错误各自说清楚）。 */
export function phaseNote(phase: PopoPhase, lastError: string): string {
  switch (phase) {
    case 'disabled':
      return '通道已关闭（配置保留）；打开总开关才会建立连接'
    case 'unconfigured':
      return '缺 appKey / appSecret，通道休眠；在「插件设置」里填上后会自动连接'
    case 'connecting':
      return '正在建立 POPO 长连接…'
    case 'connected':
      return '长连接已建立：POPO 私聊/群 @ 的消息会进大罗，回复发回原会话'
    case 'reconnecting':
      return '长连接断开，正在重连…（POPO 消息暂时收不到）'
    case 'held-elsewhere':
      // 措辞要对上实现（第二轮审查 P1-3）：让路挂了 60s 有界重试，所以「最迟约 1 分钟自动接回」是真的；
      // 「重启本进程」是**立刻**接回的那条路。不要只写一半（那会让人以为必须重启）。
      return '本机已有另一个 daluo 实例在收 POPO 消息，本进程让路（不重复回复）；那边退出后最迟约 1 分钟自动接回，重启本进程可立刻接回'
    case 'error':
      return `通道异常：${lastError === '' ? '未知错误' : lastError}`
  }
}

/** 从配置 + 运行时快照算状态面（纯函数；`now` 可注入）。 */
export function buildStatus(
  config: PopoConfig,
  runtime: RuntimeSnapshot = { connection: null, chats: [], lastError: '' },
  now: Date = new Date(),
): PopoChannelStatus {
  const 连接 = runtime.connection
  const lastError = runtime.lastError !== '' ? runtime.lastError : (连接?.lastError ?? '')
  const phase: PopoPhase = ((): PopoPhase => {
    if (!config.enabled) return 'disabled'
    if (!(config.appKey !== '' && config.appSecret !== '')) return 'unconfigured'
    // **让路优先于连接状态**：本进程压根没建连接，报 connecting/error 都是在编。
    if (runtime.heldElsewhere !== undefined) return 'held-elsewhere'
    if (连接 === null) return lastError === '' ? 'connecting' : 'error'
    switch (连接.state) {
      case 'connected':
        return 'connected'
      case 'reconnecting':
        return 'reconnecting'
      case 'connecting':
      case 'handshaking':
      case 'idle':
        return 'connecting'
      case 'stopped':
        return 'error'
    }
  })()
  const chats: ChatStatusItem[] = runtime.chats.map((binding) => ({
    key: `${String(binding.sessionType)}:${binding.chatId}`,
    chatId: binding.chatId,
    sessionType: binding.sessionType,
    logFile: binding.logFile,
    lastUsed: binding.lastUsed,
  }))
  return {
    generatedAt: now.toISOString(),
    phase,
    enabled: config.enabled,
    configured: config.appKey !== '' && config.appSecret !== '',
    transport: config.transport,
    connection: 连接,
    lastError,
    pending: runtime.pending ?? 0,
    heldBy: runtime.heldElsewhere?.pid ?? null,
    webhookPath: config.transport === 'webhook' ? DEFAULT_WEBHOOK_PATH : '',
    chats,
    config: {
      appKeyMasked: maskSecret(config.appKey),
      appKeySet: config.appKey !== '',
      appSecretSet: config.appSecret !== '',
      aesKeySet: config.aesKey !== '',
      aesKeyValid: config.aesKey !== '' && isValidAesKey(config.aesKey),
      apiBaseUrl: config.apiBaseUrl,
      daluoBaseUrl: config.daluoBaseUrl,
      daluoTokenSet: config.daluoToken !== '',
    },
    note: phaseNote(phase, lastError),
  }
}
