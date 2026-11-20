/**
 * 大罗 HTTP 服务的客户端（切片 2 的桥：POPO 消息 → `POST /chat` 跑一轮 → 拿 `reply`）。
 *
 * 为什么走 HTTP 而不是在插件里开 Agent：`spec/dsh-plugin-adaptation.md` 决策 4 选的是
 * **进程外桥**——`/chat` 是大罗产品自己的一等入口（同一套工具/策略/日志），插件不复制一份装配；
 * 等 `pluginHost` 接缝从真实消费面反推出来再考虑内联。
 *
 * 形状取自 `packages/server/src/chat-routes.ts`：成功回 `{ reply, logFile, ... }`；
 * `logFile` 是**会话文件名（basename）**，下一次原样传回即可续跑（`spec/b3-server.md` 的会话续跑口径）。
 */
import type { PopoLogger } from './logger.ts'
import { SseSubscription } from './sse.ts'

/** 一轮的结果（reply 可能是空串：模型只调了工具；logFile 一定非空）。 */
export interface ChatTurnResult {
  reply: string
  logFile: string
}

/** `/chat` 的业务错误（4xx/5xx）——消息要能回给 POPO 用户看。 */
export class DaluoChatError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'DaluoChatError'
    this.status = status
  }
}

export interface DaluoClientOptions {
  baseUrl: string
  /** serve 的 Bearer token；空串 = 不带 Authorization（本机 loopback 免 token 模式的常态）。 */
  token?: string
  /** 单轮超时（毫秒）。默认 10 分钟：与 dsh 版会话的回合上限同量级，不设更紧的闸。 */
  timeoutMs?: number
  fetchImpl?: typeof fetch
  logger?: PopoLogger
}

export class DaluoClient {
  private readonly baseUrl: string
  private readonly token: string
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly logger: PopoLogger | undefined

  constructor(options: DaluoClientOptions) {
    this.baseUrl = String(options.baseUrl ?? '').replace(/\/+$/, '')
    this.token = options.token ?? ''
    this.timeoutMs = options.timeoutMs ?? 600_000
    this.fetchImpl = options.fetchImpl ?? fetch
    this.logger = options.logger
  }

  /**
   * 跑一轮。第一次不给 `logFile`（服务端新建会话并返回文件名），之后传回即可续跑。
   *
   * 失败语义：网络/超时/非 2xx/响应缺字段一律抛 `DaluoChatError`（带可读原因）——
   * 调用方（桥）负责把原因回给用户；这里不吞、不重试（重试会产生重复回合，代价太大）。
   */
  async chat(prompt: string, logFile?: string): Promise<ChatTurnResult> {
    if (prompt.trim() === '') throw new DaluoChatError('prompt 为空', 0)
    const body: Record<string, unknown> = { prompt }
    if (logFile !== undefined && logFile !== '') body.logFile = logFile
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.token !== '') headers.authorization = `Bearer ${this.token}`

    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new DaluoChatError(`连不上大罗服务（${this.baseUrl}/chat）：${reason}`, 0)
    }

    const text = await response.text()
    let payload: Record<string, unknown>
    try {
      payload = text === '' ? {} : (JSON.parse(text) as Record<string, unknown>)
    } catch {
      throw new DaluoChatError(`大罗返回了非 JSON 响应（HTTP ${response.status}）：${text.slice(0, 200)}`, response.status)
    }
    if (!response.ok) {
      const reason = typeof payload.error === 'string' ? payload.error : `HTTP ${response.status}`
      throw new DaluoChatError(reason, response.status)
    }
    const reply = typeof payload.reply === 'string' ? payload.reply : ''
    const 会话 = typeof payload.logFile === 'string' ? payload.logFile : ''
    if (会话 === '') throw new DaluoChatError('大罗的 /chat 没有返回 logFile（会话续跑会断）', response.status)
    this.logger?.debug?.(`daluo 回合完成：logFile=${会话} reply=${String(reply.length)} 字`)
    return { reply, logFile: 会话 }
  }

  /** 一条审批/提问的应答（`POST /answer`；`session` 是会话文件名，同 /chat 的 logFile）。 */
  async answer(
    session: string,
    id: string,
    payload: { optionId?: string; allow?: boolean; answer?: string; selected?: string[] },
  ): Promise<void> {
    const body = { session, id, ...payload }
    const response = await this.postJson('/answer', body)
    if (!response.ok) throw new DaluoChatError(this.errorText(response, '应答失败'), response.status)
  }

  /** 中断一个正在跑的会话（`POST /interrupt`；没在跑时服务端回 409，这里转成带原因的错误）。 */
  async interrupt(session: string): Promise<void> {
    const response = await this.postJson('/interrupt', { session })
    if (!response.ok) throw new DaluoChatError(this.errorText(response, '中断失败'), response.status)
  }

  /**
   * 订阅一个会话的事件流（`GET /events?session=…`）。返回 stop（幂等）。
   * `session` 允许是**尚未创建**的名字（服务端允许先订阅后创建，见 events-routes 头注纪律 1）。
   */
  watchEvents(
    session: string,
    onEvent: (event: Record<string, unknown>) => void,
    onError?: (error: Error) => void,
  ): () => void {
    const headers: Record<string, string> = {}
    if (this.token !== '') headers.authorization = `Bearer ${this.token}`
    const subscription = new SseSubscription({
      url: `${this.baseUrl}/events?session=${encodeURIComponent(session)}`,
      headers,
      ...(this.fetchImpl === fetch ? {} : { fetchImpl: this.fetchImpl }),
      onEvent,
      ...(onError === undefined ? {} : { onError }),
      ...(this.logger === undefined ? {} : { logger: this.logger }),
    })
    subscription.start()
    return () => subscription.stop()
  }

  /** POST 一个 JSON 并读回 JSON（非 2xx 也解析 body，由调用方决定文案）。 */
  private async postJson(path: string, body: unknown): Promise<{ ok: boolean; status: number; payload: Record<string, unknown> }> {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.token !== '') headers.authorization = `Bearer ${this.token}`
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    const text = await response.text()
    let payload: Record<string, unknown> = {}
    try {
      payload = text === '' ? {} : (JSON.parse(text) as Record<string, unknown>)
    } catch {
      payload = {}
    }
    return { ok: response.ok, status: response.status, payload }
  }

  private errorText(response: { payload: Record<string, unknown>; status: number }, fallback: string): string {
    return typeof response.payload.error === 'string' ? response.payload.error : `${fallback}（HTTP ${String(response.status)}）`
  }

  /** 只读探活（状态面用）：`GET /health`。失败不抛给状态面，返回 false。 */
  async healthy(): Promise<boolean> {
    try {
      const headers: Record<string, string> = {}
      if (this.token !== '') headers.authorization = `Bearer ${this.token}`
      const response = await this.fetchImpl(`${this.baseUrl}/health`, {
        headers,
        signal: AbortSignal.timeout(5_000),
      })
      return response.ok
    } catch {
      return false
    }
  }
}
