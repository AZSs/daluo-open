/**
 * R5/R6 活体验收的启动器（真端口 + 真产品 verifier + 真注入路由）。
 *
 * 两次起服务，验的是**同一套代码的两条路**：
 * ①**缺省**（不传 verifier）：本机 launch token 那条路必须与改动前逐字等价（回归面）；
 * ②**产品接线**：verifier 换成"看 x-user 头"的假 OIDC（真产品在这里验 JWT/会话），
 *   路由上声明 `roles`，看四档与 401/403 分界在真 HTTP 上是否成立。
 *
 * 跑法：node .scratch/web-auth/live-auth.ts
 */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../../packages/server/src/server.ts'
import type { RequestVerifier } from '../../packages/server/src/auth.ts'
import type { RouteDef } from '../../packages/server/src/routes.ts'

const 假llm = (): LlmClient =>
  new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)

async function 起(port: number, extra: Record<string, unknown>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'live-auth-'))
  const server = createDaluoServer({
    llm: 假llm(),
    cwd: dir,
    configHome: join(dir, 'cfg'),
    guardian: false,
    ...extra,
  })
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', () => r()))
  console.log(`port=${port} token=${server.launchToken} routes=${server.routes.length}`)
}

// ①缺省：什么都不传（= 现状）
await 起(3131, {})

/** 假 OIDC：真产品这里换成 JWT 验签 / introspection。 */
const 产品verifier: RequestVerifier = (request) => {
  const u = request.headers.get('x-user')
  if (u === null) return undefined
  if (u === 'throw') throw new Error('verifier 炸了')
  if (u === 'editor') return { principal: { id: 'u-42', email: 'e@x.cn', roles: ['editor'] }, via: 'cookie' }
  if (u === 'viewer') return { principal: { id: 'u-7', roles: ['viewer'] }, via: 'cookie' }
  return undefined
}

const 产品路由: readonly RouteDef[] = [
  { method: 'GET', path: '/records/:id', auth: 'any', roles: ['editor'], run: (_r, ctx) => new Response(JSON.stringify({ id: ctx.params.id, who: ctx.principal ?? null }), { headers: { 'content-type': 'application/json' } }) },
  { method: 'GET', path: '/login', auth: 'public', run: () => new Response('产品登录页') },
  { method: 'POST', path: '/oidc/callback', auth: 'public', run: () => new Response('OIDC 回调') },
  { method: 'GET', path: '/only-cookie', auth: 'cookie', run: () => new Response('cookie 档') },
  { method: 'GET', path: '/only-bearer', auth: 'bearer', run: () => new Response('bearer 档') },
]

// ②产品接线
await 起(3132, { verifier: 产品verifier, routes: 产品路由 })
