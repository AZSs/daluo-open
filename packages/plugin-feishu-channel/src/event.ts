/**
 * 飞书事件 → `ChannelInbound` 的**纯映射**（`spec/im-channels.md` 首片）。
 *
 * ## 关键事实：这里收的是 SDK **拍平后**的 handler 入参
 * `@larksuiteoapi/node-sdk` 的 `EventDispatcher` 在调 handler 之前会把 v2 信封拆开：
 * `{header, event}` 的字段被合并到**顶层**（`event_type` / `event_id` / `create_time` / `sender` / `message`），
 * 原始 webhook 体里的 `schema`、`header`、`event` 三个包裹**都不存在**。
 * 出处：安装版 `@larksuiteoapi/node-sdk` 的 `types/index.d.ts`（`EventHandles['im.message.receive_v1']`）。
 * 第一版按原始信封解析，生产会 100% 忽略每条消息——测试用自己臆造的信封所以全绿。
 *
 * ## 群触发闸（产品防误触发）
 * 群里「白名单用户」跟同事的正常对话不该逐句变成 prompt。缺省 `prefix`（消息以 `大罗` 开头才算），
 * 也支持 `mention`（拿 `mentions[].id` 对 `botOpenId`）与 `all`（显式自担风险）。私聊不设闸。
 */
import type { ChannelInbound } from '@daluo/channel'

import type { 飞书配置, 飞书id类型 } from './config.ts'

export interface 映射选项 {
  readonly allowFromIdType: 飞书id类型
  readonly groupTrigger: 飞书配置['groupTrigger']
  readonly triggerPrefix: string
  readonly botOpenId: string
}

export interface 转换结果 {
  readonly inbound?: ChannelInbound
  /** 事件 id（审计/事件级去重用）；**不是**消息 id。 */
  readonly eventId?: string
  /** 没转成时说明原因——调用方必须记日志，不许静默吞。 */
  readonly 忽略原因?: string
}

const 记录 = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const 文本 = (v: unknown): string => (typeof v === 'string' ? v : '')

/** 时间戳 → ISO：只认 2000–2100 年之间的毫秒值，其余回落到调用方时钟（`toISOString` 越界会抛）。 */
const 时间 = (v: unknown, 现在: () => number): string => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : Number.NaN
  const 下限 = Date.UTC(2000, 0, 1)
  const 上限 = Date.UTC(2100, 0, 1)
  return new Date(Number.isFinite(n) && n >= 下限 && n < 上限 ? n : 现在()).toISOString()
}

/**
 * 从 `post`（富文本）的 content 里抽纯文本：按行拼、`text`/`a` 取 text，`at` 取 `@名字`。
 * 为什么必须支持：飞书在"列表 / 引用 / 带格式"输入时发的是 `post` 而不是 `text`，
 * 只认 `text` 会让用户看到"发了没反应"（2026-11-30 真机复现）。
 */
export function 提取post文本(内容: unknown): string {
  const 体 = 记录(内容)
  const 行们 = Array.isArray(体.content) ? 体.content : []
  let 有文字 = false
  const 行文本 = 行们.map((行) => {
    const 标签们 = Array.isArray(行) ? 行 : []
    return 标签们
      .map((标签) => {
        const t = 记录(标签)
        const tag = 文本(t.tag)
        if (tag === 'at') {
          有文字 = true
          return `@${文本(t.user_name) || 文本(t.user_id) || '某人'}`
        }
        if (tag === 'img') return ''
        const 字 = 文本(t.text)
        if (字.trim() !== '') 有文字 = true
        return 字
      })
      .join('')
  })
  // 只有图、没有字 ⇒ 当空（首片不处理图片；别拿"［图片］"去骗模型）
  if (!有文字) return ''
  const 题目 = 文本(体.title)
  return [题目, ...行文本].filter((x) => x !== '').join('\n').trim()
}

/** 去掉飞书文本里的 `<at ...>名字</at>` 包裹（只剥标签，保留被 @ 的名字可读）。 */
export const 去at标签 = (text: string): string => text.replace(/<\/?at[^>]*>/g, '').trim()

/** `chat_type` → 契约的两种会话类型；`topic` / `topic_group` 都算群（首片不区分话题）。 */
const 会话类型 = (chatType: string): ChannelInbound['conversationType'] | undefined => {
  if (chatType === 'p2p') return 'direct'
  if (chatType === 'group' || chatType === 'topic' || chatType === 'topic_group') return 'group'
  return undefined
}

/** 群触发判定。返回 `{ 放行文本 }` 或 `{ 忽略原因 }`；私聊不设闸。 */
const 过触发闸 = (
  text: string,
  chatType: ChannelInbound['conversationType'],
  mentions: readonly unknown[],
  选项: 映射选项,
): { readonly 文本: string } | { readonly 原因: string } => {
  if (chatType === 'direct') return { 文本: text }
  if (选项.groupTrigger === 'all') return { 文本: text }
  if (选项.groupTrigger === 'prefix') {
    const 前缀 = 选项.triggerPrefix
    if (前缀 !== '' && text.trimStart().startsWith(前缀)) {
      const 余 = text.trimStart().slice(前缀.length).replace(/^[：:，,\s]+/, '')
      return 余 === '' ? { 原因: `群里只有触发词「${前缀}」、没有内容` } : { 文本: 余 }
    }
    return { 原因: `群消息没以触发词「${前缀}」开头（groupTrigger=prefix；私聊不设闸）` }
  }
  // mention：拿 mentions[].id 与 botOpenId 比（SDK 类型里 id 含 open_id/user_id/union_id）
  // 机器人的 id 恒为 open_id（`botOpenId` 的语义就是它）；`allowFromIdType` 只管人，不能拿来查机器人
  const 被提及 = mentions.some((m) => 文本(记录(记录(m).id).open_id) === 选项.botOpenId)
  return 被提及 ? { 文本: text } : { 原因: '群消息没有 @ 到本机器人（groupTrigger=mention）' }
}

/**
 * 只处理 `im.message.receive_v1` 的文本消息；其余返回 `忽略原因`，
 * 由调用方决定记日志还是丢弃（不静默吞）。
 */
export function 转ChannelInbound(raw: unknown, 选项: 映射选项, 现在: () => number = Date.now): 转换结果 {
  const data = 记录(raw)
  const eventType = 文本(data.event_type)
  if (eventType !== 'im.message.receive_v1') {
    return { 忽略原因: `不是接收消息事件（event_type=${eventType || '缺失'}）` }
  }
  const eventId = 文本(data.event_id)
  const message = 记录(data.message)
  const chatId = 文本(message.chat_id)
  if (chatId === '') return { 忽略原因: '缺 chat_id' }
  const chatType = 会话类型(文本(message.chat_type))
  if (chatType === undefined) return { 忽略原因: `不支持的 chat_type=${文本(message.chat_type) || '缺失'}` }
  const 消息类型 = 文本(message.message_type)
  if (消息类型 !== 'text' && 消息类型 !== 'post') {
    return { 忽略原因: `首片只接文本/富文本消息（message_type=${消息类型 || '缺失'}）` }
  }
  let 内容: Record<string, unknown>
  try {
    内容 = 记录(JSON.parse(文本(message.content) || '{}') as unknown)
  } catch {
    return { 忽略原因: 'content 不是合法 JSON' }
  }
  // `text`: {"text": "…"}；`post`: {"title": "", "content": [[{tag,text},…],…]}
  const 原文 = 消息类型 === 'post' ? 提取post文本(内容) : 去at标签(文本(内容.text))
  if (原文 === '') return { 忽略原因: `文本为空（message_type=${消息类型}）` }

  // 白名单 id 口径显式：三种 id 都在时按配置取，取不到就拒（拿不到人就没法授权，不默认放行）
  const senderRecord = 记录(记录(data.sender).sender_id)
  const senderId = 文本(senderRecord[选项.allowFromIdType])
  if (senderId === '') {
    return { 忽略原因: `取不到发送者的 ${选项.allowFromIdType}（allowFromIdType 与实际授权口径不一致？）` }
  }

  const 过闸 = 过触发闸(原文, chatType, Array.isArray(message.mentions) ? message.mentions : [], 选项)
  if ('原因' in 过闸) return { 忽略原因: 过闸.原因 }

  const messageId = 文本(message.message_id)
  return {
    ...(eventId === '' ? {} : { eventId }),
    inbound: {
      channel: 'feishu',
      conversationId: chatId,
      conversationType: chatType,
      senderId,
      // 契约：messageId 是**平台消息 id**（不是事件 id）——去重与后续回查都用它
      ...(messageId === '' ? {} : { messageId }),
      text: 过闸.文本,
      receivedAt: 时间(data.create_time, 现在),
    },
  }
}
