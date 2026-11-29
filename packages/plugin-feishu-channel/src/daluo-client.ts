/**
 * 大罗 HTTP 客户端的**最小面**（`/chat` 一轮）。
 *
 * 为什么走 HTTP 而不是在插件里开 Agent：`/chat` 是大罗产品自己的一等入口（同一套工具/策略/日志），
 * 插件复制一份装配就是两套真相。
 *
 * 形状取自 `packages/server/src/chat-routes.ts`：成功回 `{reply, logFile, interrupted?, deniedWithoutChannel?}`；
 * `logFile` 是**会话文件名**，下一轮原样传回即续跑。
 */

export interface 回合结果 {
  readonly reply: string
  readonly logFile: string
  /** 这一轮有几次操作因为「没有交互通道」被 fail-safe 拒掉（服务端计数，缺省 0）。 */
  readonly deniedWithoutChannel: number
  readonly interrupted: boolean
}

export class 大罗调用错误 extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = '大罗调用错误'
    this.status = status
  }
}

export interface 客户端选项 {
  readonly baseUrl: string
  /** serve 的 Bearer token；空串 = 不带（本机 loopback 免 token 模式的常态）。 */
  readonly token?: string
  /** 单轮超时（缺省 10 分钟；一轮真对话可能很久）。 */
  readonly timeoutMs?: number
  readonly fetchImpl?: typeof fetch
  /**
   * 告诉服务端「这次 run 没有审批通道」（缺省 true）：IM 渠道没有审批 UI，
   * 不传的话服务端会挂 5 分钟等一个永远不来的回答，最后记成"用户拒绝"。
   */
  readonly noApprovalChannel?: boolean
}

export interface 客户端接口 {
  跑一轮(prompt: string, logFile?: string): Promise<回合结果>
}

export class 大罗客户端 implements 客户端接口 {
  private readonly baseUrl: string
  private readonly token: string
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly noApprovalChannel: boolean

  constructor(选项: 客户端选项) {
    this.baseUrl = 选项.baseUrl.replace(/\/+$/, '')
    this.token = 选项.token ?? ''
    this.timeoutMs = 选项.timeoutMs ?? 600_000
    this.fetchImpl = 选项.fetchImpl ?? fetch
    this.noApprovalChannel = 选项.noApprovalChannel !== false
  }

  async 跑一轮(prompt: string, logFile?: string): Promise<回合结果> {
    if (prompt.trim() === '') throw new 大罗调用错误('prompt 为空', 0)
    const body: Record<string, unknown> = { prompt, ...(this.noApprovalChannel ? { noApprovalChannel: true } : {}) }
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
      throw new 大罗调用错误(
        `连不上大罗服务（${this.baseUrl}/chat）：${error instanceof Error ? error.message : String(error)}`,
        0,
      )
    }
    const text = await response.text()
    let payload: Record<string, unknown>
    try {
      payload = text === '' ? {} : (JSON.parse(text) as Record<string, unknown>)
    } catch {
      throw new 大罗调用错误(`大罗返回了非 JSON 响应（HTTP ${String(response.status)}）：${text.slice(0, 200)}`, response.status)
    }
    if (!response.ok) {
      const reason = typeof payload.error === 'string' ? payload.error : `HTTP ${String(response.status)}`
      throw new 大罗调用错误(reason, response.status)
    }
    const 会话 = typeof payload.logFile === 'string' ? payload.logFile : ''
    if (会话 === '') throw new 大罗调用错误('大罗的 /chat 没有返回 logFile（会话续跑会断）', response.status)
    const 拒绝数 = typeof payload.deniedWithoutChannel === 'number' && Number.isFinite(payload.deniedWithoutChannel) ? payload.deniedWithoutChannel : 0
    return {
      reply: typeof payload.reply === 'string' ? payload.reply : '',
      logFile: 会话,
      deniedWithoutChannel: 拒绝数,
      interrupted: payload.interrupted === true,
    }
  }
}
