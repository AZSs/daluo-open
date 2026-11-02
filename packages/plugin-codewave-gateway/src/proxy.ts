/**
 * codewave-gateway — 本地 OpenAI 兼容反向代理（`server.mjs` 的严格 TS 移植）。
 *
 * 把 CodeWave 网关（`${WAVE_SERVER_URL}/api/v1`）包成一个**只监听 127.0.0.1** 的
 * OpenAI 兼容端点，供大罗等客户端使用。设计要点与上游一致：
 *
 * - **真实令牌只存在于本机**：从 `~/.wave/auth.json` 读 `SSO_TOKEN`（CodeWave 官方客户端维护），
 *   本进程不把令牌写到任何日志或响应里；`/healthz` 只回「有没有令牌 / 过期时间 / 账号」。
 * - 客户端（大罗）用一个假 key 即可，代理把 `Authorization` 换成真令牌。
 * - 令牌过期前用 `SSO_REFRESH_TOKEN` 续期（`POST /api/auth/token`），刷新结果**原子写回**
 *   `auth.json`（tmp + fsync + rename + 0600），与官方 CLI 共用同一份状态。
 * - 刷新期间若 `auth.json` 已被别人改（换账号 / IDE 自己刷新过），**丢弃本次刷新结果**，
 *   不把旧账号的令牌写回去。
 * - 每请求重读 `auth.json`：换账号后**下一个请求**就生效，不需要重启代理。
 *
 * 环境变量（与上游同名，便于迁移）：
 * - `WAVE_PROXY_PORT` 监听端口，默认 8787
 * - `WAVE_PROXY_HOST` 监听地址，默认 127.0.0.1（不建议改成 0.0.0.0）
 * - `WAVE_SERVER_URL` 上游地址，默认取 `~/.wave/settings.json` 的 `env.WAVE_SERVER_URL`
 * - `WAVE_GATEWAY_KEY` 可选：要求客户端携带的本地 key（默认不校验）
 * - `WAVE_MODELS` 可选：逗号分隔的模型列表（仅用于 `/v1/models`）
 *
 * 被 `node src/proxy.ts` 直接执行时启动服务；被 import 时**不**自动启动（插件只 import 常量）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'

/** 与包版本同源（`x-codewave-gateway` 头与 `/healthz` 的 `version` 都用它）。 */
export const PROXY_VERSION = '0.1.0'

/** 上游缺省地址（CodeWave 测试环境）。 */
export const DEFAULT_SERVER_URL = 'https://codechat.codewave-test.163yun.com'

/** 缺省模型清单（`/v1/models` 与 provider 引导共用同一份，避免两处漂移）。 */
export const DEFAULT_MODELS: readonly string[] = [
  'dsh-flash',
  'deepseek-flash',
  'dsh-v4-flash',
  'glm-5.3',
  'glm-5.3-flash',
  'qwen3.7-plus',
  'qwen3.7-flash',
  'cl-fast',
]

/** 令牌刷新窗口：距过期不足 2 分钟就提前刷新。 */
export const REFRESH_MARGIN_MS = 120_000

/** auth.json 的形状（未知字段原样保留，刷新写回时不能丢用户/IDE 写进去的东西）。 */
export interface WaveAuth {
  SSO_TOKEN?: string
  SSO_REFRESH_TOKEN?: string
  SSO_TOKEN_EXPIRES_AT?: number
  user?: { id?: string; email?: string }
  [key: string]: unknown
}

/** 认证类错误：可行动的中文提示，处理器据此回 502 `authentication_error`。 */
export class ProxyAuthError extends Error {
  readonly code = 'NO_AUTH'
  constructor(message: string) {
    super(message)
    this.name = 'ProxyAuthError'
  }
}

export interface ProxyOptions {
  /** 监听端口；缺省取 `WAVE_PROXY_PORT`，再缺省 8787。传 0 由系统分配（测试用）。 */
  port?: number
  /** 监听地址；缺省取 `WAVE_PROXY_HOST`，再缺省 127.0.0.1。 */
  host?: string
  /** auth 文件路径；缺省 `~/.wave/auth.json`。 */
  authFile?: string
  /** settings 文件路径；缺省 `~/.wave/settings.json`。 */
  settingsFile?: string
  /** 环境变量来源（测试注入，不读真实 `process.env`）。 */
  env?: Record<string, string | undefined>
  /** 日志出口；缺省写 stderr（带 ISO 时间戳）。 */
  logger?: (line: string) => void
}

/** 一个正在运行的代理实例。 */
export interface RunningProxy {
  server: Server
  host: string
  port: number
  url: string
  close(): Promise<void>
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '')
}

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** `JSON.parse` 的显式失败面：解析不了就抛带上下文的 `ProxyAuthError`。 */
function parseJsonOrThrow(text: string, message: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ProxyAuthError(message)
  }
}

/** 读 JSON 文件；不存在 / 坏 JSON ⇒ `undefined`（调用方决定这算不算错）。 */
export function readJsonFile(file: string): unknown {
  if (!existsSync(file)) return undefined
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

/**
 * 解析 JWT 的 `exp`（毫秒）。不是 JWT / 没有数字 `exp` ⇒ 0。
 *
 * 单独抽出来是为了可测：auth.json 可能不带 `SSO_TOKEN_EXPIRES_AT`（不同版本的官方客户端
 * 写法不同），这时只能从令牌本身读过期时间。
 */
export function jwtExpiryMs(token: string): number {
  try {
    const part = token.split('.')[1]
    if (part === undefined) return 0
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as unknown
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return 0
    const exp = (payload as Record<string, unknown>).exp
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : 0
  } catch {
    return 0
  }
}

/** 模型清单解析：逗号分隔、去空白、丢空项；全空/未设 ⇒ 缺省清单。 */
export function parseModelList(raw: string | undefined): string[] {
  const models = (raw ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
  return models.length > 0 ? models : [...DEFAULT_MODELS]
}

/**
 * 上游地址解析：`WAVE_SERVER_URL` 环境变量 → `settings.json` 的 `env.WAVE_SERVER_URL` → 缺省。
 * 去掉尾部斜杠（拼接 `/api/v1` 时不能出现 `//`）。
 */
export function resolveServerUrl(envValue: string | undefined, settings: unknown): string {
  const fromEnv = nonEmpty(envValue)
  if (fromEnv !== undefined) return stripTrailingSlashes(fromEnv)
  if (settings !== null && typeof settings === 'object' && !Array.isArray(settings)) {
    const env = (settings as Record<string, unknown>).env
    if (env !== null && typeof env === 'object' && !Array.isArray(env)) {
      const fromSettings = nonEmpty((env as Record<string, unknown>).WAVE_SERVER_URL as string | undefined)
      if (fromSettings !== undefined) return stripTrailingSlashes(fromSettings)
    }
  }
  return DEFAULT_SERVER_URL
}

/** 令牌过期时间（毫秒）：`SSO_TOKEN_EXPIRES_AT` → JWT `exp` → now + 5 分钟。 */
export function expiryOf(auth: WaveAuth, now = Date.now()): number {
  const declared = auth.SSO_TOKEN_EXPIRES_AT
  if (typeof declared === 'number' && declared > 0) return declared
  const token = auth.SSO_TOKEN
  if (typeof token === 'string') {
    const fromJwt = jwtExpiryMs(token)
    if (fromJwt > 0) return fromJwt
  }
  return now + 5 * 60_000
}

/** 是否该刷新：距过期不足 `marginMs`（含已过期）。 */
export function shouldRefresh(auth: WaveAuth, now = Date.now(), marginMs = REFRESH_MARGIN_MS): boolean {
  return expiryOf(auth, now) - now <= marginMs
}

/** 读 auth 文件；不存在 / 坏 JSON / 非对象 ⇒ `undefined`。 */
export function readAuthFile(file: string): WaveAuth | undefined {
  const raw = readJsonFile(file)
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  return raw as WaveAuth
}

/**
 * 读 auth 并要求有 `SSO_TOKEN`。缺文件 / 坏 JSON / 缺令牌都抛**可行动**错误
 * （提示去开一次 CodeWave IDE/CLI 完成登录）。
 */
export function loadAuth(file: string): WaveAuth {
  const auth = readAuthFile(file)
  if (auth === undefined || typeof auth.SSO_TOKEN !== 'string' || auth.SSO_TOKEN === '') {
    throw new ProxyAuthError(`找不到可用的 SSO_TOKEN：${file} 不存在或格式不对。请先打开一次 CodeWave IDE/CLI 完成登录。`)
  }
  return auth
}

/** 同目录 tmp + fsync + chmod 0600 + rename：刷新写回不能留半截 JSON、也不能有宽权限窗口。 */
export async function writeAuthAtomic(file: string, auth: WaveAuth): Promise<void> {
  const dir = dirname(file)
  await mkdir(dir, { recursive: true })
  const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify(auth, null, 2) + '\n', 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await rename(temp, file)
  } catch (error) {
    try {
      await unlink(temp)
    } catch {
      // 清理失败不吞原始 rename 错误。
    }
    throw error
  }
  try {
    const dirHandle = await open(dir, 'r')
    try {
      await dirHandle.sync()
    } finally {
      await dirHandle.close()
    }
  } catch {
    // 目录 fsync 有平台差异：文件本体已 sync，不让刷新整体失败。
  }
}

/** 缺省日志：stderr + ISO 时间戳（上游同款；子进程日志由插件转发到 `ctx.logger`）。 */
function defaultLogger(line: string): void {
  process.stderr.write(`[${new Date().toISOString()}] ${line}\n`)
}

/** 逐跳头：不转发给上游（由 Node/fetch 自己处理），也不从上游回传。 */
const HOP_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-length',
  'authorization',
  'accept-encoding',
])

const MAX_BODY_BYTES = 64 * 1024 * 1024

/** 把客户端的 `/v1/...` 映射到上游的 `/api/v1/...`；不在这个面里的路径 ⇒ `undefined`。 */
function mapPath(pathname: string): string | undefined {
  if (pathname === '/v1') return '/api/v1'
  if (pathname.startsWith('/v1/')) return '/api/v1' + pathname.slice(3)
  if (pathname === '/api/v1' || pathname.startsWith('/api/v1/')) return pathname
  return undefined
}

/**
 * 启动代理（真监听；测试传 `port: 0` 拿随机端口）。
 *
 * 端口被占时以 `EADDRINUSE` 拒绝——**这是给插件的信号**：它先探测 `/healthz`，
 * 已有健康实例就复用，不健康才 warn（见 `src/index.ts` 的 `start`）。
 */
export async function startProxy(options: ProxyOptions = {}): Promise<RunningProxy> {
  const env = options.env ?? process.env
  const host = nonEmpty(options.host) ?? nonEmpty(env.WAVE_PROXY_HOST) ?? '127.0.0.1'
  const requestedPort = options.port ?? Number(env.WAVE_PROXY_PORT ?? '8787')
  const authFile = options.authFile ?? join(homedir(), '.wave', 'auth.json')
  const settingsFile = options.settingsFile ?? join(homedir(), '.wave', 'settings.json')
  const log = options.logger ?? defaultLogger
  const gatewayKey = nonEmpty(env.WAVE_GATEWAY_KEY) ?? ''
  const models = parseModelList(env.WAVE_MODELS)

  const currentServerUrl = (): string => resolveServerUrl(env.WAVE_SERVER_URL, readJsonFile(settingsFile))

  let refreshing: Promise<string> | undefined
  let lastUserId: string | null | undefined

  /** 记最近一次见到的账号；切换时留一行日志（令牌本身不缓存）。 */
  function noteUser(auth: WaveAuth): void {
    const id =
      typeof auth.user?.id === 'string'
        ? auth.user.id
        : typeof auth.user?.email === 'string'
          ? auth.user.email
          : null
    if (lastUserId !== undefined && id !== lastUserId) {
      log(`auth: 账号已切换：${String(lastUserId)} → ${String(id)}`)
    }
    lastUserId = id
  }

  /**
   * 用 refresh_token 续期并原子写回。
   *
   * **写前重读 auth.json**：刷新请求进行中 IDE 可能换了账号或自己刷新过。此时把本次结果写回去
   * 等于用旧账号的令牌覆盖新账号——所以发现令牌已变就丢弃本次结果，直接返回文件里的新令牌。
   */
  async function doRefresh(auth: WaveAuth): Promise<string> {
    const refreshToken = nonEmpty(auth.SSO_REFRESH_TOKEN)
    if (refreshToken === undefined) {
      throw new ProxyAuthError('令牌已过期且没有 SSO_REFRESH_TOKEN，请在 CodeWave IDE/CLI 里重新登录一次')
    }
    const url = `${currentServerUrl()}/api/auth/token`
    log(`auth: refreshing token via ${url}`)
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    })
    const text = await response.text()
    if (!response.ok) {
      throw new ProxyAuthError(`刷新令牌失败 HTTP ${response.status}：${text.slice(0, 300)}`)
    }
    const payload = parseJsonOrThrow(text, '刷新令牌失败：上游返回的不是 JSON')
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new ProxyAuthError('刷新令牌失败：上游返回的不是对象')
    }
    const record = payload as Record<string, unknown>
    const token = nonEmpty(typeof record.token === 'string' ? record.token : undefined)
    if (token === undefined) throw new ProxyAuthError('刷新令牌失败：响应里没有 token 字段')

    const current = readAuthFile(authFile)
    if (
      current !== undefined &&
      typeof current.SSO_TOKEN === 'string' &&
      current.SSO_TOKEN !== auth.SSO_TOKEN
    ) {
      log('auth: auth.json 已被更新（切换账号或 IDE 自行刷新），丢弃本次刷新结果')
      noteUser(current)
      return current.SSO_TOKEN
    }

    const next: WaveAuth = { ...auth, SSO_TOKEN: token }
    const rotated = nonEmpty(typeof record.refreshToken === 'string' ? record.refreshToken : undefined)
    if (rotated !== undefined) next.SSO_REFRESH_TOKEN = rotated
    const expiresIn = record.expiresIn
    next.SSO_TOKEN_EXPIRES_AT =
      typeof expiresIn === 'number' && Number.isFinite(expiresIn)
        ? Date.now() + expiresIn * 1000
        : jwtExpiryMs(token) || Date.now() + 55 * 60_000
    const payloadUser = record.user
    if (payloadUser !== null && payloadUser !== undefined && typeof payloadUser === 'object' && !Array.isArray(payloadUser)) {
      const user = payloadUser as Record<string, unknown>
      next.user = {
        ...(typeof user.id === 'string' ? { id: user.id } : {}),
        ...(typeof user.email === 'string' ? { email: user.email } : {}),
      }
    }
    await writeAuthAtomic(authFile, next)
    noteUser(next)
    log(`auth: token refreshed, expires ${new Date(next.SSO_TOKEN_EXPIRES_AT ?? 0).toISOString()}`)
    return token
  }

  /** 取当前令牌：每请求重读 auth；距过期 ≤2 分钟或 `force` 时先刷新（并发请求共享同一次刷新）。 */
  async function getToken(force = false): Promise<string> {
    const auth = loadAuth(authFile)
    noteUser(auth)
    const token = auth.SSO_TOKEN as string
    if (!force && !shouldRefresh(auth)) return token
    if (refreshing === undefined) {
      refreshing = doRefresh(auth).finally(() => {
        refreshing = undefined
      })
    }
    return refreshing
  }

  function sendJson(response: ServerResponse, status: number, payload: unknown): void {
    const body = JSON.stringify(payload, null, 2)
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
    })
    response.end(body)
  }

  function openAiError(
    response: ServerResponse,
    status: number,
    message: string,
    type = 'proxy_error',
    code: string | null = null,
  ): void {
    sendJson(response, status, { error: { message, type, code } })
  }

  function readBody(request: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      request.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          reject(new Error('请求体超过 64MB'))
          request.destroy()
          return
        }
        chunks.push(chunk)
      })
      request.on('end', () => resolve(Buffer.concat(chunks)))
      request.on('error', reject)
    })
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const started = Date.now()
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)

    if (request.method === 'GET' && (url.pathname === '/healthz' || url.pathname === '/')) {
      let auth: Record<string, unknown>
      try {
        const current = loadAuth(authFile)
        auth = {
          hasToken: true,
          expiresAt: new Date(expiryOf(current)).toISOString(),
          user: current.user?.email ?? current.user?.id ?? null,
        }
      } catch (error) {
        auth = { hasToken: false, error: messageOf(error) }
      }
      sendJson(response, 200, {
        ok: true,
        version: PROXY_VERSION,
        upstream: currentServerUrl(),
        listening: `${host}:${boundPort}`,
        auth,
        models,
      })
      return
    }

    if (request.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
      sendJson(response, 200, {
        object: 'list',
        data: models.map((id) => ({ id, object: 'model', owned_by: 'codewave' })),
      })
      return
    }

    const upstreamPath = mapPath(url.pathname)
    if (upstreamPath === undefined) {
      openAiError(response, 404, `不支持的路径：${url.pathname}`, 'not_found')
      return
    }

    if (gatewayKey !== '') {
      const got = (request.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
      if (got !== gatewayKey) {
        openAiError(response, 401, '本地网关 key 不匹配', 'authentication_error')
        return
      }
    }

    let body: Buffer | null = null
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      try {
        body = await readBody(request)
      } catch (error) {
        openAiError(response, 413, messageOf(error))
        return
      }
    }

    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries(request.headers)) {
      if (HOP_HEADERS.has(key)) continue
      if (typeof value === 'string') headers[key] = value
    }
    headers['accept-encoding'] = 'identity'

    const upstreamUrl = currentServerUrl() + upstreamPath + url.search
    const controller = new AbortController()
    request.on('close', () => {
      if (!response.writableEnded) controller.abort()
    })

    let attempt = 0
    for (;;) {
      attempt += 1
      let token: string | undefined
      try {
        token = await getToken(attempt > 1)
      } catch (error) {
        log(`auth: ERROR ${messageOf(error)}`)
        openAiError(response, 502, messageOf(error), 'authentication_error')
        return
      }
      if (token === undefined) return

      let upstream: Response | undefined
      try {
        upstream = await fetch(upstreamUrl, {
          method: request.method,
          headers: { ...headers, authorization: `Bearer ${token}` },
          body: body !== null && body.length > 0 ? body : undefined,
          signal: controller.signal,
          redirect: 'follow',
        })
      } catch (error) {
        if (controller.signal.aborted) return
        log(`proxy: ERROR ${request.method ?? 'GET'} ${upstreamPath}: ${messageOf(error)}`)
        openAiError(response, 502, `上游请求失败：${messageOf(error)}`, 'upstream_error')
        return
      }
      if (upstream === undefined) return

      if (upstream.status === 401 && attempt === 1) {
        log('proxy: 401 from upstream, forcing token refresh and retrying')
        await upstream.body?.cancel().catch(() => undefined)
        continue
      }

      const outHeaders: Record<string, string> = {}
      for (const [key, value] of upstream.headers.entries()) {
        if (['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(key)) continue
        outHeaders[key] = value
      }
      outHeaders['x-codewave-gateway'] = `v${PROXY_VERSION}`
      response.writeHead(upstream.status, outHeaders)

      if (upstream.body !== null) {
        const stream = Readable.fromWeb(upstream.body)
        stream.on('error', (error: Error) => {
          log(`proxy: stream error: ${messageOf(error)}`)
          response.destroy(error)
        })
        stream.pipe(response)
      } else {
        response.end()
      }

      log(
        `proxy: ${request.method ?? 'GET'} ${upstreamPath} -> ${upstream.status} ${Date.now() - started}ms` +
          (attempt > 1 ? ` (retry ${attempt - 1})` : ''),
      )
      return
    }
  }

  let boundPort = requestedPort
  const server: Server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      log(`proxy: UNHANDLED ${messageOf(error)}`)
      if (!response.headersSent) openAiError(response, 500, messageOf(error), 'proxy_error')
      else response.destroy()
    })
  })

  boundPort = await new Promise<number>((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(error)
    }
    server.once('error', onError)
    server.listen(requestedPort, host, () => {
      server.off('error', onError)
      const address = server.address()
      resolve(address !== null && typeof address === 'object' ? address.port : requestedPort)
    })
  })

  log(`server: codewave-gateway v${PROXY_VERSION} listening on http://${host}:${boundPort}`)
  log(`server: upstream: ${currentServerUrl()}/api/v1`)
  try {
    const auth = loadAuth(authFile)
    log(`server: token loaded (expires ${new Date(expiryOf(auth)).toISOString()})`)
  } catch (error) {
    log(`server: WARN ${messageOf(error)}`)
  }

  const close = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }

  return { server, host, port: boundPort, url: `http://${host}:${boundPort}`, close }
}

/** 被直接执行（`node src/proxy.ts`）时启动服务；被 import 时什么都不做。 */
const isMainModule = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMainModule) {
  try {
    const running = await startProxy()
    const shutdown = (signal: NodeJS.Signals): void => {
      defaultLogger(`server: received ${signal}, shutting down`)
      void running.close().then(() => process.exit(0))
      setTimeout(() => process.exit(0), 1500).unref()
    }
    process.on('SIGINT', () => shutdown('SIGINT'))
    process.on('SIGTERM', () => shutdown('SIGTERM'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      // 端口已被占用：通常说明已经有一个网关实例在跑，直接退出，调用方会复用那个实例。
      defaultLogger('server: 端口已被占用，已有网关在运行，本实例退出')
      process.exit(0)
    }
    defaultLogger(`server: ERROR ${messageOf(error)}`)
    process.exit(1)
  }
}
