/**
 * POPO 会话 ↔ 大罗会话（`logFile`）的映射，持久化在 `<userConfigDir>/popo-channel-state.json`。
 *
 * 为什么必须持久化：`/chat` 续跑靠 `logFile`（会话文件名）；进程重启后如果丢了映射，
 * 同一个 POPO 会话会变成一台新会话——用户看到的是「它不记得刚才聊了什么」。
 *
 * 文件语义与配置一致：原子写 0600、坏文件回退不覆盖（`readJsonObject` 把原因交回来，
 * 这里只告警并当空表用；**不把坏文件改写成空表**——那会毁掉用户的会话索引）。
 */
import { 安全日志, type PopoLogger } from './logger.ts'
import { readJsonObject, writeJsonAtomically } from './json-file.ts'

/** 一个 POPO 会话的绑定。 */
export interface ChatBinding {
  /** POPO 会话 id（P2P 是用户邮箱，群聊是群号；取自事件 `sessionId`）。 */
  chatId: string
  /** 1 = 私聊，3 = 群（与 dsh 版面板的 sessionType 同值）。 */
  sessionType: number
  /** 大罗会话文件名（`/chat` 返回的 logFile，basename）。 */
  logFile: string
  /** 最近一次使用时间（ISO 8601）。 */
  lastUsed: string
  /** 最近一次发消息的发送者（审计用；不参与路由）。 */
  sender?: string
}

/** 状态文件形状（`chats` 以 `${sessionType}:${chatId}` 为键）。 */
export interface ChannelState {
  version: 1
  chats: Record<string, ChatBinding>
}

export const STATE_FILE_NAME = 'popo-channel-state.json'

/** 缺省最多保留多少个 POPO 会话映射（超出淘汰最久未用的）。 */
export const DEFAULT_MAX_CHATS = 16

export function stateFilePath(configDir: string): string {
  return `${configDir}/${STATE_FILE_NAME}`
}

/** 空状态。 */
export function emptyState(): ChannelState {
  return { version: 1, chats: {} }
}

/** 会话键（唯一来源：`sessionType:chatId`；bridge 与状态面共用）。 */
export function chatKeyOf(sessionType: number, chatId: string): string {
  return `${sessionType}:${chatId}`
}

/** 逐条校验一个绑定；坏条目丢掉（告警由调用方汇总）。 */
function parseBinding(raw: unknown): ChatBinding | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  if (typeof record.chatId !== 'string' || record.chatId === '') return null
  if (typeof record.logFile !== 'string' || record.logFile === '') return null
  if (typeof record.sessionType !== 'number') return null
  const lastUsed = typeof record.lastUsed === 'string' ? record.lastUsed : new Date(0).toISOString()
  return {
    chatId: record.chatId,
    sessionType: record.sessionType,
    logFile: record.logFile,
    lastUsed,
    ...(typeof record.sender === 'string' ? { sender: record.sender } : {}),
  }
}

export interface LoadedState {
  state: ChannelState
  warnings: string[]
}

/** 读状态文件：不存在 → 空表；读不懂 → 空表 + 告警（不覆盖文件）。 */
export function loadState(file: string): LoadedState {
  const read = readJsonObject(file)
  if (read.value === null) {
    return { state: emptyState(), warnings: read.error === undefined ? [] : [`状态文件 ${file} ${read.error}，按空表处理（不覆盖它）`] }
  }
  const chats: Record<string, ChatBinding> = {}
  let dropped = 0
  const rawChats = read.value.chats
  if (typeof rawChats === 'object' && rawChats !== null) {
    for (const [key, raw] of Object.entries(rawChats as Record<string, unknown>)) {
      const binding = parseBinding(raw)
      if (binding === null) dropped += 1
      else chats[key] = binding
    }
  }
  const warnings = dropped > 0 ? [`状态文件 ${file} 有 ${dropped} 条坏记录，已忽略`] : []
  return { state: { version: 1, chats }, warnings }
}

/**
 * 会话映射的内存真相 + 串行落盘（两次并发写入不会互相覆盖）。
 * 淘汰策略：超过 `maxChats` 时删最久未用的那几条（`lastUsed` 升序）。
 */
export class ChatStateStore {
  readonly file: string
  private readonly maxChats: number
  private readonly logger: PopoLogger | undefined
  private 状态: ChannelState
  private queue: Promise<void> = Promise.resolve()

  constructor(file: string, state: ChannelState, options: { maxChats?: number; logger?: PopoLogger } = {}) {
    this.file = file
    this.状态 = { version: 1, chats: { ...state.chats } }
    this.maxChats = options.maxChats ?? DEFAULT_MAX_CHATS
    this.logger = options.logger
  }

  get(key: string): ChatBinding | undefined {
    const binding = this.状态.chats[key]
    return binding === undefined ? undefined : { ...binding }
  }

  list(): ChatBinding[] {
    return Object.entries(this.状态.chats)
      .sort(([, a], [, b]) => b.lastUsed.localeCompare(a.lastUsed))
      .map(([, binding]) => ({ ...binding }))
  }

  /** 删一条绑定（`/new` 用；落盘成功后才更新内存）。不存在 = 空操作（不写盘）。 */
  async remove(key: string): Promise<void> {
    if (this.状态.chats[key] === undefined) return
    const run = async (): Promise<void> => {
      const chats: Record<string, ChatBinding> = { ...this.状态.chats }
      delete chats[key]
      const next: ChannelState = { version: 1, chats }
      await writeJsonAtomically(this.file, next)
      this.状态 = next
    }
    const result = this.queue.then(run)
    this.queue = result.then(
      () => undefined,
      (error: unknown) => {
        安全日志(this.logger, 'warn', `状态文件写失败：${error instanceof Error ? error.message : String(error)}`)
      },
    )
    return result
  }

  /** 写一条绑定（落盘成功后才更新内存；失败抛给调用方，由桥记录 lastError）。 */
  async put(key: string, binding: ChatBinding): Promise<void> {
    const run = async (): Promise<void> => {
      const chats: Record<string, ChatBinding> = { ...this.状态.chats, [key]: { ...binding } }
      const keys = Object.keys(chats)
      if (keys.length > this.maxChats) {
        const 淘汰 = keys
          .sort((a, b) => (chats[a]?.lastUsed ?? '').localeCompare(chats[b]?.lastUsed ?? ''))
          .slice(0, keys.length - this.maxChats)
        for (const 旧 of 淘汰) delete chats[旧]
      }
      const next: ChannelState = { version: 1, chats }
      await writeJsonAtomically(this.file, next)
      this.状态 = next
    }
    const result = this.queue.then(run)
    this.queue = result.then(
      () => undefined,
      (error: unknown) => {
        安全日志(this.logger, 'warn', `状态文件写失败：${error instanceof Error ? error.message : String(error)}`)
      },
    )
    return result
  }
}
