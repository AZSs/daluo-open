/**
 * POPO 入站消息 → 大罗 `/chat` 跑一轮 → 回复发回 POPO（切片 2 的桥），切片 3 加了两件事：
 *
 * 1. **会话指令**：`/help` `/new` `/stop` `/status`——只在**认识的命令**上生效（绝对路径 `/Users/…`
 *    不会被当命令，这是 dsh 版踩过的坑）。命令不进串行队列：`/stop` 必须能在回合跑着的时候执行。
 * 2. **审批/提问转发**：回合跑着时若出现 `ask/requested` 事件（经 `/events` SSE 看到），把问题推到
 *    POPO；用户下一条消息先当**应答**处理（`/answer`），回合才会继续。应答同样不进串行队列——
 *    否则会死锁（原回合在等应答，应答又在等原回合占着的队列）。
 *
 * 职责边界（仍刻意很窄）：不做 webhook、图片/文件、访问控制、通知合并；这些在后续切片。
 */
import { createHash } from 'node:crypto'

import type { ChatTurnResult } from './daluo-client.ts'
import { 安全日志, type PopoLogger } from './logger.ts'
import type { PopoEvent } from './popo-crypto.ts'
import { chatKeyOf, type ChatStateStore } from './state.ts'

/** POPO 只在两类事件里把消息推给机器人（与 dsh 版 `SUPPORTED_EVENTS` 同集）。 */
export const SUPPORTED_EVENTS = new Set(['IM_P2P_TO_ROBOT_MSG', 'IM_CHAT_TO_ROBOT_AT_MSG'])

/** 会话类型：1 = 私聊，3 = 群（与 dsh 版同值）。 */
export const SESSION_TYPE_P2P = 1
export const SESSION_TYPE_TEAM = 3

/** 文本消息的 msgType（其余类型切片 2 起如实回执）。 */
const MSG_TYPE_TEXT = 1

export const UNSUPPORTED_MESSAGE_REPLY = '暂时只处理文本消息：请把需求直接打成文字发给我。'
export const EMPTY_REPLY_TEXT = '（这一轮没有文字回复：模型只调用了工具，或本轮被中断）'

/** 认识的命令（只认这些：斜杠后面跟路径不该被当命令）。 */
export const KNOWN_COMMANDS = ['/help', '/new', '/stop', '/status'] as const
export type CommandName = (typeof KNOWN_COMMANDS)[number]

/** 解析出的入站消息。 */
export interface InboundMessage {
  eventType: string
  chatId: string
  sessionType: number
  sender: string
  msgType: number
  text: string
}

/** 发回 `/answer` 的应答（形状与 `packages/server/src/ask-routes.ts` 一致）。 */
export interface AskAnswerPayload {
  optionId?: string
  allow?: boolean
  answer?: string
  selected?: string[]
}

/** 一条待应答的审批/提问（从 `ask/requested` 事件解析）。 */
export interface PendingAsk {
  session: string
  chatId: string
  id: string
  kind: 'permission' | 'question'
  question: string
  /** 候选文案（permission 的按钮 label 或 question 的 options label）。 */
  options: string[]
  /** permission 专用：与 `options` 同序的 optionId。 */
  optionIds: string[]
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

/** 只认列表里的命令（`/Users/x` 这种路径不是命令）。 */
export function parseCommand(text: string): CommandName | null {
  const first = text.trim().split(/\s+/)[0]?.toLowerCase() ?? ''
  return (KNOWN_COMMANDS as readonly string[]).includes(first) ? (first as CommandName) : null
}

/** 新 POPO 会话的大罗会话文件名（先起名再跑：这样回合刚开始就能订阅事件流，看到中途的审批）。 */
export function newSessionName(chatKey: string, now: number = Date.now()): string {
  const hash = createHash('sha1').update(chatKey).digest('hex').slice(0, 8)
  return `s-popo-${hash}-${String(now)}.jsonl`
}

/** 从 `ask/requested` 事件解析待应答项；不是 ask 事件回 null。 */
export function parseAsk(event: Record<string, unknown>): Omit<PendingAsk, 'session' | 'chatId'> | null {
  if (event.type !== 'ask/requested') return null
  const id = typeof event.id === 'string' ? event.id : ''
  if (id === '') return null
  const kind = event.kind === 'question' ? 'question' : 'permission'
  const question = typeof event.question === 'string' && event.question !== '' ? event.question : '（这条确认没有给出问题文本）'
  const options: string[] = []
  const optionIds: string[] = []
  if (kind === 'permission' && Array.isArray(event.permissionOptions)) {
    for (const raw of event.permissionOptions) {
      if (typeof raw !== 'object' || raw === null) continue
      const record = raw as Record<string, unknown>
      options.push(typeof record.label === 'string' ? record.label : String(record.optionId ?? ''))
      optionIds.push(typeof record.optionId === 'string' ? record.optionId : '')
    }
  } else if (Array.isArray(event.options)) {
    for (const raw of event.options) {
      if (typeof raw !== 'object' || raw === null) continue
      const label = (raw as Record<string, unknown>).label
      if (typeof label === 'string') options.push(label)
    }
  }
  return { id, kind, question, options, optionIds }
}

/** 推给 POPO 的那条确认消息（问题 + 编号选项 + 怎么回）。 */
export function formatAskPrompt(ask: PendingAsk): string {
  const lines = [ask.kind === 'permission' ? '【需要你确认】' : '【在问你】', ask.question]
  if (ask.options.length > 0) {
    lines.push('')
    for (const [index, label] of ask.options.entries()) lines.push(`${String(index + 1)}) ${label}`)
  }
  lines.push('', ask.kind === 'permission' ? '回复编号；或直接回「允许 / 拒绝」。' : '回复编号；或直接输入答案。')
  return lines.join('\n')
}

/** 把 POPO 里的一条回复翻成 `/answer` 载荷；翻不出来回 undefined（桥会提示用户重说）。 */
export function pickAskAnswer(ask: PendingAsk, text: string): AskAnswerPayload | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const 序号 = /^(\d+)$/.exec(trimmed)
  if (序号 !== null && ask.options.length > 0) {
    const index = Number(序号[1]) - 1
    if (index < 0 || index >= ask.options.length) return undefined
    const label = ask.options[index] ?? ''
    const optionId = ask.optionIds[index]
    if (ask.kind === 'permission') return optionId === undefined || optionId === '' ? { allow: true } : { optionId }
    return { answer: label, selected: [label] }
  }
  if (ask.kind === 'permission') {
    if (/^(允许|同意|批准|yes|y|ok)$/i.test(trimmed)) {
      const once = ask.optionIds.indexOf('allow-once')
      const session = ask.optionIds.indexOf('allow-session')
      if (once >= 0) return { optionId: ask.optionIds[once] }
      if (session >= 0) return { optionId: ask.optionIds[session] }
      return { allow: true }
    }
    if (/^(拒绝|不允许|拒绝授权|no|n|取消)$/i.test(trimmed)) {
      const deny = ask.optionIds.indexOf('deny')
      return deny >= 0 ? { optionId: ask.optionIds[deny] } : { allow: false }
    }
    return undefined
  }
  if (ask.options.includes(trimmed)) return { answer: trimmed, selected: [trimmed] }
  return { answer: trimmed }
}

export interface BridgeDeps {
  chat: (prompt: string, logFile?: string) => Promise<ChatTurnResult>
  sendText: (input: { receiver: string; content: string }) => Promise<void>
  state: ChatStateStore
  /** 中断会话（`POST /interrupt`）；没在跑时抛带原因的错误。 */
  interrupt: (session: string) => Promise<void>
  /** 应答一条审批/提问（`POST /answer`）。 */
  answer: (session: string, id: string, payload: AskAnswerPayload) => Promise<void>
  /** 订阅会话事件（`GET /events`）；返回 stop。缺省不订阅（审批就转发不了，但普通问答仍可用）。 */
  watch?: (session: string, onEvent: (event: Record<string, unknown>) => void) => () => void
  logger?: PopoLogger
  now?: () => Date
}

/**
 * 桥本体：普通消息**同一会话串行**（两条消息不会同时跑两个回合）、不同会话可并行；
 * 命令与应答**不进队列**（否则 `/stop` 与审批应答会被自己排队的回合卡死）。
 */
export class PopoBridge {
  private readonly deps: BridgeDeps
  private readonly queues = new Map<string, Promise<void>>()
  private readonly locks = new Map<string, boolean>()
  private readonly pending = new Map<string, PendingAsk>()
  /** /new 的代际：旧回合迟到完成时不得把已清掉的绑定写回来（GitHub #150）。 */
  private readonly generations = new Map<string, number>()
  /** /new 已递增代际、但 remove 还在落盘：新消息暂时忽略旧内存绑定。 */
  private readonly cleared = new Set<string>()
  private readonly watchers = new Map<string, () => void>()
  /** 业务已应答、但回执没送达：重投只重发回执，不能再答一次，也不能把 pending 清掉。 */
  private readonly answerAcks = new Map<string, { key: string; askId: string; content: string }>()
  private readonly answering = new Set<string>()
  /** 命令副作用已成功、但回执没送达：按 messageId 重投只重发回执，不重复副作用。 */
  private readonly commandAcks = new Map<string, { key: string; command: CommandName; content: string }>()
  /** 普通回合已跑完、但回复没送达：按 messageId 重投只补发，不重跑模型/工具。 */
  private readonly chatAcks = new Map<string, { key: string; messages: string[]; next: number }>()
  private lastError = ''

  constructor(deps: BridgeDeps) {
    this.deps = deps
  }

  get error(): string {
    return this.lastError
  }

  /** 当前待应答的审批数（状态面/判据用）。 */
  get pendingCount(): number {
    return this.pending.size
  }

  /** 处理一条事件。返回的 Promise 在**这条消息**处理完后 resolve（判据要等它）。 */
  handleEvent(event: PopoEvent, meta?: { messageId?: string }): Promise<void> {
    const inbound = extractInbound(event, this.deps.logger)
    if (inbound === null) return Promise.resolve()
    const key = chatKeyOf(inbound.sessionType, inbound.chatId)
    // messageId 是平台重投的稳定身份；没有它时退回“同会话同文本”，至少不会把不同文本吞掉。
    const opKey = meta?.messageId ?? `${String(inbound.sessionType)}:${inbound.chatId}:${inbound.text}`
    const command = parseCommand(inbound.text)
    if (command !== null) return this.runCommand(inbound, command, key, opKey)
    // answer 的“成功/失败提示”待补发也要先于 pending：否则 pending 没了会被当新消息跑 chat。
    if (this.answerAcks.has(opKey)) return this.retryAnswerAck(inbound, key, opKey)
    // 同一 messageId 的普通消息在补发状态里：绝不能先被 pending 当成“回答提问”。
    const pending = this.chatAcks.has(opKey) ? undefined : this.pending.get(key)
    const 待回执 = pending !== undefined && [...this.answerAcks.values()].some((ack) => ack.key === key && ack.askId === pending.id)
    // answer 正在处理/待补回执时，新 messageId 的普通消息不是“答案”：不能 POST /answer，也不能丢；
    // 让它排到本轮之后。同一 messageId 的 answer 重投已在上面被 answerAcks 截住。
    if (待回执 && !this.answering.has(key)) this.pending.delete(key)
    if (pending !== undefined && !待回执 && !this.answering.has(key)) return this.answerAsk(inbound, pending, key, opKey)

    const previous = this.queues.get(key) ?? Promise.resolve()
    const run = previous.then(() => this.process(inbound, opKey))
    // 这次失败必须让调用方看见（长连接据此释放 messageId，平台 at-least-once 才会重投）；
    // 但队列本身要继续可用：用 settled 做下一次的 previous。
    const settled = run.catch((error: unknown) => {
      this.lastError = error instanceof Error ? error.message : String(error)
      安全日志(this.deps.logger, 'warn', `处理 POPO 消息失败：${this.lastError}`)
    })
    this.queues.set(key, settled)
    return run
  }

  private async process(inbound: InboundMessage, opKey: string): Promise<void> {
    if (inbound.msgType !== MSG_TYPE_TEXT) {
      await this.reply(inbound.chatId, UNSUPPORTED_MESSAGE_REPLY)
      return
    }
    const key = chatKeyOf(inbound.sessionType, inbound.chatId)
    // 平台重投同一 messageId：上次模型已跑完、只是回复没送达 ⇒ 只补发，不能再跑一轮副作用。
    const ack = this.chatAcks.get(opKey)
    if (ack !== undefined) {
      while (ack.next < ack.messages.length) {
        await this.reply(inbound.chatId, ack.messages[ack.next]!)
        ack.next += 1
      }
      this.chatAcks.delete(opKey)
      this.lastError = ''
      return
    }
    const generation = this.generations.get(key) ?? 0
    const binding = this.cleared.has(key) ? undefined : this.deps.state.get(key)
    const session = binding?.logFile ?? newSessionName(key, (this.deps.now ?? (() => new Date()))().getTime())
    // 先订阅再跑：回合中途的 ask/requested 不能漏（/events 允许订阅尚未创建的会话）。
    this.stopWatch(key)
    /** 本回合发出的 ask 提示：**回合结算必须等它们**，否则迟到的 reject 会被 finally 清掉。 */
    const askSends: Array<Promise<{ error: unknown; content: string } | undefined>> = []
    if (this.deps.watch !== undefined) {
      const stop = this.deps.watch(session, (event) => {
        // 旧会话的迟到事件（尤其 ask/requested）不能在 /new 之后重新写 pending。
        if ((this.generations.get(key) ?? 0) !== generation) return
        this.onSessionEvent(key, inbound.chatId, session, event, askSends)
      })
      this.watchers.set(key, stop)
    }
    this.locks.set(key, true)
    try {
      let result: ChatTurnResult
      try {
        result = await this.deps.chat(inbound.text, session)
        // /new 在回合期间发生 ⇒ 这个迟到结果属于旧会话，不得恢复旧绑定。写前/写后都复核代际。
        if ((this.generations.get(key) ?? 0) === generation) {
          await this.deps.state.put(key, {
            chatId: inbound.chatId,
            sessionType: inbound.sessionType,
            logFile: result.logFile,
            lastUsed: (this.deps.now ?? (() => new Date()))().toISOString(),
            ...(inbound.sender === '' ? {} : { sender: inbound.sender }),
          })
          if ((this.generations.get(key) ?? 0) !== generation) await this.deps.state.remove(key)
        }
      } catch (error) {
        // 本轮没有可应答的 ask 了：别让下一条消息把旧问题当答案。
        this.pending.delete(key)
        const message = error instanceof Error ? error.message : String(error)
        this.lastError = message
        const failure = `⚠️ 处理失败：${message}`
        try {
          await this.reply(inbound.chatId, failure)
        } catch (replyError) {
          // 连失败提示都没送出去：重投只补这条提示，不能重跑模型（工具/文件副作用会重放）。
          this.chatAcks.set(opKey, { key, messages: [failure], next: 0 })
          throw replyError
        }
        return
      }
      // ask 提示的发送 promise 必须在本回合统一结算：只看一个瞬时标记会漏掉迟到 reject。
      const askResults = await Promise.all(askSends)
      const askFailures = askResults.filter((item): item is { error: unknown; content: string } => item !== undefined)
      const reply = result.reply.trim() === '' ? EMPTY_REPLY_TEXT : result.reply.trim()
      if (askFailures.length > 0) {
        // ask 提示没送达：重投时先补失败的 ask 提示，再补最终回复；模型/工具不重跑。
        this.chatAcks.set(opKey, { key, messages: [...askFailures.map((x) => x.content), reply], next: 0 })
        throw askFailures[0]!.error
      }
      this.lastError = ''
      // **投递失败直接上抛**：这不是「处理完成」，长连接必须释放 messageId 让平台重投。
      try {
        await this.reply(inbound.chatId, reply)
      } catch (error) {
        this.chatAcks.set(opKey, { key, messages: [reply], next: 0 })
        throw error
      }
    } finally {
      this.locks.delete(key)
      this.stopWatch(key)
    }
  }

  private onSessionEvent(key: string, chatId: string, session: string, event: Record<string, unknown>, askSends: Array<Promise<{ error: unknown; content: string } | undefined>>): void {
    if (event.type === 'ask/answered') {
      const pending = this.pending.get(key)
      // answer 正在处理/回执未送达时先别删：否则回执失败后平台重投的“1”会被当成新一轮提问。
      const 待补回执 = pending !== undefined && [...this.answerAcks.values()].some((ack) => ack.key === key && ack.askId === pending.id)
      if (pending !== undefined && pending.id === event.id && !this.answering.has(key) && !待补回执) {
        this.pending.delete(key)
      }
      return
    }
    if (event.type !== 'ask/requested') return
    const parsed = parseAsk(event)
    if (parsed === null) return
    const ask: PendingAsk = { ...parsed, session, chatId }
    this.pending.set(key, ask)
    安全日志(this.deps.logger, 'info', `回合中需要确认（${ask.kind}），已转发到 POPO`)
    const content = formatAskPrompt(ask)
    askSends.push(this.reply(chatId, content).then(
      () => undefined,
      (error: unknown) => {
        this.lastError = error instanceof Error ? error.message : String(error)
        // ask 提示没送达：这条询问不可回答，先撤销 pending；平台重投原消息会走 chatAcks 补发。
        if (this.pending.get(key)?.id === ask.id) this.pending.delete(key)
        return { error, content }
      },
    ))
  }

  private async retryAnswerAck(inbound: InboundMessage, key: string, opKey: string): Promise<void> {
    const pendingAck = this.answerAcks.get(opKey)
    if (pendingAck === undefined) return
    await this.reply(inbound.chatId, pendingAck.content)
    this.answerAcks.delete(opKey)
    if (this.pending.get(key)?.id === pendingAck.askId) this.pending.delete(key)
    this.lastError = ''
  }

  private async answerAsk(inbound: InboundMessage, ask: PendingAsk, key: string, opKey: string): Promise<void> {
    // 同一 messageId 的业务应答已成功、只差回执：重投只重发回执（不重复 POST /answer）。
    const pendingAck = this.answerAcks.get(opKey)
    if (pendingAck !== undefined) {
      await this.reply(inbound.chatId, pendingAck.content)
      this.answerAcks.delete(opKey)
      if (this.pending.get(key)?.id === pendingAck.askId) this.pending.delete(key)
      this.lastError = ''
      return
    }
    const payload = pickAskAnswer(ask, inbound.text)
    if (payload === undefined) {
      await this.reply(inbound.chatId, '没认出这条回复：请回编号，或「允许 / 拒绝」。')
      return
    }
    const ack = ask.kind === 'permission' ? '已提交你的选择，回合继续。' : '已提交答案，回合继续。'
    this.answering.add(key)
    try {
      try {
        await this.deps.answer(ask.session, ask.id, payload)
        this.lastError = ''
      } catch (error) {
        // 409（已应答/超时/没通道）也清掉**这一条**；若 await 期间已换成新的 ask B，不能误删 B。
        if (this.pending.get(key)?.id === ask.id) this.pending.delete(key)
        const message = error instanceof Error ? error.message : String(error)
        this.lastError = message
        const failure = `⚠️ 应答没成功：${message}`
        try {
          await this.reply(inbound.chatId, failure)
        } catch (replyError) {
          // 提示也没送出：按 messageId 缓存，重投只补提示，绝不再跑 chat。
          this.answerAcks.set(opKey, { key, askId: ask.id, content: failure })
          throw replyError
        }
        return
      }
      // 业务应答已成功；回执发送失败要上抛，且保留 pending + answerAcks 供平台重投只补发回执。
      try {
        await this.reply(inbound.chatId, ack)
      } catch (error) {
        this.answerAcks.set(opKey, { key, askId: ask.id, content: ack })
        throw error
      }
      this.answerAcks.delete(opKey)
      if (this.pending.get(key)?.id === ask.id) this.pending.delete(key)
    } finally {
      this.answering.delete(key)
    }
  }

  private async runCommand(inbound: InboundMessage, command: CommandName, key: string, opKey: string): Promise<void> {
    const pendingAck = this.commandAcks.get(opKey)
    if (pendingAck !== undefined && pendingAck.command === command) {
      await this.reply(inbound.chatId, pendingAck.content)
      this.commandAcks.delete(opKey)
      this.lastError = ''
      return
    }
    switch (command) {
      case '/help':
        await this.reply(inbound.chatId, [
          '可用命令：',
          '/new    开新会话（下一条消息创建新的大罗会话）',
          '/stop   中断当前回合（本会话正在跑时才有效）',
          '/status 看当前会话与待确认项',
          '/help   这条帮助',
          '',
          '其它消息按普通提问处理。',
        ].join('\n'))
        return
      case '/new':
        // 先递增代际再删：在途旧回合即使稍后 resolve，也拿不到写回绑定的资格。
        this.generations.set(key, (this.generations.get(key) ?? 0) + 1)
        // remove 落盘期间，新消息也不能从旧内存绑定续跑；watcher/pending 立即失效。
        this.cleared.add(key)
        this.stopWatch(key)
        this.pending.delete(key)
        try {
          await this.deps.state.remove(key)
        } finally {
          this.cleared.delete(key)
        }
        {
          const content = '已开新会话：下一条消息会创建新的大罗会话（旧会话仍可在大罗里回看）。'
          try {
            await this.reply(inbound.chatId, content)
          } catch (error) {
            this.commandAcks.set(opKey, { key, command: '/new', content })
            throw error
          }
        }
        return
      case '/status': {
        const binding = this.deps.state.get(key)
        const pending = this.pending.get(key)
        await this.reply(inbound.chatId, [
          `大罗会话：${binding?.logFile ?? '（还没建立）'}`,
          `待确认：${pending === undefined ? '无' : `1 条（${pending.kind}）`}`,
          `本会话回合：${this.locks.get(key) === true ? '进行中' : '空闲'}`,
        ].join('\n'))
        return
      }
      case '/stop': {
        const binding = this.deps.state.get(key)
        if (binding === undefined) {
          await this.reply(inbound.chatId, '这个 POPO 会话还没建立大罗会话，没有可中断的回合。')
          return
        }
        try {
          await this.deps.interrupt(binding.logFile)
          this.pending.delete(key)
          this.lastError = ''
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          this.lastError = message
          const failure = `没中断成功：${message}`
          try {
            await this.reply(inbound.chatId, failure)
          } catch (replyError) {
            // 中断没成功、提示也没送出：重投只补提示，不能再次 interrupt。
            this.commandAcks.set(opKey, { key, command: '/stop', content: failure })
            throw replyError
          }
          return
        }
        {
          const content = '已发送中断；本轮会把已产生的部分内容作为回复返回。'
          try {
            await this.reply(inbound.chatId, content)
          } catch (error) {
            this.commandAcks.set(opKey, { key, command: '/stop', content })
            throw error
          }
        }
        return
      }
    }
  }

  private stopWatch(key: string): void {
    const stop = this.watchers.get(key)
    if (stop === undefined) return
    this.watchers.delete(key)
    try {
      stop()
    } catch {
      // 取消订阅失败不拖垮桥
    }
  }

  private async reply(receiver: string, content: string): Promise<void> {
    try {
      await this.deps.sendText({ receiver, content })
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error)
      安全日志(this.deps.logger, 'warn', `回复 POPO 失败：${this.lastError}`)
      // 记录不是终点：投递失败必须让本次处理失败，平台才会重投。
      throw error
    }
  }
}
