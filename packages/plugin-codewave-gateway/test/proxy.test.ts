/**
 * 本地 OpenAI 兼容代理（`src/proxy.ts`）的判据。
 *
 * 全部**真起服务**：真 http server（临时端口）+ 假上游 http server + 临时 auth 文件，
 * 不依赖真实的 `~/.wave`。重点钉住四件「静默失效会很难查」的事：
 * ① 真令牌**不出现在任何响应里**（令牌只在本机代理进程内存）；
 * ② 每请求重读 auth.json（换账号下一请求生效）；
 * ③ 刷新令牌后**原子写回**，且刷新期间 auth.json 被改时**丢弃本次结果**；
 * ④ 上游不可见的头不透传、客户端 Authorization 被替换成真令牌。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  DEFAULT_MODELS,
  DEFAULT_SERVER_URL,
  expiryOf,
  jwtExpiryMs,
  loadAuth,
  parseModelList,
  resolveServerUrl,
  shouldRefresh,
  startProxy,
  writeAuthAtomic,
  type ProxyAuthError,
  type RunningProxy,
  type WaveAuth,
} from '../src/proxy.ts'
import { closeServer, healthy, listen, removeDir, tempDir } from './helpers.ts'

interface CapturedRequest {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: string
}

interface Upstream {
  url: string
  server: Server
  requests: CapturedRequest[]
  tokenCalls: () => CapturedRequest[]
  close: () => Promise<void>
}

interface UpstreamOptions {
  /** 自定义 token 端点响应体。 */
  tokenResponse?: Record<string, unknown>
  /** 先于内置路由执行；返回 true 表示已处理。 */
  onRequest?: (req: IncomingMessage, body: string, res: ServerResponse) => boolean | Promise<boolean>
}

/** 假上游：`/api/auth/token` + 其余路径回固定 JSON。 */
async function startUpstream(options: UpstreamOptions = {}): Promise<Upstream> {
  const requests: CapturedRequest[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      void (async () => {
        const body = Buffer.concat(chunks).toString('utf8')
        requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body })
        if (options.onRequest !== undefined && (await options.onRequest(req, body, res))) return
        if (req.url === '/api/auth/token') {
          const payload = options.tokenResponse ?? {
            token: 'refreshed-token',
            refreshToken: 'refreshed-refresh',
            expiresIn: 3600,
            user: { id: 'u1', email: 'refreshed@example.com' },
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify(payload))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'chatcmpl-test', object: 'chat.completion', choices: [] }))
      })()
    })
  })
  const port = await listen(server)
  return {
    url: `http://127.0.0.1:${port}`,
    server,
    requests,
    tokenCalls: () => requests.filter((r) => r.url === '/api/auth/token'),
    close: () => closeServer(server),
  }
}

const proxies: RunningProxy[] = []
const upstreams: Upstream[] = []
const dirs: string[] = []

afterEach(async () => {
  for (const proxy of proxies.splice(0)) await proxy.close().catch(() => undefined)
  for (const upstream of upstreams.splice(0)) await upstream.close().catch(() => undefined)
  for (const dir of dirs.splice(0)) await removeDir(dir)
})

/** 一个「远未过期」的 auth 形状。 */
function authOf(over: Partial<WaveAuth> = {}): WaveAuth {
  return {
    user: { id: 'u-1', email: 'user@example.com' },
    SSO_TOKEN: 'real-token',
    SSO_REFRESH_TOKEN: 'refresh-token',
    SSO_TOKEN_EXPIRES_AT: Date.now() + 3_600_000,
    ...over,
  }
}

async function writeAuth(file: string, auth: WaveAuth): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(auth, null, 2) + '\n', { mode: 0o600 })
}

interface Launched {
  proxy: RunningProxy
  dir: string
  authFile: string
}

/** 起一个代理实例（临时端口），可选写入 auth 文件（`auth: null` = 不写）。 */
async function launch(
  upstream: Upstream | undefined,
  options: { auth?: WaveAuth | null; env?: Record<string, string | undefined> } = {},
): Promise<Launched> {
  const dir = await tempDir()
  dirs.push(dir)
  const authFile = join(dir, '.wave', 'auth.json')
  const settingsFile = join(dir, '.wave', 'settings.json')
  const auth = options.auth === undefined ? authOf() : options.auth
  if (auth !== null) await writeAuth(authFile, auth)
  const env = options.env ?? (upstream === undefined ? {} : { WAVE_SERVER_URL: upstream.url })
  const proxy = await startProxy({
    port: 0,
    authFile,
    settingsFile,
    env,
    logger: () => undefined,
  })
  proxies.push(proxy)
  return { proxy, dir, authFile }
}

function jsonBody<T>(value: unknown): T {
  return value as T
}

interface HealthzBody {
  ok: boolean
  version: string
  upstream: string
  listening: string
  auth: { hasToken: boolean; expiresAt?: string; user?: string | null; error?: string }
  models: string[]
}

interface ModelsBody {
  object: string
  data: { id: string; object: string; owned_by: string }[]
}

interface ErrorBody {
  error: { message: string; type: string; code: string | null }
}

/** 取一条上游收到的请求，没收到就让断言点名失败。 */
function hit(upstream: Upstream, predicate: (r: CapturedRequest) => boolean): CapturedRequest {
  const found = upstream.requests.find(predicate)
  if (found === undefined) throw new Error(`上游没有收到匹配的请求；已收到：${upstream.requests.map((r) => r.url).join(', ')}`)
  return found
}

function jwt(payload: Record<string, unknown>): string {
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'none', typ: 'JWT' })}.${part(payload)}.signature`
}

describe('纯函数', () => {
  it('jwt 过期解析：合法 exp 取毫秒；非 JWT / 无 exp ⇒ 0', () => {
    expect(jwtExpiryMs(jwt({ exp: 1_700_000_000 }))).toBe(1_700_000_000_000)
    expect(jwtExpiryMs('not-a-jwt')).toBe(0)
    expect(jwtExpiryMs('a.b.c')).toBe(0)
    expect(jwtExpiryMs(jwt({ sub: 'no-exp' }))).toBe(0)
  })

  it('模型清单解析：缺省回落默认表；逗号分隔、去空白、丢空项', () => {
    expect(parseModelList(undefined)).toEqual([...DEFAULT_MODELS])
    expect(parseModelList('')).toEqual([...DEFAULT_MODELS])
    expect(parseModelList(' a, b ,,c ')).toEqual(['a', 'b', 'c'])
  })

  it('服务端 URL 解析：env 优先 → settings.env.WAVE_SERVER_URL → 默认；尾部斜杠去掉', () => {
    expect(resolveServerUrl('https://env.example///', { env: { WAVE_SERVER_URL: 'https://settings.example' } })).toBe('https://env.example')
    expect(resolveServerUrl(undefined, { env: { WAVE_SERVER_URL: 'https://settings.example/' } })).toBe('https://settings.example')
    expect(resolveServerUrl(undefined, {})).toBe(DEFAULT_SERVER_URL)
    expect(resolveServerUrl(undefined, null)).toBe(DEFAULT_SERVER_URL)
    expect(resolveServerUrl('   ', { env: { WAVE_SERVER_URL: 'https://settings.example' } })).toBe('https://settings.example')
  })

  it('过期时间：SSO_TOKEN_EXPIRES_AT 优先 → JWT exp → now+5min', () => {
    const now = 1_000_000
    expect(expiryOf({ SSO_TOKEN: jwt({ exp: 9 }), SSO_TOKEN_EXPIRES_AT: 123_456 }, now)).toBe(123_456)
    expect(expiryOf({ SSO_TOKEN: jwt({ exp: 9 }) }, now)).toBe(9_000)
    expect(expiryOf({}, now)).toBe(now + 5 * 60_000)
  })

  it('刷新判定：距过期 ≤2 分钟才刷', () => {
    const now = Date.now()
    expect(shouldRefresh({ SSO_TOKEN_EXPIRES_AT: now - 1 }, now)).toBe(true)
    expect(shouldRefresh({ SSO_TOKEN_EXPIRES_AT: now + 60_000 }, now)).toBe(true)
    expect(shouldRefresh({ SSO_TOKEN_EXPIRES_AT: now + 10 * 60_000 }, now)).toBe(false)
  })

  it('loadAuth：文件缺失 / 坏 JSON / 缺 SSO_TOKEN 都抛可行动错误（NO_AUTH）', async () => {
    const dir = await tempDir()
    dirs.push(dir)
    const missing = join(dir, 'auth.json')
    let first: unknown
    try {
      loadAuth(missing)
    } catch (error) {
      first = error
    }
    expect(first).toBeInstanceOf(Error)
    expect((first as ProxyAuthError).code).toBe('NO_AUTH')
    expect(String((first as Error).message)).toContain('登录')

    const bad = join(dir, 'bad.json')
    await writeFile(bad, '{oops')
    expect(() => loadAuth(bad)).toThrow(/登录/)

    const noToken = join(dir, 'no-token.json')
    await writeFile(noToken, JSON.stringify({ user: { id: 'u' } }))
    expect(() => loadAuth(noToken)).toThrow(/SSO_TOKEN/)
  })

  it('writeAuthAtomic：自动建父目录、0600、不留 tmp', async () => {
    const dir = await tempDir()
    dirs.push(dir)
    const file = join(dir, 'nested', 'auth.json')
    await writeAuthAtomic(file, authOf({ SSO_TOKEN: 'written-token' }))
    const parsed = JSON.parse(await readFile(file, 'utf8')) as WaveAuth
    expect(parsed.SSO_TOKEN).toBe('written-token')
    const mode = (await stat(file)).mode & 0o777
    expect(mode).toBe(0o600)
    const left = (await readdir(dirname(file))).filter((name) => name.endsWith('.tmp'))
    expect(left).toEqual([])
  })
})

describe('/healthz 与 /v1/models', () => {
  it('healthz 形状包含过期时间/账号/模型清单，且**绝不回显令牌**', async () => {
    const upstream = await startUpstream()
    upstreams.push(upstream)
    const { proxy } = await launch(upstream)

    const response = await fetch(`${proxy.url}/healthz`)
    expect(response.status).toBe(200)
    const body = jsonBody<HealthzBody>(await response.json())
    expect(body.ok).toBe(true)
    expect(body.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(body.upstream).toBe(upstream.url)
    expect(body.listening).toBe(`127.0.0.1:${proxy.port}`)
    expect(body.auth.hasToken).toBe(true)
    expect(body.auth.user).toBe('user@example.com')
    expect(typeof body.auth.expiresAt).toBe('string')
    expect(new Date(body.auth.expiresAt ?? '').getTime()).toBeGreaterThan(Date.now())
    expect(body.models).toEqual([...DEFAULT_MODELS])

    const text = JSON.stringify(body)
    expect(text).not.toContain('real-token')
    expect(text).not.toContain('refresh-token')
  })

  it('/v1/models 回 OpenAI list 形状，模型来自 WAVE_MODELS', async () => {
    const upstream = await startUpstream()
    upstreams.push(upstream)
    const { proxy } = await launch(upstream, { env: { WAVE_SERVER_URL: upstream.url, WAVE_MODELS: 'm-a, m-b' } })
    const response = await fetch(`${proxy.url}/v1/models`)
    expect(response.status).toBe(200)
    const body = jsonBody<ModelsBody>(await response.json())
    expect(body.object).toBe('list')
    expect(body.data.map((model) => model.id)).toEqual(['m-a', 'm-b'])
    expect(body.data[0]?.owned_by).toBe('codewave')
  })
})

describe('chat completions 透传', () => {
  it('普通 JSON：透传状态/体，Authorization 换成真令牌，客户端 key 不透传', async () => {
    const upstream = await startUpstream()
    upstreams.push(upstream)
    const { proxy } = await launch(upstream)

    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer codewave-local', 'x-client-note': 'keep-me' },
      body: JSON.stringify({ model: 'dsh-flash', messages: [{ role: 'user', content: 'hi' }] }),
    })
    expect(response.status).toBe(200)
    expect(jsonBody<{ id: string }>(await response.json()).id).toBe('chatcmpl-test')
    expect(response.headers.get('x-codewave-gateway')).toMatch(/^v\d+\.\d+\.\d+$/)

    const request = hit(upstream, (r) => r.url.startsWith('/api/v1/chat/completions'))
    expect(request.headers.authorization).toBe('Bearer real-token')
    expect(request.headers['x-client-note']).toBe('keep-me')
    expect(JSON.stringify(request.headers)).not.toContain('codewave-local')
    expect(JSON.parse(request.body)).toMatchObject({ model: 'dsh-flash' })
  })

  it('SSE：上游字节原样流式透传（model 顺序与 [DONE] 都在）', async () => {
    const upstream = await startUpstream({
      onRequest: (req, _body, res) => {
        if (!(req.url ?? '').startsWith('/api/v1/chat/completions')) return false
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.write('data: {"choices":[{"delta":{"content":"你"}}]}\n\n')
        setTimeout(() => {
          res.write('data: [DONE]\n\n')
          res.end()
        }, 5)
        return true
      },
    })
    upstreams.push(upstream)
    const { proxy } = await launch(upstream)

    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'dsh-flash', stream: true }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const text = await response.text()
    expect(text).toContain('data: {"choices":[{"delta":{"content":"你"}}]}')
    expect(text).toContain('data: [DONE]')
  })

  it('每请求重读 auth.json：换账号后下一个请求就用新令牌', async () => {
    const upstream = await startUpstream()
    upstreams.push(upstream)
    const { proxy, authFile } = await launch(upstream, { auth: authOf({ SSO_TOKEN: 'token-a' }) })

    async function chat(): Promise<string | undefined> {
      const response = await fetch(`${proxy.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'm', messages: [] }),
      })
      expect(response.status).toBe(200)
      return upstream.requests.filter((r) => r.url.startsWith('/api/v1/chat/completions')).at(-1)?.headers.authorization
    }

    expect(await chat()).toBe('Bearer token-a')
    await writeAuth(authFile, authOf({ SSO_TOKEN: 'token-b' }))
    expect(await chat()).toBe('Bearer token-b')
  })

  it('缺 auth.json：chat 502 + 可行动提示；healthz 如实说 hasToken=false', async () => {
    const upstream = await startUpstream()
    upstreams.push(upstream)
    const { proxy } = await launch(upstream, { auth: null })

    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'm', messages: [] }),
    })
    expect(response.status).toBe(502)
    const body = jsonBody<ErrorBody>(await response.json())
    expect(body.error.type).toBe('authentication_error')
    expect(body.error.message).toContain('SSO_TOKEN')
    expect(body.error.message).toContain('登录')

    const health = await fetch(`${proxy.url}/healthz`)
    const healthBody = jsonBody<HealthzBody>(await health.json())
    expect(healthBody.auth.hasToken).toBe(false)
    expect(healthBody.auth.error).toContain('登录')
    expect(upstream.requests).toHaveLength(0)
  })
})

describe('令牌刷新', () => {
  it('过期令牌：刷新 → 上游用新令牌；auth.json 原子更新（0600、无 tmp）', async () => {
    const upstream = await startUpstream()
    upstreams.push(upstream)
    const expired = authOf({ SSO_TOKEN: 'stale-token', SSO_TOKEN_EXPIRES_AT: Date.now() - 1_000 })
    const { proxy, authFile } = await launch(upstream, { auth: expired })

    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'm', messages: [] }),
    })
    expect(response.status).toBe(200)

    expect(upstream.tokenCalls()).toHaveLength(1)
    const tokenCall = upstream.tokenCalls()[0]
    expect(JSON.parse(tokenCall?.body ?? '{}')).toEqual({ grant_type: 'refresh_token', refresh_token: 'refresh-token' })
    expect(hit(upstream, (r) => r.url.startsWith('/api/v1/chat/completions')).headers.authorization).toBe('Bearer refreshed-token')

    const saved = JSON.parse(await readFile(authFile, 'utf8')) as WaveAuth
    expect(saved.SSO_TOKEN).toBe('refreshed-token')
    expect(saved.SSO_REFRESH_TOKEN).toBe('refreshed-refresh')
    expect(typeof saved.SSO_TOKEN_EXPIRES_AT).toBe('number')
    expect(saved.SSO_TOKEN_EXPIRES_AT ?? 0).toBeGreaterThan(Date.now())
    expect(saved.user).toEqual({ id: 'u1', email: 'refreshed@example.com' })
    expect((await stat(authFile)).mode & 0o777).toBe(0o600)
    expect((await readdir(dirname(authFile))).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('刷新期间 auth.json 被 IDE 改掉 ⇒ 丢弃本次刷新结果，用别人写进去的令牌', async () => {
    let authFile = ''
    let upstream: Upstream | undefined
    upstream = await startUpstream({
      onRequest: async (req) => {
        if (req.url !== '/api/auth/token') return false
        // 模拟 IDE 在刷新请求进行中换账号：auth.json 已被写成另一个令牌
        await writeAuth(authFile, authOf({ SSO_TOKEN: 'ide-token' }))
        return false // 继续走内置 token 响应（proxy-token）
      },
      tokenResponse: { token: 'proxy-token', refreshToken: 'proxy-refresh', expiresIn: 3600 },
    })
    upstreams.push(upstream)
    const expired = authOf({ SSO_TOKEN: 'stale-token', SSO_TOKEN_EXPIRES_AT: Date.now() - 1_000 })
    const launched = await launch(upstream, { auth: expired })
    authFile = launched.authFile

    const response = await fetch(`${launched.proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'm', messages: [] }),
    })
    expect(response.status).toBe(200)
    expect(hit(upstream, (r) => r.url.startsWith('/api/v1/chat/completions')).headers.authorization).toBe('Bearer ide-token')

    const saved = JSON.parse(await readFile(authFile, 'utf8')) as WaveAuth
    expect(saved.SSO_TOKEN).toBe('ide-token')
    expect(saved.SSO_REFRESH_TOKEN).toBe('refresh-token') // 用户那份没被刷新结果覆盖
  })

  it('没有 refresh_token 且令牌过期：502 + 让用户重新登录', async () => {
    const upstream = await startUpstream()
    upstreams.push(upstream)
    const expired = authOf({ SSO_REFRESH_TOKEN: '', SSO_TOKEN_EXPIRES_AT: Date.now() - 1_000 })
    const { proxy } = await launch(upstream, { auth: expired })
    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'm', messages: [] }),
    })
    expect(response.status).toBe(502)
    const body = jsonBody<ErrorBody>(await response.json())
    expect(body.error.message).toContain('重新登录')
    expect(upstream.requests).toHaveLength(0)
  })
})

describe('本地 key 与路由边界', () => {
  it('WAVE_GATEWAY_KEY：缺/错 key ⇒ 401；正确 ⇒ 透传（healthz 不受限）', async () => {
    const upstream = await startUpstream()
    upstreams.push(upstream)
    const { proxy } = await launch(upstream, { env: { WAVE_SERVER_URL: upstream.url, WAVE_GATEWAY_KEY: 'local-secret' } })

    expect((await fetch(`${proxy.url}/healthz`)).status).toBe(200)

    const body = JSON.stringify({ model: 'm', messages: [] })
    const missing = await fetch(`${proxy.url}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    expect(missing.status).toBe(401)
    expect(jsonBody<ErrorBody>(await missing.json()).error.type).toBe('authentication_error')

    const wrong = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer nope' },
      body,
    })
    expect(wrong.status).toBe(401)

    const ok = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer local-secret' },
      body,
    })
    expect(ok.status).toBe(200)
    expect(hit(upstream, (r) => r.url.startsWith('/api/v1/chat/completions')).headers.authorization).toBe('Bearer real-token')
    expect(JSON.stringify(upstream.requests)).not.toContain('local-secret')
  })

  it('未知路径 ⇒ 404 OpenAI 错误形状', async () => {
    const upstream = await startUpstream()
    upstreams.push(upstream)
    const { proxy } = await launch(upstream)
    const response = await fetch(`${proxy.url}/definitely-not-a-route`)
    expect(response.status).toBe(404)
    const body = jsonBody<ErrorBody>(await response.json())
    expect(body.error.type).toBe('not_found')
    expect(body.error.message).toContain('/definitely-not-a-route')
  })

  it('端口已被占用 ⇒ startProxy 以 EADDRINUSE 拒绝（调用方据此探测已有实例）', async () => {
    const upstream = await startUpstream()
    upstreams.push(upstream)
    const { proxy, authFile } = await launch(upstream)
    const dir = await tempDir()
    dirs.push(dir)

    let failure: unknown
    try {
      await startProxy({
        port: proxy.port,
        authFile,
        settingsFile: join(dir, 'settings.json'),
        env: { WAVE_SERVER_URL: upstream.url },
        logger: () => undefined,
      })
    } catch (error) {
      failure = error
    }
    expect((failure as NodeJS.ErrnoException | undefined)?.code).toBe('EADDRINUSE')
  })

  it('缺省只绑 127.0.0.1（host 与 url 一致）', async () => {
    const upstream = await startUpstream()
    upstreams.push(upstream)
    const { proxy } = await launch(upstream)
    expect(proxy.host).toBe('127.0.0.1')
    expect(proxy.url).toBe(`http://127.0.0.1:${proxy.port}`)
    expect(await healthy(proxy.url)).toBe(true)
  })
})
