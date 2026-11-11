/**
 * 存活与登录两条（拆 `server.ts`，第 16 刀）：`GET /health`（免认证存活探针）与 `ANY /auth`
 * （launch token 换会话 cookie；GET 是浏览器启动链接，POST 是程序调用）。
 *
 * **搬运动机**：这两条只认三件事——launch token、cookie 有效期、签名原语（都在 `trust.ts`）。
 * 它们**本来就不认当前根**：换 cookie 与工作区无关，这是它们能被单独搬出来的根本原因。
 *
 * **一条纪律**：`/auth` 的 cookie **故意不加 `Secure`**——loopback 是 HTTP，加了浏览器不会回送
 * （`spec/web-transport.md` §3）。这条在搬出前就写着，别在"安全加固"里顺手加回去。
 */
import { randomBytes } from 'node:crypto'

import { SESSION_COOKIE, sameToken, signSession } from './trust.ts'
import { json } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'

export interface AuthRoutesDeps {
  /** 本进程的 launch token（`bin` 打印给本机用户；测试据它走一次 `/auth`）。 */
  readonly launchToken: string
  /** 会话 cookie 有效期（毫秒）。 */
  readonly sessionTtlMs: number
}

export function authRoutes(deps: AuthRoutesDeps): RouteDef[] {
  const { launchToken, sessionTtlMs } = deps
  return [
    {
      method: 'GET',
      path: '/health',
      auth: 'public', // 存活探针：免认证，但仍过信任围栏（围栏在派发之前）
      run: () => json(200, { ok: true }),
    },
    {
      // `/auth` 一个路径两种方法（POST {token} 程序调 / GET ?token= 浏览器启动链接）⇒ `ANY` + 体内分流
      method: 'ANY',
      path: '/auth',
      auth: 'public', // 换 cookie 的入口本身当然要免认证
      run: async (request, ctx) => {
        const { url, method } = ctx
        let token: unknown
        if (method === 'GET') {
          token = url.searchParams.get('token') ?? undefined
        } else {
          const raw = await request.text()
          try {
            const body: unknown = JSON.parse(raw)
            token = (typeof body === 'object' && body !== null ? (body as { token?: unknown }).token : undefined)
          } catch {
            return json(400, { error: 'body 非 JSON' })
          }
        }
        if (typeof token !== 'string' || !sameToken(token, launchToken)) {
          return json(401, { error: 'token 不对（用启动行打印的那个）' })
        }
        const cookie = signSession(launchToken, randomBytes(8).toString('hex'), Date.now(), sessionTtlMs)
        // 故意不加 Secure：loopback 是 HTTP，加了浏览器不会回送（spec/web-transport.md §3）
        const setCookie = { 'set-cookie': `${SESSION_COOKIE}=${cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(sessionTtlMs / 1000)}` }
        if (method === 'GET') {
          return new Response(null, { status: 302, headers: { location: '/', ...setCookie } })
        }
        return json(200, { ok: true }, setCookie)
      },
    },
  ]
}
