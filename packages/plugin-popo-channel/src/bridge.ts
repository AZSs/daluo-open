/**
 * POPO 入站消息 → 大罗 `/chat` 跑一轮 → 回复发回 POPO（切片 2 的桥）。
 *
 * 职责边界（刻意很窄）：
 * - **收**：从 POPO 事件里取「哪个会话、谁发的、说了什么」；
 * - **跑**：交给 `daluo-client`（HTTP，进程外桥；理由见 `spec/dsh-plugin-adaptation.md` 决策 4）；
 * - **回**：把 `reply` 发回**原会话**（receiver = eventData.sessionId，与 dsh 版一致）；
 * - **记**：POPO 会话 ↔ 大罗 `logFile` 的映射落状态文件（重启后续跑同一会话）。
 *
 * 不做（后续切片）：会话指令（/new /model /history …）、审批转发、图片/文件消息、访问控制。
 * 切片 2 收到非文本消息会**如实回一句**「暂时只处理文本」，不静默丢弃。
 */
import type { ChatTurnResult } from './daluo-client.ts'
import { 安全日志, type PopoLogger } from './logger.ts'
import type { PopoEvent } from './popo-crypto.ts'
import { chatKeyOf, type ChatStateStore } from './state.ts'

/** POPO 只在两类事件里把消息推给机器人（与 dsh 版 `SUPPORTED_EVENTS` 同集）。 */
export const SUPPORTED_EVENTS = new Set(['IM_P2P_TO_ROBOT_MSG', 'IM_CHAT_TO_ROBOT_AT_MSG'])

/** 会话类型：1 = 私聊，3 = 群（与 dsh 版同值）。 */
export const SESSION_TYPE_P2P = 1
export const SESSION_TYPE_TEAM = 3

/** 文本消息的 msgType（其余类型切片 2 不支持）。 */
const MSG_TYPE_TEXT = 1

/** 非文本消息的如实回执。 */
export const UNSUPPORTED_MESSAGE_REPLY = '暂时只处理文本消息：请把需求直接打成文字发给我。'
/** 本轮没有文字输出时的如实回执。 */
export const EMPTY_REPLY_TEXT = '（这一轮没有文字回复：模型只调用了工具，或本轮被中断）'

/** 解析出的入站消息。 */
export interface InboundMessage {
  eventType: string
  chatId: string
  sessionType: number
  sender: string
  msgType: number
  text: string
}

/** 把 POPO 事件解析成入站消息；不支持的 eventType / 空会话 / 空文本回 null。 */
export function extractInbound(event: PopoEvent, logger?: PopoLogger): InboundMessage | null {
  if (!SUPPORTED_EVENTS.has(event.eventType)) {
    安全日志(logger, 'debug', `忽略事件 ${event.eventType || '(空)'}`)
    return null
  }
  const data = event.eventData
  const chatId = String(data.sessionId ?? '')
  if (chatId === '') {
    安全日志(logger, 'warn', '事件缺 sessionId，无法定位会话')
    return null
  }
  const 默认类型 = event.eventType.includes('P2P') ? SESSION_TYPE_P2P : SESSION_TYPE_TEAM
  const sessionType = Number(data.sessionType ?? 默认类型)
  const sender = String(data.from ?? '')
  const msgType = Number(data.msgType ?? data.messageType ?? MSG_TYPE_TEXT)
  const text = 取文本(data).trim()
  if (text === '') return null
  return { eventType: event.eventType, chatId, sessionType, sender, msgType, text }
}

/** 从事件数据里取纯文本：字符串字段优先；富文本数组拼 `text/content` 片段。 */
function 取文本(data: Record<string, unknown>): string {
  for (const key of ['notify', 'content', 'text']) {
    const raw = data[key]
    if (typeof raw === 'string') return raw
    if (Array.isArray(raw)) {
      const 段 = raw
        .map((item) => {
          if (typeof item === 'string') return item
          if (typeof item === 'object' && item !== null) {
            const record = item as Record<string, unknown>
            return typeof record.text === 'string' ? record.text : typeof record.content === 'string' ? record.content : ''
          }
          return ''
        })
        .join('')
      if (段 !== '') return 段
    }
  }
  return ''
}

export interface BridgeDeps {
  chat: (prompt: string, logFile?: string) => Promise<ChatTurnResult>
  sendText: (input: { receiver: string; content: string }) => Promise<void>
  state: ChatStateStore
  logger?: PopoLogger
  /** 时间源（判据注入；状态文件里的 lastUsed 用）。 */
  now?: () => Date
}

/**
 * 桥本体：每条入站消息独立处理；**同一会话串行**（两条消息不会同时跑两个回合），
 * 不同会话可并行（一个长任务不该堵住另一个 POPO 会话）。
 */
export class PopoBridge {
  private readonly deps: BridgeDeps
  private readonly queues = new Map<string, Promise<void>>()
  private lastError = ''

  constructor(deps: BridgeDeps) {
    this.deps = deps
  }

  /** 当前桥的错误（最近一次；状态面用）。 */
  get error(): string {
    return this.lastError
  }

  /** 处理一条事件。返回的 Promise 在**这条消息**处理完后 resolve（判据要等它）。 */
  handleEvent(event: PopoEvent): Promise<void> {
    const inbound = extractInbound(event, this.deps.logger)
    if (inbound === null) return Promise.resolve()
    const key = chatKeyOf(inbound.sessionType, inbound.chatId)
    const previous = this.queues.get(key) ?? Promise.resolve()
    const run = previous
      .then(() => this.process(inbound))
      .catch((error: unknown) => {
        this.lastError = error instanceof Error ? error.message : String(error)
        安全日志(this.deps.logger, 'warn', `处理 POPO 消息失败：${this.lastError}`)
      })
    this.queues.set(key, run.then(() => undefined, () => undefined))
    return run
  }

  private async process(inbound: InboundMessage): Promise<void> {
    const key = chatKeyOf(inbound.sessionType, inbound.chatId)
    const binding = this.deps.state.get(key)
    if (inbound.msgType !== MSG_TYPE_TEXT) {
      await this.reply(inbound.chatId, UNSUPPORTED_MESSAGE_REPLY)
      return
    }
    let result: ChatTurnResult
    try {
      result = await this.deps.chat(inbound.text, binding?.logFile)
      this.lastError = ''
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.lastError = message
      await this.reply(inbound.chatId, `⚠️ 处理失败：${message}`)
      return
    }
    await this.deps.state.put(key, {
      chatId: inbound.chatId,
      sessionType: inbound.sessionType,
      logFile: result.logFile,
      lastUsed: (this.deps.now ?? (() => new Date()))().toISOString(),
      ...(inbound.sender === '' ? {} : { sender: inbound.sender }),
    })
    const reply = result.reply.trim() === '' ? EMPTY_REPLY_TEXT : result.reply.trim()
    await this.reply(inbound.chatId, reply)
  }

  private async reply(receiver: string, content: string): Promise<void> {
    try {
      await this.deps.sendText({ receiver, content })
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      安全日志(this.deps.logger, 'warn', `回复 POPO 失败：${this.lastError}`)
    }
  }
}
