import { mkdtemp, rm } from 'node:fs/promises'
import { connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoFetch, createDaluoServer, evaluateTrust, resolvePublicTrust, SESSION_COOKIE, signSession } from '../src/server.ts'

/**
 * **跨源 API 面**（`spec/web-transport-api-plane.md`，2026-12-02）：对外模式下，受信浏览器源用 Bearer 直连。
 *
 * 拓扑照下游平台的实物：前端在 `qtp.<ingress>`、沙箱在 `qtp-sandbox-<id>.<ingress>`——同一注册域 ⇒ 浏览器标
 * `Sec-Fetch-Site: same-site`（不是 cross-site）。修前主链路整条 403（`Origin 不是声明的公开源`）。
 *
 * 这一层错了的后果与围栏同级（agent 能执行命令与写文件），所以每条判据都带阴性样本：
 * 未声明的源照旧 403、cookie 在 API 面一律不算、Host 判据不放宽、cross-site 仍拒、无 Origin 的服务间调用不变。
 */

const TOKEN = 't'.repeat(40)
const PUBLIC_ORIGIN = 'https://qtp-sandbox-1.demo.corp'
const FRONT = 'https://qtp.demo.corp'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-api-plane-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function mockLlm(): LlmClient {
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => new Response(
    JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )) as unknown as typeof fetch)
}

/** 对外模式声明：公开源 = 沙箱自己的源；`apiOrigins` = 受信的前端源（不给 = 没有声明 API 面）。 */
const 声明 = (apiOrigins?: string) =>
  resolvePublicTrust({ origin: PUBLIC_ORIGIN, hostSuffix: '.demo.corp', ...(apiOrigins === undefined ? {} : { apiOrigins }) })!
const 受信 = 声明(FRONT)

/** 一枚**有效**的 daluo cookie（API 面必须无视它）。 */
const 有效cookie = (): string => `${SESSION_COOKIE}=${signSession(TOKEN, 'sid-probe', Date.now(), 60_000)}`

const 前端 = { origin: FRONT, 'sec-fetch-site': 'same-site' }
const bearer = { authorization: `Bearer ${TOKEN}` }
const host = (p = 受信): string => p.host
/** seam 请求：Host 钉成公开主机（可覆盖），其余头原样。 */
const req = (path: string, headers: Record<string, string>, method = 'GET', p = 受信): Request =>
  new Request(`https://${host(p)}${path}`, { method, headers: { host: host(p), ...headers } })

async function seam(p: ReturnType<typeof 声明> | undefined) {
  const cwd = await tempDir()
  return createDaluoFetch({ llm: mockLlm(), cwd, guardian: false, configHome: join(cwd, 'cfg'), trust: p, launchToken: TOKEN })
}

/** CORS 头的断言（每个 API 面响应都要满足）。 */
function expectCors(res: Response, origin = FRONT): void {
  expect(res.headers.get('access-control-allow-origin'), 'Allow-Origin 回显命中的受信源').toBe(origin)
  expect(res.headers.get('vary')?.toLowerCase(), 'Vary 要带 Origin（缓存键不能跨源复用）').toContain('origin')
  expect(res.headers.get('access-control-expose-headers'), 'Expose-Headers：x-daluo-*（成本为零，防以后）').toBe('x-daluo-bytes, x-daluo-excluded')
  expect(res.headers.get('access-control-allow-credentials'), '不设 Allow-Credentials（API 面没有 cookie）').toBeNull()
}

describe('跨源 API 面（spec/web-transport-api-plane.md）', () => {
  it('[AC-1] ★ 同站子域 + Bearer：Origin 在受信列表里 ⇒ 放行并判为 API 面（修前 403「不是声明的公开源」）', async () => {
    const h = await seam(受信)
    try {
      const res = await h.fetch(req('/sessions', { ...前端, ...bearer }))
      expect(res.status).toBe(200)
      expect(((await res.json()) as { sessions: unknown[] }).sessions).toEqual([])
      // 纯函数那一半：围栏给出的是「API 面」这个标记，派发层靠它切凭据与 CORS
      expect(evaluateTrust({ host: host(), origin: FRONT, secFetchSite: 'same-site' }, 受信)).toEqual({ ok: true, plane: 'api' })
    } finally {
      await h.close()
    }
  })

  it('[AC-2] ★ API 面只认 Bearer：有效 cookie 不算数（没 Bearer ⇒ 401；cookie + Bearer 打 cookie 档路由 ⇒ 401）', async () => {
    const h = await seam(受信)
    try {
      const 只cookie = await h.fetch(req('/sessions', { ...前端, cookie: 有效cookie() }))
      expect(只cookie.status, '只带 cookie：API 面不认环境凭据').toBe(401)
      expectCors(只cookie)
      // `/mods` 是 `auth: 'cookie'`：界面面上这枚 cookie 能进（见 AC-9），API 面上 cookie 被忽略、
      // 剩下的 Bearer 又满足不了 cookie 档 ⇒ 401（不用特判，但 spec 里写明免得被当 bug 报回来）
      const 都带 = await h.fetch(req('/mods', { ...前端, ...bearer, cookie: 有效cookie() }))
      expect(都带.status, 'cookie + Bearer 打 cookie 档路由').toBe(401)
    } finally {
      await h.close()
    }
  })

  it('[AC-3] ★ API 面每个响应都带 CORS 头（200 / 401 / 404），不设 Allow-Credentials，Expose x-daluo-*', async () => {
    const h = await seam(受信)
    try {
      expectCors(await h.fetch(req('/sessions', { ...前端, ...bearer })))
      expectCors(await h.fetch(req('/sessions', { ...前端 }))) // 401 也要带：否则浏览器只看得到「网络错误」
      expectCors(await h.fetch(req('/nope/nope', { ...前端, ...bearer }))) // 404 也要带
    } finally {
      await h.close()
    }
  })

  it('[AC-3] ★ 围栏失败（Host 不在允许集）的 403 也带 CORS 头（否则浏览器只看到「网络错误」）', async () => {
    const h = await seam(受信)
    try {
      const res = await h.fetch(new Request('http://10.9.8.7:3000/sessions', { headers: { host: '10.9.8.7:3000', ...前端, ...bearer } }))
      expect(res.status, 'Host 判据没被 API 面放宽').toBe(403)
      expectCors(res, FRONT)
      // 对照：非受信源的 403 不带 CORS（不泄漏给任意网页）
      const 未受信 = await h.fetch(new Request(`http://${host()}/sessions`, { headers: { host: host(), origin: 'https://evil.example.net', ...bearer } }))
      expect(未受信.status).toBe(403)
      expect(未受信.headers.get('access-control-allow-origin')).toBeNull()
    } finally {
      await h.close()
    }
  })

  it('[AC-4] ★ 预检：OPTIONS + 受信 Origin + Host 合法 ⇒ 204 + Allow-Methods / Allow-Headers / Max-Age 600（真 HTTP 裸 socket）', async () => {
    const cwd = await tempDir()
    const server = createDaluoServer({ llm: mockLlm(), cwd, guardian: false, configHome: join(cwd, 'cfg'), trust: 受信, launchToken: TOKEN })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as AddressInfo).port
    const raw = (lines: string[]): Promise<string> => new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => { socket.write(lines.join('\r\n') + '\r\n\r\n') })
      let out = ''
      socket.on('data', (d: Buffer) => { out += d.toString('utf8') })
      socket.on('end', () => resolve(out))
      socket.on('error', reject)
    })
    try {
      // 浏览器的预检原样：没有 cookie、没有 Authorization
      const 预检 = await raw([
        'OPTIONS /chat HTTP/1.1',
        `Host: ${host()}`,
        'Connection: close',
        `Origin: ${FRONT}`,
        'Sec-Fetch-Site: same-site',
        'Access-Control-Request-Method: POST',
        'Access-Control-Request-Headers: authorization,content-type',
      ])
      const [状态行, ...头] = 预检.split('\r\n')
      expect(状态行).toBe('HTTP/1.1 204 No Content')
      const 头表 = new Map(头.filter((l) => l.includes(': ')).map((l) => { const i = l.indexOf(': '); return [l.slice(0, i).toLowerCase(), l.slice(i + 2)] as const }))
      expect(头表.get('access-control-allow-origin')).toBe(FRONT)
      expect(头表.get('access-control-allow-methods')).toContain('POST')
      expect(头表.get('access-control-allow-methods')).toContain('GET')
      expect(头表.get('access-control-allow-headers')).toBe('authorization, content-type')
      expect(头表.get('access-control-max-age'), '不加就每次 fetch 前多一轮 OPTIONS').toBe('600')
      expect(头表.has('access-control-allow-credentials')).toBe(false)
      // seam 那一半：不是预检的 OPTIONS（没带 Access-Control-Request-Method）照旧走表——「授权先于 404」⇒ 401（带 CORS）
      const h = await seam(受信)
      try {
        const 非预检 = await h.fetch(req('/chat', { ...前端 }, 'OPTIONS'))
        expect(非预检.status).toBe(401)
        expectCors(非预检)
        // 没声明请求头的预检：给缺省清单
        const 缺省 = await h.fetch(req('/chat', { ...前端, 'access-control-request-method': 'POST' }, 'OPTIONS'))
        expect(缺省.status).toBe(204)
        expect(缺省.headers.get('access-control-allow-headers')).toBe('authorization, content-type, last-event-id')
      } finally {
        await h.close()
      }
    } finally {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('[AC-5] ★ 未声明的源 403（文案与改动前逐字相同）；cross-site 即便 Origin 在列表里也 403', async () => {
    const h = await seam(受信)
    try {
      for (const origin of ['https://qtp-sandbox-2.demo.corp', 'https://evil.example.net']) {
        const res = await h.fetch(req('/sessions', { origin, 'sec-fetch-site': 'same-site', ...bearer }))
        expect(res.status, origin).toBe(403)
        expect(((await res.json()) as { error: string }).error, '改前的原文').toBe(`Origin（${origin}）不是声明的公开源（${PUBLIC_ORIGIN}）`)
        expect(res.headers.get('access-control-allow-origin'), '没进 API 面就没有 CORS 头').toBeNull()
      }
      // 用户 2026-12-02 明确保留：真跨站页面必须挡，受信源也不例外
      const 跨站 = await h.fetch(req('/sessions', { origin: FRONT, 'sec-fetch-site': 'cross-site', ...bearer }))
      expect(跨站.status).toBe(403)
      expect(((await 跨站.json()) as { error: string }).error).toBe('Sec-Fetch-Site: cross-site')
    } finally {
      await h.close()
    }
  })

  it('[AC-6] ★ /auth 只在界面面：API 面 POST / GET /auth ⇒ 403；/health 照常 200 并带 CORS 头', async () => {
    const h = await seam(受信)
    try {
      for (const [method, path] of [['POST', '/auth'], ['GET', '/auth?token=x']] as const) {
        const res = await h.fetch(req(path, { ...前端, ...bearer, 'content-type': 'application/json' }, method))
        expect(res.status, `${method} ${path}`).toBe(403)
        expect(((await res.json()) as { error: string }).error).toContain('界面面')
      }
      const 健康 = await h.fetch(req('/health', { ...前端 }))
      expect(健康.status).toBe(200)
      expectCors(健康)
    } finally {
      await h.close()
    }
  })

  it('[AC-7] ★ 没声明受信源 ⇒ 同一个源照旧 403；本机模式（无策略）判据与改动前逐字相同', async () => {
    const 没声明 = await seam(声明())
    try {
      const res = await 没声明.fetch(req('/sessions', { ...前端, ...bearer }, 'GET', 声明()))
      expect(res.status).toBe(403)
      expect(((await res.json()) as { error: string }).error).toBe(`Origin（${FRONT}）不是声明的公开源（${PUBLIC_ORIGIN}）`)
    } finally {
      await 没声明.close()
    }
    // 本机模式：没有 API 面；Origin 必须 loopback 且与 Host 严格同源（原有判据）
    expect(evaluateTrust({ host: '127.0.0.1:3000', origin: FRONT, secFetchSite: 'same-site' })).toEqual({ ok: false, status: 403, reason: `Origin 不是 loopback（${FRONT}）` })
    expect(evaluateTrust({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', secFetchSite: 'same-site' })).toEqual({ ok: true })
    const 本机 = await seam(undefined)
    try {
      expect((await 本机.fetch(new Request('http://127.0.0.1:3000/sessions', { headers: { host: '127.0.0.1:3000', origin: FRONT, ...bearer } }))).status).toBe(403)
    } finally {
      await 本机.close()
    }
  })

  it('[AC-8] ★ 声明校验：只声明受信源 ⇒ 抛；非法项（带路径/查询、非 http(s)、含 *、等于公开源）⇒ 抛并点名那个值', () => {
    expect(() => resolvePublicTrust({ apiOrigins: FRONT })).toThrow(/DALUO_SERVE_TRUSTED_ORIGINS/)
    expect(() => resolvePublicTrust({ apiOrigins: FRONT })).toThrow(/DALUO_SERVE_PUBLIC_ORIGIN/)
    for (const bad of ['https://qtp.demo.corp/x', 'https://qtp.demo.corp?a=1', 'https://qtp.demo.corp#f', 'ftp://qtp.demo.corp', 'https://*.demo.corp', 'qtp.demo.corp', 'not a url']) {
      expect(() => resolvePublicTrust({ origin: PUBLIC_ORIGIN, apiOrigins: bad }), bad).toThrow(/DALUO_SERVE_TRUSTED_ORIGINS/)
      expect(() => resolvePublicTrust({ origin: PUBLIC_ORIGIN, apiOrigins: bad }), bad).toThrow(bad)
    }
    // 等于公开源本身 = 写了却永远不成立（界面面先判），与 `roles` + `public` 同类的配置错误
    expect(() => resolvePublicTrust({ origin: PUBLIC_ORIGIN, apiOrigins: PUBLIC_ORIGIN })).toThrow(/界面面/)
    // 合法：多项、带空白、重复项去重；大小写/尾斜杠按源的规则归一（与公开源同一条规矩）
    const p = resolvePublicTrust({ origin: PUBLIC_ORIGIN, apiOrigins: ` ${FRONT} , https://admin.example.net,, HTTPS://QTP.demo.corp/ ` })!
    expect(p.apiOrigins).toEqual([FRONT, 'https://admin.example.net'])
    expect(resolvePublicTrust({ origin: PUBLIC_ORIGIN, apiOrigins: '   ' })?.apiOrigins).toBeUndefined()
  })

  it('[AC-9] ★ 界面面不变：Origin = 公开源 + 有效 cookie ⇒ cookie 档路由 200（API 面不改界面面的任何待遇）', async () => {
    const h = await seam(受信)
    try {
      const res = await h.fetch(req('/mods', { origin: PUBLIC_ORIGIN, cookie: 有效cookie() }))
      expect(res.status).toBe(200)
      expect(res.headers.get('access-control-allow-origin'), '界面面不是 CORS 请求').toBeNull()
    } finally {
      await h.close()
    }
  })

  it('[AC-10] ★ Host 判据不放宽：Origin 受信 + Bearer 而 Host 不在允许集 ⇒ 403；kubelet 形态的 /health 仍 200', async () => {
    const h = await seam(受信)
    try {
      const 业务 = await h.fetch(new Request('http://10.9.8.7:3000/sessions', { headers: { host: '10.9.8.7:3000', ...前端, ...bearer } }))
      expect(业务.status).toBe(403)
      expect(((await 业务.json()) as { error: string }).error).toContain('Host 不在允许集')
      const 探活 = await h.fetch(new Request('http://10.9.8.7:3000/health', { headers: { host: '10.9.8.7:3000', ...前端 } }))
      expect(探活.status, '存活探针豁免照旧只给 /health').toBe(200)
    } finally {
      await h.close()
    }
  })

  it('[AC-11] ★ 无 Origin（服务间调用）不变：Bearer 或有效 cookie 都放行，且响应不带 CORS 头', async () => {
    const h = await seam(受信)
    try {
      for (const cred of [bearer, { cookie: 有效cookie() }]) {
        const res = await h.fetch(req('/sessions', cred))
        expect(res.status, JSON.stringify(cred)).toBe(200)
        expect(res.headers.get('access-control-allow-origin')).toBeNull()
      }
    } finally {
      await h.close()
    }
  })

  it('[AC-13] ★ /events 在 API 面：200 + text/event-stream + CORS 头，?since 续传可用（EventSource 带不了 Authorization）', async () => {
    const h = await seam(受信)
    try {
      const res = await h.fetch(req('/events?session=s-1.jsonl&since=0', { ...前端, ...bearer }))
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/event-stream')
      expect(res.headers.get('x-accel-buffering'), 'nginx 类反代不缓冲（平台 Ingress 已验证）').toBe('no')
      expectCors(res)
      await res.body?.cancel() // seam 的唯一取消方式（不取消会泄漏轮询）
      // ?since 被读了：坏值 400（同样带 CORS 头，前端读得到错误体）
      const 坏 = await h.fetch(req('/events?session=s-1.jsonl&since=abc', { ...前端, ...bearer }))
      expect(坏.status).toBe(400)
      expectCors(坏)
    } finally {
      await h.close()
    }
  })
})
