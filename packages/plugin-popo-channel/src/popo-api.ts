/**
 * POPO 机器人 REST 客户端（移植自 `dsh-popo-channel@0.1.20` 的 `lib/popo-api.js` 的 token / onceToken /
 * send-msg 三件；MIT，见包 README）。卡片、上传/下载文件留给后续切片。
 *
 * 端点（相对 `apiBaseUrl`，可整体替换）：
 *   POST /open-apis/robots/v1/token                {appKey, appSecret} → accessToken
 *   POST /open-apis/robots/v1/im/onceToken/get     header: Open-Access-Token → onceToken + robotUid
 *   POST /open-apis/robots/v1/im/send-msg          header: Open-Access-Token → msgInfo
 *
 * 依赖注入（`fetchImpl` / `now`）是为了判据能离线跑（不真连 POPO）。
 */

/** 认不出 token / token 过期时需要强制刷新的错误码（同上游）。 */
const TOKEN_ERROR_CODES = new Set([40003, 40004, 41001, 42001])

/** 单条消息的字符上限（POPO 侧 3000；超了会被拒，所以发送前切片）。 */
export const POPO_MAX_CHARS = 3000

export class PopoApiError extends Error {
  readonly code: number
  readonly errmsg?: string
  readonly traceId?: string
  readonly status?: number

  constructor(message: string, options: { code: number; errmsg?: string; traceId?: string; status?: number }) {
    super(message)
    this.name = 'PopoApiError'
    this.code = options.code
    this.errmsg = options.errmsg
    this.traceId = options.traceId
    this.status = options.status
  }
}

/** 客户端只依赖配置里的三件（不把整个 PopoConfig 类型带进来，便于判据造最小对象）。 */
export interface PopoApiConfig {
  appKey: string
  appSecret: string
  apiBaseUrl: string
}

export interface PopoApiOptions {
  fetchImpl?: typeof fetch
  now?: () => number
  logger?: { debug?(...args: unknown[]): void; warn?(...args: unknown[]): void }
}

/** POPO 长连接握手结果。 */
export interface OnceToken {
  onceToken: string
  robotUid: string
}

export class PopoApi {
  private readonly config: PopoApiConfig
  private readonly base: string
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly logger: PopoApiOptions['logger']
  private token = ''
  private tokenExpiresAt = 0
  private inflightToken: Promise<string> | null = null

  constructor(config: PopoApiConfig, options: PopoApiOptions = {}) {
    this.config = config
    this.base = String(config.apiBaseUrl ?? '').replace(/\/+$/, '')
    this.fetchImpl = options.fetchImpl ?? fetch
    this.now = options.now ?? Date.now
    this.logger = options.logger
  }

  get configured(): boolean {
    return this.config.appKey !== '' && this.config.appSecret !== ''
  }

  private async request(
    path: string,
    options: { method?: string; body?: unknown; token?: string } = {},
  ): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (options.body !== undefined) headers['content-type'] = 'application/json'
    if (options.token !== undefined) headers['Open-Access-Token'] = options.token

    let response: Response
    try {
      response = await this.fetchImpl(`${this.base}${path}`, {
        method: options.method ?? 'POST',
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      })
    } catch (error) {
      throw new PopoApiError(`请求 ${path} 失败：${error instanceof Error ? error.message : String(error)}`, { code: -1 })
    }
    const text = await response.text()
    let payload: Record<string, unknown>
    try {
      payload = text === '' ? {} : (JSON.parse(text) as Record<string, unknown>)
    } catch {
      throw new PopoApiError(`POPO 返回了非 JSON 响应（HTTP ${response.status}）：${text.slice(0, 200)}`, {
        code: response.status,
        status: response.status,
      })
    }
    const rawCode = payload.errcode ?? payload.code
    if (rawCode !== undefined && Number(rawCode) !== 0) {
      throw new PopoApiError(
        `POPO 接口 ${path} 返回错误 ${String(rawCode)}：${String(payload.errmsg ?? payload.message ?? '未知错误')}`,
        {
          code: Number(rawCode),
          ...(typeof payload.errmsg === 'string' ? { errmsg: payload.errmsg } : {}),
          ...(typeof payload.traceId === 'string' ? { traceId: payload.traceId } : {}),
          status: response.status,
        },
      )
    }
    if (!response.ok) {
      throw new PopoApiError(`POPO 接口 ${path} HTTP ${response.status}`, { code: response.status, status: response.status })
    }
    return payload
  }

  /** 拿 access token；提前 5 分钟过期，避免边界上刚好失效。并发调用共享同一次请求。 */
  async getAccessToken(force = false): Promise<string> {
    if (!this.configured) throw new PopoApiError('未配置 appKey/appSecret', { code: -2 })
    const now = this.now()
    if (!force && this.token !== '' && now < this.tokenExpiresAt - 5 * 60 * 1000) return this.token
    if (this.inflightToken !== null) return this.inflightToken
    this.inflightToken = (async (): Promise<string> => {
      try {
        const payload = await this.request('/open-apis/robots/v1/token', {
          body: { appKey: this.config.appKey, appSecret: this.config.appSecret },
        })
        const data = (payload.data ?? {}) as Record<string, unknown>
        const token = data.accessToken ?? data.access_token ?? data.token
        if (typeof token !== 'string' || token === '') throw new PopoApiError('token 接口没有返回 accessToken', { code: -3 })
        this.token = token
        const expiredAt = Number(data.accessExpiredAt ?? data.accessExpiredAtMs ?? 0)
        const expiresIn = Number(data.expiresIn ?? data.accessExpiredIn ?? 0)
        if (expiredAt > 0) this.tokenExpiresAt = expiredAt
        else if (expiresIn > 0) this.tokenExpiresAt = now + expiresIn * 1000
        else this.tokenExpiresAt = now + 7200 * 1000
        return token
      } finally {
        this.inflightToken = null
      }
    })()
    return this.inflightToken
  }

  invalidateToken(): void {
    this.token = ''
    this.tokenExpiresAt = 0
  }

  /** 长连接握手用的一次性 token。 */
  async getOnceToken(): Promise<OnceToken> {
    const token = await this.getAccessToken()
    const payload = await this.request('/open-apis/robots/v1/im/onceToken/get', { body: {}, token })
    const data = (payload.data ?? {}) as Record<string, unknown>
    const onceToken = data.onceToken ?? data.token
    if (typeof onceToken !== 'string' || onceToken === '') {
      throw new PopoApiError('onceToken 接口没有返回 onceToken', { code: -4 })
    }
    const robotUid = data.robotUid ?? data.robotUidStr
    return { onceToken, robotUid: typeof robotUid === 'string' ? robotUid : '' }
  }

  /**
   * 发文本消息。`receiver`：P2P 传用户邮箱，群聊传群号。
   * 超过 `POPO_MAX_CHARS` 自动切片（按码点切，避免把 emoji 切成两半）。
   */
  async sendText(input: { receiver: string; content: string }): Promise<void> {
    if (input.receiver === '') throw new PopoApiError('缺少 receiver', { code: -5 })
    const chunks = splitByCodePoints(String(input.content ?? ''), POPO_MAX_CHARS)
    for (const chunk of chunks) {
      const body = { receiver: input.receiver, msgType: 'text', message: { content: chunk } }
      const attempt = async (force: boolean): Promise<void> => {
        const token = await this.getAccessToken(force)
        await this.request('/open-apis/robots/v1/im/send-msg', { body, token })
      }
      try {
        await attempt(false)
      } catch (error) {
        if (error instanceof PopoApiError && TOKEN_ERROR_CODES.has(error.code)) {
          this.invalidateToken()
          await attempt(true)
        } else {
          throw error
        }
      }
    }
  }
}

/** 按码点切片（每片 ≤ `limit` 个码点）；空串返回空数组（调用方据此不发消息）。 */
export function splitByCodePoints(text: string, limit: number): string[] {
  if (text === '') return []
  const points = Array.from(text)
  const chunks: string[] = []
  for (let index = 0; index < points.length; index += limit) chunks.push(points.slice(index, index + limit).join(''))
  return chunks
}
