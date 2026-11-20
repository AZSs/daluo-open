/**
 * 通道状态（`pluginPage.json`：`GET /plugin-data/popo-channel/status.json`）。
 *
 * **只读、不含凭据与消息正文**：与 dsh 版 `/popo/panel/status` 同口径（那份端点的注释写着
 * 「返回的就是 popo_channel_status 那份状态，不含凭据与消息正文」）。本包再收紧一档：
 * 连 `appKey` 的遮罩串都只留「头 2 位 + 尾 2 位」，且**任何字段都不回传明文**。
 *
 * 切片 1 的阶段如实标 `config-only`：传输（长连接 / HTTP 回调）还没接，`connection` 恒 null，
 * 不假装「已连接」——状态面骗人的话，切片 2 的真跑判据就没有意义了。
 */
import { isValidAesKey, type PopoConfig, type Transport } from './config.ts'

/** 状态面（JSON 形状；字段名与 dsh 版面板尽量对齐，便于对照）。 */
export interface PopoChannelStatus {
  generatedAt: string
  /** 本包当前阶段（切片 1 恒 `config-only`；切片 2 接传输后改成 `running`/`idle`）。 */
  phase: 'config-only'
  enabled: boolean
  /** appKey 与 appSecret 都填了才算「已配置」（dsh 版同判据）。 */
  configured: boolean
  transport: Transport
  /** 连接状态；切片 1 恒 null。 */
  connection: null
  lastError: null
  /** `transport=webhook` 时的回调路径（切片 1 只展示，宿主还没挂这个路由）。 */
  webhookPath: string
  /** POPO 会话列表；切片 1 恒空。 */
  chats: readonly never[]
  config: {
    appKeyMasked: string
    appKeySet: boolean
    appSecretSet: boolean
    aesKeySet: boolean
    aesKeyValid: boolean
    apiBaseUrl: string
  }
  /** 给页面看的一句话：现在能做什么、不能做什么。 */
  note: string
}

/** 状态 JSON 的文件名（`pluginPage.json` 的 `name`；URL 为 `/plugin-data/popo-channel/status.json`）。 */
export const STATUS_JSON_NAME = 'status.json'

/** dsh 版 webhook 的缺省回调路径（切片 1 只展示，不挂路由）。 */
export const DEFAULT_WEBHOOK_PATH = '/popo/robot/event'

/** 阶段说明（唯一来源；切片 2 改这里）。 */
export const PHASE_NOTE = '切片 1：只做配置与状态面；传输（长连接/HTTP 回调）尚未接入，通道不会收消息也不会回复。'

/** 凭据遮罩：只留头尾各 2 位，够人确认「填过哪个」但不泄露（同 dsh 版 `maskSecret`）。 */
export function maskSecret(value: string): string {
  const text = String(value ?? '')
  if (!text) return ''
  if (text.length <= 6) return '••••'
  return `${text.slice(0, 2)}••••${text.slice(-2)}`
}

/** 从配置算状态面（纯函数：`now` 可注入，判据不依赖真实时钟）。 */
export function buildStatus(config: PopoConfig, now: Date = new Date()): PopoChannelStatus {
  return {
    generatedAt: now.toISOString(),
    phase: 'config-only',
    enabled: config.enabled,
    configured: config.appKey !== '' && config.appSecret !== '',
    transport: config.transport,
    connection: null,
    lastError: null,
    webhookPath: config.transport === 'webhook' ? DEFAULT_WEBHOOK_PATH : '',
    chats: [],
    config: {
      appKeyMasked: maskSecret(config.appKey),
      appKeySet: config.appKey !== '',
      appSecretSet: config.appSecret !== '',
      aesKeySet: config.aesKey !== '',
      aesKeyValid: config.aesKey !== '' && isValidAesKey(config.aesKey),
      apiBaseUrl: config.apiBaseUrl,
    },
    note: PHASE_NOTE,
  }
}
