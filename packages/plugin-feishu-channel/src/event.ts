/**
 * 飞书事件 → `ChannelInbound` 的**纯映射**（`spec/im-channels.md` 首片）。
 *
 * 字段来源见 spec 的「平台事实取源」表。**@ 提案不在首片**：`mentions[]` 的「是否 @ 到我」没有可靠证据
 * （第三方转载只写了 `mentions[].key`），所以首片接**白名单用户在已绑定会话里的所有文本消息**，
 * 由 `allowFrom` 兜住谁能触发——不假装做了 @ 过滤。
 */
import type { ChannelInbound } from '@daluo/channel'

export interface 转换结果 {
  readonly inbound?: ChannelInbound
  /** v2 信封的 `header.event_id`（去重键）；缺了就 undefined（契约语义：不去重，如实记）。 */
  readonly eventId?: string
  /** 没转成时说明原因——调用方必须记日志，不许静默吞。 */
  readonly 忽略原因?: string
}

const 记录 = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const 文本 = (v: unknown): string => (typeof v === 'string' ? v : '')

/** 事件时间戳（毫秒，字符串）→ ISO；解析不出就用调用方给的时钟。 */
const 时间 = (v: unknown, 现在: () => number): string => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : Number.NaN
  return new Date(Number.isFinite(n) && n > 0 ? n : 现在()).toISOString()
}

/** 去掉飞书文本里的 `<at ...>名字</at>` 包裹（只剥标签，保留被 @ 的名字可读）。 */
export const 去at标签 = (text: string): string => text.replace(/<\/?at[^>]*>/g, '').trim()

/** `chat_type` → 契约的两种会话类型；`topic_group` 也算群（首片不区分话题）。 */
const 会话类型 = (chatType: string): ChannelInbound['conversationType'] | undefined => {
  if (chatType === 'p2p') return 'direct'
  if (chatType === 'group' || chatType === 'topic_group') return 'group'
  return undefined
}

/**
 * 只处理两件事：`schema=2.0` 的 `im.message.receive_v1` 文本消息。
 * 其余（非文本/非消息事件/字段缺失）返回 `忽略原因`，由调用方决定记日志还是丢弃。
 */
export function 转ChannelInbound(raw: unknown, 现在: () => number = Date.now): 转换结果 {
  const 信封 = 记录(raw)
  const header = 记录(信封.header)
  const eventId = 文本(header.event_id)
  if (文本(信封.schema) !== '2.0') return { 忽略原因: '不是 v2 事件（schema !== "2.0"）' }
  if (文本(header.event_type) !== 'im.message.receive_v1') {
    return { 忽略原因: `不是接收消息事件（event_type=${文本(header.event_type) || '缺失'}）` }
  }
  const event = 记录(信封.event)
  const message = 记录(event.message)
  const chatId = 文本(message.chat_id)
  if (chatId === '') return { 忽略原因: '缺 chat_id' }
  const chatType = 会话类型(文本(message.chat_type))
  if (chatType === undefined) return { 忽略原因: `不支持的 chat_type=${文本(message.chat_type) || '缺失'}` }
  if (文本(message.message_type) !== 'text') {
    return { 忽略原因: `首片只接文本消息（message_type=${文本(message.message_type) || '缺失'}）` }
  }
  let 内容: Record<string, unknown>
  try {
    内容 = 记录(JSON.parse(文本(message.content) || '{}') as unknown)
  } catch {
    return { 忽略原因: 'content 不是合法 JSON' }
  }
  const text = 去at标签(文本(内容.text))
  if (text === '') return { 忽略原因: '文本为空' }
  /**
   * 发送者位置**未完全核实**：飞书 v2 里在 `event.sender.sender_id`，但第三方转载的「接收消息」
   * 字段表只列了 `message`。两处都认；都没有 ⇒ 拒绝（拿不到人就没法走白名单，不能"默认放行"）。
   */
  const senderRecord = 记录(记录(event.sender).sender_id)
  const senderId = 文本(senderRecord.open_id) || 文本(senderRecord.user_id) || 文本(记录(message.sender_id).open_id)
  if (senderId === '') return { 忽略原因: '缺发送者 id（open_id/user_id 都没取到——字段位置未核实）' }

  return {
    eventId: eventId === '' ? undefined : eventId,
    inbound: {
      channel: 'feishu',
      conversationId: chatId,
      conversationType: chatType,
      senderId,
      // 契约：平台消息 id 有就用于去重。v2 的去重键是 header.event_id；没有就退回 message_id。
      ...(eventId !== '' ? { messageId: eventId } : 文本(message.message_id) !== '' ? { messageId: 文本(message.message_id) } : {}),
      text,
      receivedAt: 时间(header.create_time, 现在),
    },
  }
}
