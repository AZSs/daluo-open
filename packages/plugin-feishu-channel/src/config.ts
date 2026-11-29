/**
 * 飞书渠道配置（`L-01` 首片）。
 *
 * 纪律（与 POPO 的同名面一致，但这是**新字段**）：缺 `appId`/`appSecret`/`allowFrom` 一律 **fail loud**，
 * 不进入「看起来在跑但其实没连上」的状态。`allowFrom` 是 L-01 首次引入的访问控制
 * （POPO 没有访问控制，见 `spec/channel.md` 的演进记录与 `spec/im-channels.md` 前置 1）。
 */

export interface 飞书配置 {
  readonly enabled: boolean
  readonly appId: string
  readonly appSecret: string
  /** 允许触发 agent 的平台用户 id（open_id / user_id 由部署方自己核对口径）。 */
  readonly allowFrom: readonly string[]
  /** 大罗 HTTP 服务基址（桥打 `/chat` 用）。 */
  readonly daluoBaseUrl: string
  readonly daluoToken: string
}

export type 配置解析 = { readonly 配置: 飞书配置 } | { readonly 错误: string }

const 文本 = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const 记录 = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

/**
 * 解析插件 `config`。`enabled:false` 时不校验其它字段（关掉的通道不该因为缺凭证拦住启动）；
 * 开启时每个必填项单独报错并**点名是哪个字段**。
 */
export function 解析飞书配置(raw: unknown): 配置解析 {
  const 原 = 记录(raw)
  const enabled = 原.enabled !== false
  if (!enabled) {
    return {
      配置: { enabled: false, appId: '', appSecret: '', allowFrom: [], daluoBaseUrl: '', daluoToken: '' },
    }
  }
  const appId = 文本(原.appId)
  if (appId === '') return { 错误: '飞书通道已开启但缺 appId（开发者后台 → 凭证与基础信息）' }
  const appSecret = 文本(原.appSecret)
  if (appSecret === '') return { 错误: '飞书通道已开启但缺 appSecret' }
  if (!Array.isArray(原.allowFrom)) {
    return { 错误: '飞书通道已开启但缺 allowFrom（至少一个平台用户 id；空列表等于谁都进不来）' }
  }
  const 名单 = [...new Set(原.allowFrom.map(文本).filter((id) => id !== ''))]
  if (名单.length === 0) {
    return { 错误: '飞书通道的 allowFrom 是空的——空名单等于谁都进不来，要么填人要么关掉通道' }
  }
  return {
    配置: {
      enabled: true,
      appId,
      appSecret,
      allowFrom: 名单,
      daluoBaseUrl: 文本(原.daluoBaseUrl) || 'http://127.0.0.1:3000',
      daluoToken: 文本(原.daluoToken),
    },
  }
}
