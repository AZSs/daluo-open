/**
 * POPO 长连接客户端（WebSocket + STOMP；移植自 `dsh-popo-channel@0.1.20` 的 `lib/popo-ws.js`，MIT，见包 README）。
 *
 * 链路：`POST token` → `POST onceToken/get` → `wss://…/stomp?auth_type=ROBOT_ONCE_TOKEN&auth_token=…`
 *       → `CONNECT` → `SUBSCRIBE /robots/msg/OpenClaw/<robotUid>` → 收 `ROBOT_EVENT`。
 *
 * 为什么默认长连接：不需要公网回调地址，本机/内网 daluo 也能收消息（与 dsh 版同一取舍）。
 * 地址/query/destination 前缀全部来自配置（`DEFAULT_LONG_CONNECTION` 是可覆盖的缺省，不写死进调用点）。
 *
 * 可注入 `createSocket` 与 `timers`：判据用假 socket/假定时器离线跑，不连真 POPO。
 */
import { 安全日志, type PopoLogger } from './logger.ts'
import type { PopoApi } from './popo-api.ts'
import { decodeEventPayload, type PopoEvent } from './popo-crypto.ts'
import {
  StompParser,
  connectFrame,
  disconnectFrame,
  heartbeatFrame,
  subscribeFrame,
  type StompFrame,
} from './stomp.ts'

/** 长连接参数（缺省值见 `DEFAULT_LONG_CONNECTION`；后续切片可让插件 config 覆盖）。 */
export interface LongConnectionConfig {
  url: string
  path: string
  query: Record<string, string>
  destinationPrefix: string
  robotUid: string
  heartbeatMs: number
  reconnectMinMs: number
  reconnectMaxMs: number
}

export const DEFAULT_LONG_CONNECTION: LongConnectionConfig = {
  url: 'wss://nws.popo.example.com:11012',
  path: '/stomp',
  query: { auth_type: 'ROBOT_ONCE_TOKEN', app_id: 'popo' },
  destinationPrefix: '/robots/msg/OpenClaw',
  robotUid: '',
  heartbeatMs: 10_000,
  reconnectMinMs: 1_000,
  reconnectMaxMs: 60_000,
}

/** 连接状态（状态面直接投影它）。 */
export interface LongConnectionStatus {
  state: 'idle' | 'connecting' | 'handshaking' | 'connected' | 'reconnecting' | 'stopped'
  connected: boolean
  attempt: number
  robotUid: string
  lastError: string
}

/** 最小 WebSocket 形状（Node 22 的全局 WebSocket 满足它；判据注入假实现）。 */
export interface WebSocketLike {
  binaryType?: string
  readyState?: number
  addEventListener(type: string, listener: (event: unknown) => void): void
  send(data: string): void
  close(code?: number, reason?: string): void
}

/** 定时器面（判据注入假实现；缺省用全局）。 */
export interface Timers {
  setTimeout(callback: () => void, ms: number): number
  clearTimeout(handle: number): void
  setInterval(callback: () => void, ms: number): number
  clearInterval(handle: number): void
}

const DEFAULT_TIMERS: Timers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms) as unknown as number,
  clearTimeout: (handle) => globalThis.clearTimeout(handle as unknown as ReturnType<typeof setTimeout>),
  setInterval: (callback, ms) => globalThis.setInterval(callback, ms) as unknown as number,
  clearInterval: (handle) => globalThis.clearInterval(handle as unknown as ReturnType<typeof setInterval>),
}

export interface LongConnectionDeps {
  config: LongConnectionConfig
  api: PopoApi
  /** 事件解密密钥（空串 = 事件是明文 JSON）。 */
  aesKey: string
  onEvent: (event: PopoEvent, meta?: { messageId?: string }) => void | Promise<void>
  logger?: PopoLogger
  createSocket?: (url: string) => WebSocketLike
  timers?: Timers
}

const MESSAGE_TYPE_ROBOT_EVENT = 'ROBOT_EVENT'
const DEDUP_LIMIT = 200
const MAX_MESSAGE_AGE_MS = 30 * 60 * 1000

/** 把 WS 数据（string / ArrayBuffer / view / Blob）统一成文本。 */
async function 收到文本(data: unknown): Promise<string> {
  if (typeof data === 'string') return data
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8')
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8')
  if (typeof data === 'object' && data !== null) {
    const maybeBlob = data as { arrayBuffer?: unknown }
    if (typeof maybeBlob.arrayBuffer === 'function') {
      const buffer = await (data as Blob).arrayBuffer()
      return Buffer.from(buffer).toString('utf8')
    }
  }
  return String(data)
}

export class PopoLongConnection {
  private readonly deps: LongConnectionDeps
  private readonly timers: Timers
  private readonly createSocket: (url: string) => WebSocketLike
  private socket: WebSocketLike | null = null
  private parser = new StompParser()
  private heartbeatTimer: number | null = null
  private reconnectTimer: number | null = null
  private attempt = 0
  private 标识: LongConnectionStatus['state'] = 'idle'
  private connected = false
  private stopped = false
  /**
   * 连接代次：`start()` / `stop()` 各推进一次，`connect()` 把它带进 token 往返。
   *
   * **为什么需要它**（2026-11-25 真机缺陷）：`getOnceToken()` 是一次网络往返，而一次性命令
   * （`daluo tools` / `run`）常常在这笔往返落定**之前**就 dispose。只查 `stopped` 挡不住
   * 「stop 之后又 start」的重配路径（`stopped` 已被重置成 false），于是**上一轮的迟到 token
   * 会建出一个没人负责关闭的 socket**——它 ref 着事件循环，命令做完也不退出（exit 124）。
   * 代次把「这条 token 属于哪一轮」显式化：落定后对不上就作废，一个 socket 都不建。
   */
  private 代次 = 0
  private lastError = ''
  private robotUidFromToken = ''
  private readonly seen = new Map<string, true>()
  /** 正在处理中的 messageId → 本次 onEvent 的结算 promise。 */
  private readonly inFlight = new Map<string, Promise<void>>()

  constructor(deps: LongConnectionDeps) {
    this.deps = deps
    this.timers = deps.timers ?? DEFAULT_TIMERS
    this.createSocket = deps.createSocket ?? ((url) => new WebSocket(url) as unknown as WebSocketLike)
  }

  get status(): LongConnectionStatus {
    return {
      state: this.标识,
      connected: this.connected,
      attempt: this.attempt,
      robotUid: this.deps.config.robotUid !== '' ? this.deps.config.robotUid : this.robotUidFromToken,
      lastError: this.lastError,
    }
  }

  /** 建立连接（幂等）。失败走重连；`stop()` 之后不再连。 */
  start(): void {
    if (this.socket !== null) return
    this.stopped = false
    const 代次 = ++this.代次
    void this.connect(代次).catch((error: unknown) => {
      this.lastError = error instanceof Error ? error.message : String(error)
      安全日志(this.deps.logger, 'warn', `建立长连接失败：${this.lastError}`)
      this.scheduleReconnect()
    })
  }

  /** 断开并清掉定时器（幂等）。 */
  stop(): void {
    this.stopped = true
    this.代次 += 1
    this.标识 = 'stopped'
    this.connected = false
    this.clearTimers()
    const socket = this.socket
    this.socket = null
    if (socket !== null) {
      try {
        if (socket.readyState === 1) socket.send(disconnectFrame())
      } catch {
        // 已经断了
      }
      try {
        socket.close(1000, 'plugin disposed')
      } catch {
        // 已经断了
      }
    }
  }

  private clearTimers(): void {
    if (this.heartbeatTimer !== null) this.timers.clearInterval(this.heartbeatTimer)
    if (this.reconnectTimer !== null) this.timers.clearTimeout(this.reconnectTimer)
    this.heartbeatTimer = null
    this.reconnectTimer = null
  }

  private backoffDelay(): number {
    const { reconnectMinMs, reconnectMaxMs } = this.deps.config
    const base = Math.min(reconnectMinMs * 2 ** this.attempt, reconnectMaxMs)
    return Math.round(base * (0.8 + Math.random() * 0.4))
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) return
    const delay = this.backoffDelay()
    this.attempt += 1
    this.标识 = 'reconnecting'
    // 重连同属「这一轮连接」：定时器跑起来时若已 stop（或已重配）⇒ 代次对不上，connect 自行作废。
    const 代次 = this.代次
    安全日志(this.deps.logger, 'debug', `${String(delay)}ms 后重连（第 ${String(this.attempt)} 次）`)
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectTimer = null
      void this.connect(代次).catch((error: unknown) => {
        this.lastError = error instanceof Error ? error.message : String(error)
        安全日志(this.deps.logger, 'warn', `重连失败：${this.lastError}`)
        this.scheduleReconnect()
      })
    }, delay)
  }

  private buildUrl(onceToken: string): string {
    const { url, path, query } = this.deps.config
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) params.set(key, value)
    params.set('auth_token', onceToken)
    const base = url.replace(/\/+$/, '')
    const suffix = path.startsWith('/') ? path : `/${path}`
    return `${base}${suffix}?${params.toString()}`
  }

  /**
   * 建立连接。`代次` = 发起它的那一轮（`start()` / 重连定时器给的）；token 往返途中被 `stop()`
   * 或被新一轮 `start()` 取代 ⇒ **落定后一律不建 socket**（见 `代次` 字段的注释：漏了这一查，
   * 一次性命令会被一个没人关的 socket 吊住、永不退出）。
   */
  private async connect(代次: number): Promise<void> {
    if (this.stopped || 代次 !== this.代次) return
    this.标识 = 'connecting'
    const { onceToken, robotUid } = await this.deps.api.getOnceToken()
    if (this.stopped || 代次 !== this.代次) return
    if (robotUid !== '') this.robotUidFromToken = robotUid
    const target = this.buildUrl(onceToken)
    安全日志(this.deps.logger, 'debug', `连接 ${target.replace(/auth_token=[^&]+/, 'auth_token=***')}`)

    const socket = this.createSocket(target)
    try {
      socket.binaryType = 'arraybuffer'
    } catch {
      // 某些实现不允许改写；下面按数据类型兜底
    }
    this.socket = socket
    this.parser = new StompParser()

    socket.addEventListener('open', () => {
      this.标识 = 'handshaking'
      socket.send(connectFrame(this.deps.config.heartbeatMs))
    })

    socket.addEventListener('message', (event: unknown) => {
      void (async (): Promise<void> => {
        try {
          const text = await 收到文本((event as { data?: unknown }).data)
          if (this.socket !== socket) return
          for (const frame of this.parser.push(text)) this.handleFrame(frame)
        } catch (error) {
          this.lastError = error instanceof Error ? error.message : String(error)
          安全日志(this.deps.logger, 'warn', `处理 WebSocket 帧失败：${this.lastError}`)
        }
      })()
    })

    socket.addEventListener('error', (event: unknown) => {
      this.lastError = String((event as { message?: unknown }).message ?? 'websocket error')
      安全日志(this.deps.logger, 'debug', `WebSocket 错误：${this.lastError}`)
    })

    socket.addEventListener('close', (event: unknown) => {
      if (this.socket !== socket) return
      this.socket = null
      this.connected = false
      this.clearTimers()
      if (this.stopped) return
      const code = (event as { code?: number }).code
      安全日志(this.deps.logger, 'warn', `长连接断开 code=${String(code ?? '')}，准备重连`)
      this.scheduleReconnect()
    })
  }

  private handleFrame(frame: StompFrame): void {
    switch (frame.command) {
      case 'CONNECTED': {
        this.connected = true
        this.标识 = 'connected'
        this.attempt = 0
        const robotUid = this.status.robotUid
        const destination = `${this.deps.config.destinationPrefix.replace(/\/+$/, '')}/${robotUid}`
        this.socket?.send(subscribeFrame({ id: `sub-${Math.random().toString(16).slice(2, 10)}`, destination, ack: 'auto' }))
        安全日志(this.deps.logger, 'info', `长连接已建立，订阅 ${destination}`)
        const interval = this.deps.config.heartbeatMs
        if (interval > 0) {
          this.heartbeatTimer = this.timers.setInterval(() => {
            try {
              this.socket?.send(heartbeatFrame())
            } catch {
              // 下一个 close 会触发重连
            }
          }, interval)
        }
        break
      }
      case 'MESSAGE':
        this.handleMessage(frame.body)
        break
      case 'ERROR': {
        const message = frame.headers.message ?? frame.body ?? '未知错误'
        安全日志(this.deps.logger, 'warn', `STOMP ERROR：${message}`)
        if (/token|auth/i.test(message)) this.deps.api.invalidateToken()
        try {
          this.socket?.close()
        } catch {
          // ignore
        }
        break
      }
      default:
        break
    }
  }

  private handleMessage(body: string): void {
    let envelope: Record<string, unknown>
    try {
      envelope = JSON.parse(body) as Record<string, unknown>
    } catch {
      安全日志(this.deps.logger, 'debug', '收到非 JSON 的 MESSAGE 帧，已忽略')
      return
    }
    const messageType = envelope.messageType ?? envelope.type
    if (messageType === 'MANAGEMENT') return
    if (messageType !== MESSAGE_TYPE_ROBOT_EVENT) {
      安全日志(this.deps.logger, 'debug', `忽略 messageType=${String(messageType)}`)
      return
    }
    const id = typeof envelope.messageId === 'string' ? envelope.messageId : ''
    // 已成功处理过的 ID 可直接短路；但**畸形/过期/解密失败的首帧绝不能提前入集合**（#151）。
    if (id !== '' && this.seen.has(id)) {
      const 在途 = this.inFlight.get(id)
      // 首帧还在处理中：先不并发重入；若它最终失败，再把这次重推补跑一次。
      if (在途 !== undefined) void 在途.catch(() => this.handleMessage(body))
      return
    }
    const timestamp = Number(envelope.timestamp ?? 0)
    if (timestamp > 0 && Date.now() - timestamp > MAX_MESSAGE_AGE_MS) {
      安全日志(this.deps.logger, 'debug', `丢弃过期消息 ${id}`)
      return
    }
    const event = decodeEventPayload(envelope.data, this.deps.aesKey)
    if (event === null) {
      安全日志(this.deps.logger, 'warn', '事件解密失败：检查 aesKey 是否为 32 字符、与机器人后台一致')
      return
    }
    if (id !== '') {
      // 到这里才是「成功解码且未过期」：合法重推此后才应被去重。
      this.seen.set(id, true)
      if (this.seen.size > DEDUP_LIMIT) {
        const oldest = this.seen.keys().next().value
        if (oldest !== undefined) this.seen.delete(oldest)
      }
    }
    let result: void | Promise<void>
    try {
      result = this.deps.onEvent(event, id === '' ? undefined : { messageId: id })
    } catch (error) {
      // 处理失败 ≠ 成功处理过：释放 ID，让平台的 at-least-once 重推有机会再来
      if (id !== '') this.seen.delete(id)
      安全日志(this.deps.logger, 'warn', `事件处理抛错：${error instanceof Error ? error.message : String(error)}`)
      return
    }
    if (id !== '') {
      const 本次 = Promise.resolve(result).then(
        () => {
          if (this.inFlight.get(id) === 本次) this.inFlight.delete(id)
        },
        (error: unknown) => {
          if (this.inFlight.get(id) === 本次) this.inFlight.delete(id)
          this.seen.delete(id)
          安全日志(this.deps.logger, 'warn', `事件处理失败：${error instanceof Error ? error.message : String(error)}`)
          throw error
        },
      )
      this.inFlight.set(id, 本次)
      // 没有重推等待者时也不能留下 unhandled rejection；真正的重推由上面的 catch 再接一次。
      void 本次.catch(() => undefined)
    } else if (result !== undefined && typeof result.catch === 'function') {
      result.catch((error: unknown) => {
        安全日志(this.deps.logger, 'warn', `事件处理失败：${error instanceof Error ? error.message : String(error)}`)
      })
    }
  }
}
