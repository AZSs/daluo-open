/**
 * 飞书发送面（`L-01` 首片）：租户 token 缓存 + `POST /open-apis/im/v1/messages`。
 *
 * 为什么不用 SDK 发：发送只有两个 HTTP 端点（换 token / 发消息），用裸 `fetch` 可以**完全注入**地测，
 * 也把 SDK 的用面压到只剩长连接。token 缓存与刷新按 spec 的「token 缓存归我们」。
 *
 * 长度：text 请求体上限按 150 KB（第三方转载，未在官方页确认；超限错误码 230025）。
 * 超长不报错而是**按 UTF-8 字节切成多条**——截断会把话说一半吞掉，比多发一条更坏。
 */
import type { ChannelAdapter } from '@daluo/channel'

/** 单条消息的 text 内容上限（字节）。留 1KB 余量给 `{"text":…}` 的包裹。 */
export const 单条上限字节 = 149_000

const 编码 = new TextEncoder()

/** 按 UTF-8 字节边界切片（不切坏多字节字符）。空串 ⇒ 空数组。 */
export function 切片(text: string): string[] {
  if (text === '') return []
  const 片: string[] = []
  let 当前 = ''
  let 当前字节 = 0
  for (const 字 of text) {
    const 字节 = 编码.encode(字).length
    if (当前字节 + 字节 > 单条上限字节 && 当前 !== '') {
      片.push(当前)
      当前 = ''
      当前字节 = 0
    }
    当前 += 字
    当前字节 += 字节
  }
  if (当前 !== '') 片.push(当前)
  return 片
}

export interface 发送器选项 {
  readonly appId: string
  readonly appSecret: string
  /** 开放平台基址（私有化/测试环境可换）。 */
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly 现在?: () => number
}

export class 飞书发送错误 extends Error {
  constructor(message: string) {
    super(message)
    this.name = '飞书发送错误'
  }
}

export type 发送器 = Pick<ChannelAdapter, 'send'>

/**
 * 创建发送器。token 懒取、按 `expire` 提前 60 秒过期；刷新失败不缓存（下次重试）。
 */
export function 创建飞书发送器(选项: 发送器选项): 发送器 {
  const base = (选项.baseUrl ?? 'https://open.feishu.cn').replace(/\/+$/, '')
  const fetchImpl = 选项.fetchImpl ?? fetch
  const 现在 = 选项.现在 ?? Date.now
  let token: string | undefined
  let 过期at = 0

  const 取token = async (): Promise<string> => {
    if (token !== undefined && 现在() < 过期at) return token
    const res = await fetchImpl(`${base}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: 选项.appId, app_secret: 选项.appSecret }),
    })
    const 体 = (await res.json().catch(() => ({}))) as { code?: number; msg?: string; tenant_access_token?: string; expire?: number }
    if (!res.ok || 体.code !== 0 || typeof 体.tenant_access_token !== 'string' || 体.tenant_access_token === '') {
      throw new 飞书发送错误(`换 tenant_access_token 失败：code=${String(体.code ?? res.status)} ${体.msg ?? ''}`.trim())
    }
    token = 体.tenant_access_token
    过期at = 现在() + Math.max(60, (体.expire ?? 7200) - 60) * 1000
    return token
  }

  const 发一条 = async (conversationId: string, text: string): Promise<void> => {
    const 凭据 = await 取token()
    const res = await fetchImpl(`${base}/open-apis/im/v1/messages?receive_id_type=chat_id`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${凭据}` },
      body: JSON.stringify({ receive_id: conversationId, msg_type: 'text', content: JSON.stringify({ text }) }),
    })
    const 体 = (await res.json().catch(() => ({}))) as { code?: number; msg?: string }
    if (!res.ok || 体.code !== 0) {
      // token 失效 ⇒ 丢掉缓存让下次重取（不在这里重试：重试会重复发消息）
      if (体.code === 99991663 || 体.code === 99991661) {
        token = undefined
        过期at = 0
      }
      throw new 飞书发送错误(`发消息失败：code=${String(体.code ?? res.status)} ${体.msg ?? ''}`.trim())
    }
  }

  return {
    async send(to) {
      const 片 = 切片(to.text)
      if (片.length === 0) throw new 飞书发送错误('要发送的文本是空的（空串不该发出去）')
      for (const 段 of 片) await 发一条(to.conversationId, 段)
    },
  }
}
