/**
 * HTTP 装配（拆 `server.ts` 第 21 刀）：**信任围栏 → 授权 → 路由表 → 静态挂载 → 404**。
 *
 * 这段顺序是**判据钉过的语义**，不是随手排的（`server.test.ts`「未授权优先于 404（不泄漏有哪些路径）」）：
 * - 关一：`evaluateTrust` 每个请求都过（spec/web-transport.md §2），缺 Host 直接拒。**唯一的例外**是路由上
 *   声明了 `fence` 的探针（`/health` 存活、`/ready` 就绪）：对外模式下不判 Host 允许集（2026-12-02 下游审查
 *   issue #2，`postmortem/0017`——kubelet 直连 Pod IP 的探活 Host 不带域，修前 403、Pod 永远 NotReady）。
 *   为此**先查表再过围栏**：查表是纯函数、无副作用，只读声明，不因查表结果提前返回任何东西 ⇒ 关二的顺序不变；
 *   表里没有的路径拿不到任何豁免（与改动前逐字一致）。
 *   围栏还可能把请求判成 **API 面**（`spec/web-transport-api-plane.md`，`trust.plane === 'api'`：来自受信浏览器源）：
 *   预检免认证回 204；`plane: 'ui'` 的路由 403；**只认 Bearer**（环境凭据不跨源）；每个响应加 CORS 头。
 * - 关二：**授权先于「这个路径存不存在」**——先查表再验授权的话，未带凭证的探测者拿到的
 *   401/404 之差就暴露了「哪些路径存在」。所以：①命中且 `public` ⇒ 直接跑；②其余（含**表里没有的路径**）
 *   先验凭证，不过就 401；③验过了再看表：命中就跑、没命中才 404；
 * - 关三：静态挂载**在这条链的末尾**（先表后静态）。反过来的话挂在 `/` 的产品 SPA 会把 `/sessions`
 *   全吃掉，页面正常而 API 全 404，是最难查的一类故障；且凭证仍先于「路径存不存在」。
 *
 * 三条纪律：
 * 1. **验证器抛异常按「没认出来」处理**（spec/auth-principal.md 决策 4）：跑在请求路径上的东西抛出去
 *    会把「伪造凭证」变成 500，而 500 比 401 多告诉攻击者一件事。
 * 2. **只认 header，不从 URL 兜底**（2026-09-15 独立自审证伪的旧实现：兜底会把「缺 Host」变成
 *    loopback 而永远放行）。
 * 3. **上限只解析一次**：`maxBodyBytesFor` 与处理器 `ctx.maxBodyBytes` 走同一个 `resolveMaxBodyBytes`——
 *    两边不一致就会出现「匹配得到却按别的上限读」。
 */
import { decideAuth, type Principal, type RequestVerifier, type Verified } from './auth.ts'
import { classifiedErrorResponse } from './error-classify.ts'
import { json } from './http-primitives.ts'
import { resolveMaxBodyBytes, type RouteTable } from './routes.ts'
import { DEFAULT_STATIC_AUTH, matchStaticMount, type StaticMount } from './static.ts'
import { runAsHost } from '@daluo/core'

import { evaluateTrust, trustedApiOriginOf, type PublicTrustPolicy } from './trust.ts'

/** API 面缺省放行的请求头（`spec/web-transport-api-plane.md`；浏览器在预检里声明了就回显声明的那些）。 */
const API面缺省请求头 = 'authorization, content-type, last-event-id'
/** API 面要让浏览器读得到的响应头（成本为零，防以后；`session-routes.ts` 的导出场景用）。 */
const API面暴露的响应头 = 'x-daluo-bytes, x-daluo-excluded'

/**
 * **API 面的 CORS 头**（`spec/web-transport-api-plane.md`）：加在 API 面的**每一个**响应上——200 要加，
 * 401/403/404/500 也要加（不加的话浏览器只看得到「网络错误」，前端读不到错误体）。
 * 不改状态码与体，只加头；**不设** `Access-Control-Allow-Credentials`——API 面没有 cookie。
 */
function 跨源响应(res: Response, origin: string): Response {
  const headers = new Headers(res.headers)
  headers.set('access-control-allow-origin', origin)
  headers.append('vary', 'Origin')
  headers.set('access-control-expose-headers', API面暴露的响应头)
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

/**
 * **预检**（`OPTIONS` + `Access-Control-Request-Method`）：免认证回 204。预检从来不带凭据，也到不了路由——
 * 它只回答「这个源的请求长什么样」。`Allow-Headers` 回显浏览器声明的请求头（受信源是**精确声明**的，
 * 预检只对它谈判；真正的闸是「只认 Bearer」），没声明就给缺省清单；`Max-Age` 让 fetch 前不必每次多一轮 OPTIONS。
 */
function 预检响应(origin: string, requested: string | null): Response {
  const 头 = (requested ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '').join(', ')
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'access-control-allow-headers': 头 === '' ? API面缺省请求头 : 头,
      'access-control-max-age': '600',
      vary: 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers',
    },
  })
}

export interface FetchHandlerDeps {
  /** 已按优先级排好的端点表（内建 + 注入）。 */
  readonly routes: RouteTable
  readonly staticMounts: readonly StaticMount[]
  /** 身份验证器（缺省是本机 launch token 那个，由载体决定并注入）。 */
  readonly verifier: RequestVerifier
  /** 信任围栏策略（`opts.trust`）。 */
  readonly trust?: PublicTrustPolicy
  /** 全局请求体上限（三级优先级的末级兜底，路由级可覆盖）。 */
  readonly maxBodyBytes?: number
  /** 静态挂载的读取器（`webDir` / 产物目录属于载体）。 */
  readonly serveStatic: (mount: StaticMount, subPath: string, method: string, pathname: string) => Promise<Response>
  /**
   * **这个 host 的归属 id**（`D-18` 多窗口）：同一进程里可并存多个 host（每窗口一份）。
   * 每个请求整段包进 `runAsHost` ⇒ 这一段里起的后台任务记成"这个 host 的"，
   * 关掉一个 host 时只收自己的活。缺省 `undefined` ⇒ 行为与单 host 逐字一致。
   */
  readonly hostOwner?: string
}

export interface FetchHandler {
  /** Fetch 形态的派发入口（`node:http` 适配器与测试都经它）。 */
  readonly fetch: (request: Request) => Promise<Response>
  /** R4：适配器在**读 body 之前**问上限（body 是在派发/匹配之前读进来的）。 */
  readonly maxBodyBytesFor: (method: string, pathname: string) => number
}

export function createFetchHandler(deps: FetchHandlerDeps): FetchHandler {
  /**
   * **请求体上限**（R4）：`resolveMaxBodyBytes` 是唯一解析点，两个消费方都走它——
   * 适配器（读 body 前，经 `handle.maxBodyBytesFor`）与处理器（`ctx.maxBodyBytes`）。
   * 这一行同时是**全局值的装配期校验**（不是正整数就抛，不等第一个请求）。
   */
  const maxBodyBytesFor = (method: string, pathname: string): number =>
    resolveMaxBodyBytes(deps.routes.match(method, pathname)?.route.maxBodyBytes, deps.maxBodyBytes)
  void resolveMaxBodyBytes(undefined, deps.maxBodyBytes) // 装配期 fail loud（值本身不缓存：路由级可能覆盖它）

  const handle = async (request: Request): Promise<Response> => {
    if (deps.hostOwner === undefined) return 处理(request)
    return runAsHost(deps.hostOwner, () => 处理(request))
  }
  const 处理 = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    const method = request.method
    /**
     * **API 面**（`spec/web-transport-api-plane.md`）：围栏判出「受信浏览器源」后记下它的 Origin——此后
     * ①预检免认证回 204；②界面面专属路由（`plane: 'ui'`）403；③**只认 Bearer**（cookie 一律当没认出来）；
     * ④每个响应加 CORS 头（`回`）。`undefined` = 不是 API 面，这四条一条都不触发，行为与改动前逐字相同。
     */
    // CORS 的判定**提前到围栏之前**（2026-12-02 对抗审查）：围栏失败时那个 403 也要带上头，
    // 否则受信源在浏览器里只看到「网络错误」。它只决定「响应能不能被这个源读到」，不参与放行。
    let 请求源: string | undefined = trustedApiOriginOf(request.headers.get('origin') ?? undefined, deps.trust)
    const 回 = (res: Response): Response => (请求源 === undefined ? res : 跨源响应(res, 请求源))
    try {
      // 先查表（纯函数）：围栏要认路由上的例外声明（`fence`，目前只有存活探针那一条）。
      // **只是读声明**——不因查表结果在这里提前返回任何东西，下面关二「授权先于 404」的顺序不变。
      const 命中 = deps.routes.match(method, url.pathname)
      // 关一：信任围栏（每个请求都过；spec/web-transport.md §2）
      const trust = evaluateTrust({
        // 只用 header，**不从 URL 兜底**（2026-09-15 独立自审证伪的旧实现：兜底会把「缺 Host」
        // 变成 loopback 而永远放行——spec §2「缺 Host 直接拒」曾因此不可达）。
        // 载体约定：调用方必须给出 authority（HTTP 适配器传 Host header；自定义载体自行决定）。
        host: request.headers.get('host') ?? undefined,
        origin: request.headers.get('origin') ?? undefined,
        secFetchSite: request.headers.get('sec-fetch-site') ?? undefined,
      }, deps.trust, 命中?.route.fence !== undefined ? { probe: true } : undefined) // 规则（只在对外模式成立）在 trust.ts
      // 围栏失败也要能被受信源读到原因（2026-12-02 对抗审查）：回() 只在请求源是受信 API 面源时加头
      if (!trust.ok) return 回(json(trust.status, { error: trust.reason }))
      // plane===api 时 请求源 已在上面由 trustedApiOriginOf 设好（同一条精确匹配），不必再取
      // 预检：只认「受信源 + Host 合法 + 浏览器声明了 Access-Control-Request-Method」；其余 OPTIONS 照旧往下走
      if (请求源 !== undefined && method === 'OPTIONS' && request.headers.get('access-control-request-method') !== null) {
        return 预检响应(请求源, request.headers.get('access-control-request-headers'))
      }
      // 界面面专属路由（`plane: 'ui'`，目前只有 `/auth`）：API 面上不提供，并把原因说清
      if (请求源 !== undefined && 命中?.route.plane === 'ui') {
        return 回(json(403, {
          error: `API 面不提供这条路由（它属于界面面：Origin 须等于声明的公开源${deps.trust === undefined ? '' : ` ${(deps.trust.origins ?? [deps.trust.origin]).join('、')}`}）；其余端点用 Authorization: Bearer 直接调`,
          code: 'forbidden',
        }))
      }

      /**
       * **授权先于"这个路径存不存在"**（spec/web-routing.md；R6 四档 auth）。
       *
       * 顺序是有意的，而且**判据钉着它**（`server.test.ts`「未授权优先于 404（不泄漏有哪些路径）」）：
       * 先查表再验授权的话，未带凭证的探测者拿到的 401/404 之差就暴露了「哪些路径存在」。
       * 所以：①命中且 `public` ⇒ 直接跑；②其余（含**表里没有的路径**）先验凭证，不过就 401；
       * ③验过了再看表：命中就跑、没命中才 404。
       *
       * 四档语义（`public | cookie | bearer | any`）：cookie = 本机 launch token 换来的那枚；
       * bearer = `Authorization: Bearer <launchToken>`（API 调用方）；`any` = 任一有效即可。
       * **"是谁"与"够不够权限"由 `auth.ts` 判**（R5 + R6 后半，spec/auth-principal.md）：
       * 验证器可插拔（`opts.verifier`，缺省 = 本机 launch token 那个，与 R1 落的现状逐字等价），
       * 判定是纯函数 `decideAuth`（没身份 ⇒ 401；有身份但缺角色 ⇒ 403）。
       * 表里没有的路径要求 **`any`**（两条通道任一有效即可）：反泄漏只需要"**没有**有效凭证 ⇒ 401"，
       * 而既然 65 条端点都已认 Bearer（表项 67 − 2 条 public），miss 分支只认 cookie 的话，拿**有效 Bearer** 的 API 调用方
       * 查错了路径会收到 401 + 一句"去换 cookie"，把"路径不存在"报成"没授权"——两条通道对
       * 同一个不存在的路径应当同样回 404（活体实测过这个不一致）。
       *
       * **静态挂载插在这条链的末尾（spec/web-static.md 决策 1/2）**：先表后静态（API 优先——反过来的话
       * 挂在 `/` 的产品 SPA 会把 `/sessions` 全吃掉，页面正常而 API 全 404，是最难查的一类故障），
       * 且**凭证仍先于"路径存不存在"**（未授权探测者拿不到 200/401 之差去枚举文件是否存在）。
       */
      // 静态只认 GET/HEAD：其余方法对静态路径就是"没有这条路"（与表同口径——不造 405）
      const 静态 =
        命中 === null && (method === 'GET' || method === 'HEAD') ? matchStaticMount(deps.staticMounts, url.pathname) : undefined
      // 免认证只有两种声明：表里那条路由写了 `public`，或静态挂载写了 `public`（**不默认 public**）
      const 免认证 = 命中 !== null ? 命中.route.auth === 'public' : 静态?.mount.auth === 'public'
      let 身份: Principal | undefined
      if (!免认证) {
        // 走到这里两个来源都不可能是 `public`（那是上面那条分支）——断言给 TS 看，不是兜底
        const 需要: 'cookie' | 'bearer' | 'any' =
          命中 !== null
            ? (命中.route.auth as 'cookie' | 'bearer' | 'any')
            : ((静态?.mount.auth ?? DEFAULT_STATIC_AUTH) as 'cookie' | 'bearer' | 'any')
        // **验证器抛异常按"没认出来"处理**（spec/auth-principal.md 决策 4）：跑在请求路径上的东西
        // 抛出去会把「伪造凭证」变成 500，而 500 比 401 多告诉攻击者一件事。
        let 认过: Verified | undefined
        try {
          认过 = await deps.verifier(request)
        } catch {
          认过 = undefined
        }
        // **环境凭据不跨源**（API 面）：只接受 `via: 'bearer'` 的认领——cookie（以及本机免 token 的 local）
        // 一律当没认出来。落在派发层而不是验证器里：`decideAuth` 一行不改、四档语义不动，
        // 装配方自己注入的验证器也自动受这条约束（落在验证器里只能约束缺省那一个）。
        if (请求源 !== undefined && 认过?.via !== 'bearer') 认过 = undefined
        const 判 = decideAuth({ auth: 需要, roles: 命中?.route.roles, verified: 认过 })
        if (!判.ok) return 回(json(判.status, { error: 判.reason, code: 判.status === 403 ? 'forbidden' : 'unauthorized' }))
        身份 = 判.principal
      }
      // R4：把**解析好的**上限一并交给处理器（处理器别再引用常量——适配器问的是同一个函数）
      if (命中 !== null) {
        return 回(await 命中.route.run(request, {
          params: 命中.params,
          url,
          method,
          maxBodyBytes: resolveMaxBodyBytes(命中.route.maxBodyBytes, deps.maxBodyBytes),
          ...(身份 === undefined ? {} : { principal: 身份 }),
        }))
      }
      if (静态 !== undefined) return 回(await deps.serveStatic(静态.mount, 静态.subPath, method, url.pathname))

      // 表里没有这个 (方法, 路径) —— **404 是表说了算**（不是"没被任何 if 接住"）。
      // 如实写清方法+路径，便于调用方自查（拼错路径/用错方法都会走到这里）。
      return 回(json(404, { error: `not found: ${method} ${url.pathname}`, code: 'not-found' }))

    } catch (error) {
      /**
       * **兜底分类**（issue #28 / #32）：已知的领域状态不许冒充 `500 internal`。
       *
       * 这里能接住绝大多数端点（它们的写入口只 catch `LifecycleUserError` 然后 rethrow），
       * 于是「写者忙 / 日志损坏 / 格式过新 / 事件过大」在**所有**端点上是同一个状态码，
       * 而不是每条路由各写一遍（同一条策略抄 N 份正是这个仓反复踩过的坑）。
       * 未命中的错误仍 500 `internal`——真 bug 不该被包成领域错误。
       */
      const 分类 = classifiedErrorResponse(error)
      if (分类 !== undefined) return 回(分类)
      return 回(json(500, { error: error instanceof Error ? error.message : String(error) }))
    }
  }
  return { fetch: handle, maxBodyBytesFor }
}
