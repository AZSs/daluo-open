/**
 * 飞书渠道配置（`L-01` 首片）。
 *
 * 纪律：缺 `appId`/`appSecret`/`allowFrom` 一律 **fail loud**；`appId` 形态按 SDK 的真实要求校验
 * （SDK 在 `start()` 里只 `logger.error` 后 return，不会 reject —— 形态错了就是"看起来在跑其实没连上"）。
 */
export type 飞书id类型 = 'open_id' | 'user_id' | 'union_id'

/** 群里什么时候算「在跟大罗说话」。`prefix` 是缺省：群里闲聊不该逐句变成 prompt。 */
export type 群触发方式 = 'mention' | 'prefix' | 'all'

import { homedir } from 'node:os'
import { join } from 'node:path'

export interface 飞书配置 {
  readonly enabled: boolean
  readonly appId: string
  readonly appSecret: string
  /** 允许触发 agent 的平台用户 id（口径见 `allowFromIdType`）。 */
  readonly allowFrom: readonly string[]
  /** 白名单 id 的类型——事件里三种 id 都可能存在，口径不显式就会「配了却不生效」。 */
  readonly allowFromIdType: 飞书id类型
  readonly groupTrigger: 群触发方式
  /** `groupTrigger: 'prefix'` 时，群消息要以此开头（会从 prompt 里剥掉）。 */
  readonly triggerPrefix: string
  /** `groupTrigger: 'mention'` 时用于判定「@ 的是我」的机器人 open_id；缺失则该档 fail loud。 */
  readonly botOpenId: string
  readonly daluoBaseUrl: string
  readonly daluoToken: string
}

export type 配置解析 = { readonly 配置: 飞书配置 } | { readonly 错误: string }

const 文本 = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const 记录 = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

/** SDK 的 `WSClient.start()` 只认这个形态（`cli_` + 16 位十六进制），否则只打日志、不连接。 */
const appId形态 = /^cli_[0-9a-fA-F]{16}$/

const id形态: Record<飞书id类型, RegExp> = {
  open_id: /^ou_[A-Za-z0-9_-]+$/,
  union_id: /^on_[A-Za-z0-9_-]+$/,
  // `user_id` 不是 open_id/union_id：不排除前缀的话 `ou_xxx` 会被当成合法 user_id（配了却不生效）
  user_id: /^(?!ou_|on_)[A-Za-z0-9_-]{1,64}$/,
}

const 是id类型 = (v: string): v is 飞书id类型 => v === 'open_id' || v === 'user_id' || v === 'union_id'
const 是触发方式 = (v: string): v is 群触发方式 => v === 'mention' || v === 'prefix' || v === 'all'

/**
 * 解析插件 `config`。`enabled:false` 时不校验其它字段（关掉的通道不该因为缺凭证拦住启动）；
 * 开启时每个必填项单独报错并**点名是哪个字段**。
 */
export function 解析飞书配置(raw: unknown): 配置解析 {
  const 原 = 记录(raw)
  // `"false"` 这种字符串不能被当成「开着」（否则用户以为关了、通道其实在建连）
  if ('enabled' in 原 && typeof 原.enabled !== 'boolean') {
    return { 错误: `enabled 只能是布尔（收到 ${JSON.stringify(原.enabled)}）` }
  }
  const enabled = 原.enabled !== false
  if (!enabled) {
    return {
      配置: {
        enabled: false,
        appId: '',
        appSecret: '',
        allowFrom: [],
        allowFromIdType: 'open_id',
        groupTrigger: 'prefix',
        triggerPrefix: '大罗',
        botOpenId: '',
        daluoBaseUrl: '',
        daluoToken: '',
      },
    }
  }
  const appId = 文本(原.appId)
  if (appId === '') return { 错误: '飞书通道已开启但缺 appId（开发者后台 → 凭证与基础信息）' }
  if (!appId形态.test(appId)) {
    return { 错误: `appId 形态不对（应为 cli_ + 16 位十六进制，收到 ${JSON.stringify(appId)}）——SDK 这种值只打日志、不会建连` }
  }
  const appSecret = 文本(原.appSecret)
  if (appSecret === '') return { 错误: '飞书通道已开启但缺 appSecret' }
  if (!Array.isArray(原.allowFrom)) {
    return { 错误: '飞书通道已开启但缺 allowFrom（至少一个平台用户 id；空列表等于谁都进不来）' }
  }
  const 名单 = [...new Set(原.allowFrom.map(文本).filter((id) => id !== ''))]
  if (名单.length === 0) {
    return { 错误: '飞书通道的 allowFrom 是空的——空名单等于谁都进不来，要么填人要么关掉通道' }
  }
  const id类型原文 = 文本(原.allowFromIdType) || 'open_id'
  if (!是id类型(id类型原文)) {
    return { 错误: `allowFromIdType 只能是 open_id / user_id / union_id（收到 ${JSON.stringify(id类型原文)}）` }
  }
  // 口径错了会「配了却不生效」，所以要在这里挡住：id 形态与声明类型必须一致
  for (const id of 名单) {
    if (!id形态[id类型原文].test(id)) {
      return { 错误: `allowFrom 里的 ${JSON.stringify(id)} 不像 ${id类型原文}——口径不一致会导致消息永远匹配不上（不报错、只表现为"bot 没反应"）` }
    }
  }
  const 触发原文 = 文本(原.groupTrigger) || 'prefix'
  if (!是触发方式(触发原文)) {
    return { 错误: `groupTrigger 只能是 mention / prefix / all（收到 ${JSON.stringify(触发原文)}）` }
  }
  const triggerPrefix = 文本(原.triggerPrefix) || '大罗'
  const botOpenId = 文本(原.botOpenId)
  if (触发原文 === 'mention' && botOpenId === '') {
    return { 错误: 'groupTrigger=mention 需要 botOpenId（否则无法判定 @ 的是不是本机器人）' }
  }
  return {
    配置: {
      enabled: true,
      appId,
      appSecret,
      allowFrom: 名单,
      allowFromIdType: id类型原文,
      groupTrigger: 触发原文,
      triggerPrefix,
      botOpenId,
      daluoBaseUrl: 文本(原.daluoBaseUrl) || 'http://127.0.0.1:3000',
      daluoToken: 文本(原.daluoToken),
    },
  }
}

/**
 * 用户级配置目录（`XDG_CONFIG_HOME` 优先，否则 `~/.config`，再加 `daluo`；参数化便于判据注入）。
 * 与 POPO 的 `defaultConfigDir` **同口径**：绑定写这里，不写 `.daluo/`（避免同群不同 cwd 变两个会话）。
 */
export function defaultConfigDir(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  const xdg = env.XDG_CONFIG_HOME
  return join(xdg !== undefined && xdg.trim() !== '' ? xdg : join(home, '.config'), 'daluo')
}
