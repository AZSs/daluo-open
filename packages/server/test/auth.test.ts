import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { LOCAL_PRINCIPAL, decideAuth, defaultVerifier, type Principal, type RequestVerifier, type Verified } from '../src/auth.ts'
import { createRouteTable, type RouteDef } from '../src/routes.ts'
import { SESSION_COOKIE, signSession } from '../src/trust.ts'
import { createDaluoServer } from '../src/server.ts'

/**
 * principal 接缝（R5）+ 可插拔认证通道（R6 后半）——spec/auth-principal.md。
 *
 * 判据重心两条：①**判定是纯函数**，档位 × 通道 × 角色的矩阵直接喂输入验（不起 HTTP）；
 * ②**接缝真的可插**——产品 verifier 认出来的身份要能驱动四档与 `roles`，且它抛异常不能变成 500。
 */

const LOCAL: Verified = { principal: LOCAL_PRINCIPAL, via: 'cookie' }
const LOCAL_BEARER: Verified = { principal: LOCAL_PRINCIPAL, via: 'bearer' }
const 产品用户: Principal = { id: 'u-42', email: 'a@b.c', roles: ['viewer', 'editor'] }

describe('授权判定（纯函数矩阵，spec/auth-principal.md）', () => {
  it('★ `public` 放行且 **principal 恒为 undefined**（public 不解析身份，决策 3）', () => {
    for (const verified of [undefined, LOCAL, LOCAL_BEARER]) {
      const d = decideAuth({ auth: 'public', verified })
      expect(d.ok).toBe(true)
      expect(d.ok ? d.principal : 'x', 'public 路由读不到身份').toBeUndefined()
    }
  })

  it('★ 档位与"认出来的通道"必须相配：声明 `cookie` 的路由**不接受** Bearer 身份（反之亦然）', () => {
    // 这是本片最容易写错、且错了就"档位形同虚设"的一条
    for (const [档, 对, 错] of [
      ['cookie', LOCAL, LOCAL_BEARER],
      ['bearer', LOCAL_BEARER, LOCAL],
    ] as const) {
      expect(decideAuth({ auth: 档, verified: 对 }).ok, `${档} 配对的通道该过`).toBe(true)
      const 反 = decideAuth({ auth: 档, verified: 错 })
      expect(反.ok, `${档} 不该被另一条通道走通`).toBe(false)
      expect(反.ok ? 0 : 反.status, '通道不相配是 401（凭证类型不对），不是 403').toBe(401)
    }
    // `any` 两条都收
    expect(decideAuth({ auth: 'any', verified: LOCAL }).ok).toBe(true)
    expect(decideAuth({ auth: 'any', verified: LOCAL_BEARER }).ok).toBe(true)
  })

  it('★ 本机免 token（via local）不受通道档位限制：cookie/bearer/any 路由都过（spec §3 修订）', () => {
    const 本机: Verified = { principal: LOCAL_PRINCIPAL, via: 'local' }
    for (const 档 of ['cookie', 'bearer', 'any'] as const) {
      expect(decideAuth({ auth: 档, verified: 本机 }).ok, `${档} 路由在本机免 token 模式下该放行`).toBe(true)
    }
    // 通道免了，**角色仍照常判**：本机模式不是"什么都能干"的旁路
    const 缺角色 = decideAuth({ auth: 'any', roles: ['admin'], verified: 本机 })
    expect(缺角色.ok ? 0 : 缺角色.status).toBe(403)
  })

  it('★ 401 与 403 的分界：**没身份 ⇒ 401**（"你是谁"没答上来），**有身份但缺角色 ⇒ 403**', () => {
    const 要 = { auth: 'any' as const, roles: ['admin'] }
    expect((decideAuth({ ...要, verified: undefined }).ok ? 0 : decideAuth({ ...要, verified: undefined }))).toMatchObject({ status: 401 })
    const 缺 = decideAuth({ ...要, verified: { principal: 产品用户, via: 'cookie' } })
    expect(缺.ok, '角色不够').toBe(false)
    expect(缺.ok ? 0 : 缺.status, '答上来了只是不许 ⇒ 403').toBe(403)
    // 角色齐全 ⇒ 过，且把 principal 递下去
    const 够 = decideAuth({ ...要, verified: { principal: { id: 'admin-1', roles: ['admin', 'viewer'] }, via: 'cookie' } })
    expect(够.ok).toBe(true)
    expect(够.ok ? 够.principal?.id : '').toBe('admin-1')
    // 要求多个角色 ⇒ 要**全部**具备
    expect(decideAuth({ auth: 'any', roles: ['a', 'b'], verified: { principal: { id: 'x', roles: ['a'] }, via: 'cookie' } }).ok).toBe(false)
    // 没有任何角色的身份，遇到角色要求 ⇒ 403（不是 401：它是**认得出来**的）
    const 无角色 = decideAuth({ auth: 'any', roles: ['r'], verified: { principal: { id: 'x' }, via: 'cookie' } })
    expect(无角色.ok ? 0 : 无角色.status).toBe(403)
  })
})

describe('默认验证器（本机 launch token，与现状逐字等价）', () => {
  const now = () => 1_700_000_000_000
  const token = 'tok-abcdef'
  const v = defaultVerifier({ launchToken: token, now })
  // `RequestVerifier` 的返回类型是"同步或异步"的并集（产品可能拿 token 去 introspection）——
  // 判据一律 `await`，不给"默认实现恰好是同步的"这个巧合留隐式依赖
  const 验 = async (headers: Record<string, string>): Promise<Verified | undefined> => await v(new Request('http://127.0.0.1/x', { headers }))

  it('★ cookie / bearer 两条通道各自认人；两条都带时 **cookie 优先**（决策 6）', async () => {
    const cookie = signSession(token, 'sid-1', now())
    expect(await 验({ cookie: `${SESSION_COOKIE}=${cookie}` })).toMatchObject({ via: 'cookie', principal: { id: 'local' } })
    expect(await 验({ authorization: `Bearer ${token}` })).toMatchObject({ via: 'bearer', principal: { id: 'local' } })
    // 两条都带 ⇒ cookie 赢（定死顺序，不看哪个先算完）
    const 两条 = await 验({ cookie: `${SESSION_COOKIE}=${cookie}`, authorization: `Bearer ${token}` })
    expect(两条?.via).toBe('cookie')
    // 本机操作员的角色是 owner（产品据此写"只有本机操作员能改基座设置"那类路由）
    expect(LOCAL_PRINCIPAL.roles).toEqual(['owner'])
  })

  it('★ 认不出的一律 undefined（不抛）：无凭证 / 伪造签名 / 过期 / 错 token / 畸形 cookie', async () => {
    expect(await 验({}), '无凭证').toBeUndefined()
    expect(await 验({ cookie: `${SESSION_COOKIE}=not.a.cookie` }), '畸形 cookie').toBeUndefined()
    expect(await 验({ cookie: `${SESSION_COOKIE}=sid.99999999999999.deadbeef` }), '伪造签名').toBeUndefined()
    const 过期 = signSession(token, 'sid', now() - 10_000, 1000) // TTL 1s，now 是 10s 后
    expect(await 验({ cookie: `${SESSION_COOKIE}=${过期}` }), '过期').toBeUndefined()
    // 头值只能是 ByteString ⇒ 这里用 ASCII（中文塞进 header 会在构造 Request 时就抛，不是被 verifier 拒）
    expect(await 验({ authorization: 'Bearer wrong-token' }), '错 token').toBeUndefined()
    expect(await 验({ authorization: 'Basic abc' }), '不是 Bearer 前缀').toBeUndefined()
    // 别的密钥签的 cookie 不算（换进程即失效那条）
    const 别签 = signSession('另一个密钥', 'sid', now())
    expect(await 验({ cookie: `${SESSION_COOKIE}=${别签}` })).toBeUndefined()
  })
})

// ── seam 侧：真 HTTP，验"接缝真的可插" ────────────────────────────────────────────

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function start(
  extra: Record<string, unknown> = {},
): Promise<{ base: string; cookie: string; routes: readonly RouteDef[]; close: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-auth-'))
  dirs.push(dir)
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd: dir, configHome: join(dir, 'cfg'), guardian: false, ...extra })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base,
    cookie,
    routes: server.routes,
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) },
  }
}

/** 产品侧的验证器：把 `x-test-user` 头当成"我自己的会话"（真产品这里是 OIDC/JWT 校验）。 */
const 产品验证器: RequestVerifier = (request) => {
  const u = request.headers.get('x-test-user')
  if (u === null) return undefined
  if (u === 'throw') throw new Error('验证器炸了') // 用来验"抛异常 ⇒ 401 而不是 500"
  if (u === 'editor') return { principal: 产品用户, via: 'cookie' }
  if (u === 'viewer') return { principal: { id: 'v-1', roles: ['viewer'] }, via: 'cookie' }
  if (u === 'bearer-editor') return { principal: 产品用户, via: 'bearer' }
  return undefined
}

/** 产品注入的端点：**这就是 R1 的核心承诺**——加端点不必改基座核心文件。 */
const 产品路由: readonly RouteDef[] = [
  {
    method: 'GET',
    path: '/records/:id',
    auth: 'any',
    roles: ['editor'],
    run: (_req, ctx) => new Response(JSON.stringify({ id: ctx.params.id, who: ctx.principal?.id ?? null }), { headers: { 'content-type': 'application/json' } }),
  },
  { method: 'GET', path: '/login', auth: 'public', run: () => new Response('登录页（未登录可访问）') },
  { method: 'POST', path: '/oidc/callback', auth: 'public', run: () => new Response('回调（未登录可访问）') },
  // 与内建同形：产品要**接管** `/provider`（覆盖要可见、可用）
  { method: 'ANY', path: '/provider', auth: 'public', run: () => new Response('产品自己的 /provider') },
]

describe('建表期的配置校验（fail loud，别等线上有人撞上）', () => {
  it('★ `auth: \'public\'` + `roles` 是配置错误 ⇒ **建表时就抛**（那条路由会恒 403）', () => {
    const 坏: RouteDef = { method: 'GET', path: '/x', auth: 'public', roles: ['admin'], run: () => new Response('') }
    expect(() => createRouteTable([坏])).toThrow(/public 没有身份|roles/)
    // 对照：非 public 的 roles 是合法的；public 不带 roles 也是合法的
    expect(() => createRouteTable([{ ...坏, auth: 'any' }])).not.toThrow()
    expect(() => createRouteTable([{ ...坏, roles: undefined }])).not.toThrow()
    expect(() => createRouteTable([{ ...坏, roles: [] }]), '空数组不是"要角色"').not.toThrow()
  })
})

describe('接缝：产品 verifier 认出来的身份驱动四档与 roles（R5 + R6 后半）', () => {
  it('★ `roles` 声明的路由：没身份 401 / 缺角色 403 / 够角色 200，且处理器读得到 principal', async () => {
    const h = await start({ verifier: 产品验证器, routes: 产品路由 })
    try {
      expect((await fetch(`${h.base}/records/7`)).status, '没身份 ⇒ 401').toBe(401)
      const 缺 = await fetch(`${h.base}/records/7`, { headers: { 'x-test-user': 'viewer' } })
      expect(缺.status, '有身份但缺 editor ⇒ 403').toBe(403)
      expect(((await 缺.json()) as { code?: string }).code, '403 带稳定 code').toBe('forbidden')
      const 够 = await fetch(`${h.base}/records/7`, { headers: { 'x-test-user': 'editor' } })
      expect(够.status, '角色够 ⇒ 200').toBe(200)
      expect(await 够.json(), '处理器拿到 principal，路径参数照常').toMatchObject({ id: '7', who: 'u-42' })
    } finally {
      await h.close()
    }
  })

  it('★ 产品的登录页与回调**未登录就能访问**（R6 的原话：不然登录永远开始不了）', async () => {
    const h = await start({ verifier: 产品验证器, routes: 产品路由 })
    try {
      expect((await fetch(`${h.base}/login`)).status, '登录页').toBe(200)
      expect((await fetch(`${h.base}/oidc/callback`, { method: 'POST' })).status, 'OIDC 回调').toBe(200)
    } finally {
      await h.close()
    }
  })

  it('★ `public` 路由**一次都不调用验证器**（决策 3：热路径上的网络往返与副作用都不该发生）', async () => {
    let 调用次数 = 0
    const 会计数: RequestVerifier = (request) => {
      调用次数 += 1
      return 产品验证器(request)
    }
    const h = await start({ verifier: 会计数, routes: 产品路由 })
    try {
      expect((await fetch(`${h.base}/health`)).status, '存活探针').toBe(200)
      expect((await fetch(`${h.base}/login`)).status).toBe(200)
      expect(调用次数, 'public 面上一次都不该调').toBe(0)
      // 对照：非 public 的路由一定会调（否则上面那个 0 可能是"整条链没接上"造成的假绿）
      expect((await fetch(`${h.base}/sessions`, { headers: { 'x-test-user': 'editor' } })).status).toBe(200)
      expect(调用次数, '非 public 一定调').toBe(1)
    } finally {
      await h.close()
    }
  })

  it('★ 验证器**抛异常 ⇒ 401**（不是 500：500 比 401 多告诉攻击者一件事）', async () => {
    const h = await start({ verifier: 产品验证器, routes: 产品路由 })
    try {
      const r = await fetch(`${h.base}/sessions`, { headers: { 'x-test-user': 'throw' } })
      expect(r.status, '抛异常按"没认出来"处理').toBe(401)
      expect(((await r.json()) as { code?: string }).code).toBe('unauthorized')
    } finally {
      await h.close()
    }
  })

  it('★ 档位 × 通道在真请求上也成立：`cookie` 档不吃 Bearer 身份（反之亦然）', async () => {
    const 通道路由: readonly RouteDef[] = [
      { method: 'GET', path: '/only-cookie', auth: 'cookie', run: () => new Response('ok-cookie') },
      { method: 'GET', path: '/only-bearer', auth: 'bearer', run: () => new Response('ok-bearer') },
    ]
    const h = await start({ verifier: 产品验证器, routes: [...产品路由, ...通道路由] })
    try {
      // 产品验出 cookie 通道的身份 ⇒ 只过 cookie 档
      expect((await fetch(`${h.base}/only-cookie`, { headers: { 'x-test-user': 'editor' } })).status).toBe(200)
      expect((await fetch(`${h.base}/only-bearer`, { headers: { 'x-test-user': 'editor' } })).status, 'cookie 身份不得走通 bearer 档').toBe(401)
      // 产品验出 bearer 通道的身份 ⇒ 只过 bearer 档
      expect((await fetch(`${h.base}/only-bearer`, { headers: { 'x-test-user': 'bearer-editor' } })).status).toBe(200)
      expect((await fetch(`${h.base}/only-cookie`, { headers: { 'x-test-user': 'bearer-editor' } })).status, 'bearer 身份不得走通 cookie 档').toBe(401)
    } finally {
      await h.close()
    }
  })

  it('★ 反泄漏仍然成立：装了产品 verifier 之后，**没凭证的未知路径照样 401**（不泄漏有哪些路径）', async () => {
    const h = await start({ verifier: 产品验证器, routes: 产品路由 })
    try {
      expect((await fetch(`${h.base}/没有这个端点`)).status, '未知路径 + 无凭证 ⇒ 401').toBe(401)
      // 有凭证 ⇒ 才轮到 404（两条通道同口径）
      expect((await fetch(`${h.base}/没有这个端点`, { headers: { 'x-test-user': 'editor' } })).status).toBe(404)
    } finally {
      await h.close()
    }
  })

  it('★ 装配方注入的路由**接在表里**、能覆盖内建，且在 `handle.routes` 上看得见真实顺序', async () => {
    const h = await start({ verifier: 产品验证器, routes: 产品路由 })
    try {
      // 覆盖：产品那条 `ANY /provider` 赢了内建那条 `ANY /provider`（注入的排前面）
      const r = await fetch(`${h.base}/provider`)
      expect(r.status).toBe(200)
      expect(await r.text(), '产品那条接管了 `/provider`').toBe('产品自己的 /provider')
      // 自审视图：能看到全部（内建 82 + 注入 4），且注入那条确实排在前面
      // 77 = 75（P6 删掉 `/ui.js` 后的 70 − 1 + 模块 10 的 /file/raw + 模块 12 的 /turn-changes、/turn-undo
      // + spec/plugin-page.md 的 /plugin-assets、/plugin-data 两条 + P6 之后的 `/assets/:file`）
      // + **模块 11 的 /plugins、/plugins/toggle 两条**（插件管理页）；与 routes.test.ts 同源
      // **2026-11 +2**：工作区实体面第 1 刀（`/workspace/select`、`/workspaces/rename`）——同 routes.test.ts
      expect(h.routes.length, '内建 97（78 + 技能清单 `GET /skills` 1（spec/builtin-skills.md）+ 就绪探针 `GET /ready` 1（2026-12-02，spec/web-readiness.md）+ 模块 11 插件管理 2 + 模块 13 团队/子智能体/后台任务 5 + 模块 18 目标/计划 2 + 模块 19 成员对话 3 + 人格 GET/POST /personas 1 + 客户端插件清单 1 + 分支列表/切换 2 + 本机命令 1 + mods 2（`GET /mods` + `POST /mods/event`））+ 注入 4 + 读位 2（`D-17`）+ 提醒 4（`D-16`）+ 建空会话 1（`D-27`）+ 提交本轮改动 1（`D-24` 第十四刀 `POST /git/commit`）').toBe(112)
      const 位次 = h.routes.findIndex((x) => x.path === '/provider' && x.run.toString().includes('产品自己的'))
      const 内建位次 = h.routes.findIndex((x) => x.path === '/provider' && !x.run.toString().includes('产品自己的'))
      expect(位次, '注入那条在前').toBeLessThan(内建位次)
    } finally {
      await h.close()
    }
  })
})
