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

/** 单条消息的 **HTTP 请求体**上限（字节）。留余量给平台真实 150 KB 上限。 */
export const 单条上限字节 = 149_000

const 编码 = new TextEncoder()

/** 按 UTF-8 字节边界切片（不切坏多字节字符）。空串 ⇒ 空数组。 */
export function 切片(text: string, receiveId = ''): string[] {
  if (text === '') return []
  const 片: string[] = []
  let 当前 = ''
  const 请求体字节 = (段: string): number =>
    编码.encode(JSON.stringify({ receive_id: receiveId, msg_type: 'text', content: JSON.stringify({ text: 段 }) })).length
  const 空包裹字节 = 请求体字节('')
  let 当前字节 = 空包裹字节
  const 推段 = (): void => {
    if (当前 === '') return
    const 实际字节 = 请求体字节(当前)
    if (实际字节 > 单条上限字节) {
      throw new 飞书发送错误(
        `分段请求体超长（${String(实际字节)} 字节 > 单条上限 ${String(单条上限字节)} 字节），拒绝发送`,
      )
    }
    片.push(当前)
    当前 = ''
    当前字节 = 空包裹字节
  }
  for (const 字 of 字形簇(text)) {
    // 上限按**序列化后**的字节算：真正发出去的是 `JSON.stringify({text})`，转义密集的文本会更长
    const 单簇请求体字节 = 请求体字节(字)
    const 字节 = 单簇请求体字节 - 空包裹字节
    /**
     * 单个字形簇本身已超限 ⇒ 不能再按 grapheme 安全切（切开会破坏组合音标 / ZWJ emoji），
     * 也不能硬发超大请求。显式失败，且发生在取 token / 发请求之前。
     */
    if (单簇请求体字节 > 单条上限字节) {
      throw new 飞书发送错误(
        `单个字形簇超长（请求体多 ${String(字节)} 字节 > 单条上限 ${String(单条上限字节)} 字节），无法安全切分，拒绝发送`,
      )
    }
    if (当前字节 + 字节 > 单条上限字节 && 当前 !== '') 推段()
    当前 += 字
    当前字节 += 字节
  }
  推段()
  return 片
}

/** 按**字形簇**切（ZWJ emoji / 肤色修饰 / 组合音标不能被切在中间）。没有 Segmenter 时退回码点。 */
function 字形簇(text: string): Iterable<string> {
  const 分段器 = (Intl as unknown as {
    Segmenter?: new (locale?: string, options?: { granularity: 'grapheme' }) => { segment(input: string): Iterable<{ segment: string }> }
  }).Segmenter
  if (分段器 === undefined) return text
  return [...new 分段器('zh', { granularity: 'grapheme' }).segment(text)].map((x) => x.segment)
}

export interface 发送器选项 {
  readonly appId: string
  readonly appSecret: string
  /** 开放平台基址（私有化/测试环境可换）。 */
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly 现在?: () => number
  /** 分片之间的间隔（毫秒；同群机器人共享 5 QPS，缺省 250ms 给平台留余量）。 */
  readonly 段间隔Ms?: number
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
  const 段间隔Ms = 选项.段间隔Ms ?? 250
  let token: string | undefined
  let 过期at = 0
  /** 单飞：缓存未命中时，所有并发发送共享同一次 token 刷新（GitHub #152）。 */
  let 取token中: Promise<string> | undefined

  const 取token = async (): Promise<string> => {
    if (token !== undefined && 现在() < 过期at) return token
    if (取token中 !== undefined) return 取token中
    const 刷新 = (async (): Promise<string> => {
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
      // `expire` 单位按秒（未在官方页取源）；<120 秒时不再外推，宁可早取一次
      过期at = 现在() + Math.max(0, (体.expire ?? 7200) - 60) * 1000
      return token
    })()
    取token中 = 刷新
    try {
      return await 刷新
    } finally {
      if (取token中 === 刷新) 取token中 = undefined
    }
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
      if ((体.code === 99991663 || 体.code === 99991661) && token === 凭据) {
        // 只有当前缓存仍是**这条消息实际用的 token** 才清；旧 token 的迟到失败不能清掉新 token
        token = undefined
        过期at = 0
      }
      throw new 飞书发送错误(`发消息失败：code=${String(体.code ?? res.status)} ${体.msg ?? ''}`.trim())
    }
  }

  return {
    async send(to) {
      const 片 = 切片(to.text, to.conversationId)
      if (片.length === 0) throw new 飞书发送错误('要发送的文本是空的（空串不该发出去）')
      let 已发 = 0
      try {
        for (const 段 of 片) {
          if (已发 > 0 && 段间隔Ms > 0) await new Promise((r) => setTimeout(r, 段间隔Ms))
          await 发一条(to.conversationId, 段)
          已发++
        }
      } catch (error) {
        // 半截消息要说清：用户看到的前 N 段是真的发出去了
        if (已发 > 0) {
          throw new 飞书发送错误(
            `长消息分片发送失败（已发出 ${String(已发)}/${String(片.length)} 段）：${error instanceof Error ? error.message : String(error)}`,
          )
        }
        throw error
      }
    },
  }
}
