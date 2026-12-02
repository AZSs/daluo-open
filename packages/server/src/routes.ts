/**
 * **声明式路由表**（spec/web-routing.md：R1 路由注册表 + R6 路由级 auth）。
 *
 * **为什么要有它**（外部产品需求清单 `daluo-base-requirements.md` 的 R1 原话）：此前 58 个端点是
 * `server.ts` 里一条**硬编码 `if` 链**（`if (method === 'X' && url.pathname === '/y')`）——
 * **精确匹配、无路径参数、无注册接缝**：加一个端点必改核心文件，`/records/:id` 这种带参数的路径
 * 根本表达不出来。这同时是基座**违反自己原则**的地方（`CLAUDE.md:54`「分支必须是 Step 不是 if」）。
 *
 * 这一层是**纯函数**（匹配与参数解析不碰 IO、不碰闭包），于是判据能拿真输入直接跑它；
 * 装配侧（`createDaluoFetch`）只做两件事：把端点登记进来、按匹配结果派发。
 */
import type { Principal } from './auth.ts'

/** 支持的方法（`ANY` = 不挑方法，用于 `/auth` 那种 GET/POST 都要的端点）。 */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'ANY'

/**
 * **路由级授权声明**（R6）：闸门从「全局」变成「按路由」。
 *
 * 为什么必须按路由：外部产品的 OIDC 登录页与**回调**必须**未登录就能访问**——全局 cookie 闸门会把
 * 回调 401 掉，登录永远开始不了（R6 原话）。四档：
 * - `public`：免闸（存活探针、认证端点自身、产品自己的登录/回调）
 * - `cookie`：要有效会话 cookie（本机 launch token 换来的那枚；**基座现状的等价物**）
 * - `bearer`：要 `Authorization: Bearer <launchToken>`（API 调用方用；与 cookie 并列，不互相顶替）
 * - `any`：cookie 或 bearer 任一有效即可
 */
export type RouteAuth = 'public' | 'cookie' | 'bearer' | 'any'

/**
 * **信任围栏的例外声明**（spec/web-transport.md §2 修订，2026-12-02 下游审查 issue #2，`postmortem/0017`）：
 * 缺省不写 = 围栏判据全过。闭集两种，都是**编排系统的探针**（对外模式下不判 Host 允许集——探活 Host 不带域）：
 *
 * - `liveness`：**存活探针**（`/health`）。
 * - `readiness`：**就绪探针**（`/ready`，`spec/web-readiness.md`，2026-12-02）。与存活同款豁免：kubelet 的 readiness probe 同样直连 Pod IP。
 *
 * 两者共用的规则（`liveness` 的由来，下游审查 issue #2）：
 *   （K8s kubelet 直连 Pod IP、Docker healthcheck、反代内部名），`DALUO_SERVE_TRUST_HOST_SUFFIX` 铺不到它，
 *   修前 `/health` 403、Pod 永远 NotReady；而 `auth: 'public'` 只免认证、不免围栏，存活端点成了空话。
 *   `/health` 的 `{ok:true}` 与 `/ready` 的低细节载荷都不携带会话内容，围栏的威胁模型（rebinding）对它们无物可失。
 *   判据二/三（Origin / `Sec-Fetch-Site`）与「缺 Host 直接拒」照旧；**本机模式不认**这条豁免
 *   （那里 Host 是 rebinding 唯一伪造不了的 header，而探活用 loopback 就够）。
 *
 * **为什么按路由声明、而不是在派发里写 `if (pathname === '/health')`**：围栏在派发之前、对所有请求无例外
 * （§2「不区分路径」），而「哪条路由是存活探针」只有路由自己知道——声明放在这里，派发只读声明。
 * 哪条路由豁免因此能被**读表数出来**（`routes.test.ts`：恰好两条——存活与就绪），散在派发里的 if 数不出来。
 *
 * **只许挂在 `auth: 'public'` 的路由上**（建表时抛）：要凭证的路由豁免 Host 判据等于把闸门拆了一半——
 * 豁免是给探针的，不是给 API 面的（直连 Pod IP 的业务调用请走声明的公开主机 / 后缀）。
 */
export type RouteFence = 'liveness' | 'readiness'

/**
 * 处理器的第二个入参：**已解析好**的路径参数与 URL（处理器里不再自己 `new URL`、不再手写正则）。
 * 另收 `request` 与 `method`——后者只为兼容既有处理器体里按方法分流的子判断
 * （`/auth` 那种一个路径两种方法的端点）。
 */
export interface RouteCtx {
  /** `:name` 段解析出来的参数（路径里没声明参数的 = 空对象）。 */
  params: Record<string, string>
  url: URL
  method: string
  /**
   * **这条请求的请求体上限**（R4；`spec/web-transport.md` §7）：已按
   * 「路由声明 > 装配方全局 > 内建缺省」解析好。处理器里查体长时**用这个**，不要再引用常量——
   * 适配器（node:http）读 body 前问的是同一个函数，两处必须是同一个数，否则会出现
   * 「同一条请求在 seam 上过得去、在 HTTP 上被掐」这种最难查的不一致。
   */
  maxBodyBytes: number
  /**
   * **这次请求是谁**（R5）。注意两处：
   * ①`auth: 'public'` 的路由恒为 `undefined`（`public` 不调用验证器，spec/auth-principal.md 决策 3）；
   * ②`auth` 档只保证"有身份"，**要角色请在路由上声明 `roles`**——声明过的路由走到处理器时，
   *   角色已经满足了。
   */
  principal?: Principal
}

export interface RouteDef {
  /** `ANY` 匹配任意方法（端点内部再按 `ctx.method` 分流）。 */
  method: HttpMethod
  /** 路径模式：字面段 + `:param` 段（如 `/records/:id/categories/:cid`）。 */
  path: string
  auth: RouteAuth
  /**
   * **"需某权限"那一档**（R1 原话里三个档位的最后一个；R5 落地）：要求 principal **全部**具备这些角色。
   * 缺角色 ⇒ **403**（有身份但权限不够），没身份 ⇒ **401**（`auth-principal.md` 决策 2）。
   * `auth: 'public'` + `roles` 是**配置错误**（建表时抛）：public 没有 principal，角色要求恒不成立。
   */
  roles?: readonly string[]
  /**
   * **这条路由的请求体上限（字节）**（R4；`spec/web-transport.md` §7）。缺省 = 装配方的
   * `DaluoServerOptions.maxBodyBytes`，再缺省 = `DEFAULT_MAX_BODY_BYTES`（1 MiB，与改动前逐字相同）。
   *
   * **为什么按路由而不是只有一个全局值**：`spec/attachments.md` 决策 1 的原话是「给上传开一个更大的口子
   * 等于在传输硬化上开洞」——所以放大必须**逐条路由显式声明**（产品在自己的上传路由上写 5 MiB），
   * 而不是把整个部署的口子撑大。写了不是**正整数**⇒ **建表时抛**（fail loud）。
   */
  maxBodyBytes?: number
  /**
   * **信任围栏的例外**（见 `RouteFence`）：缺省不写 = 判据全过。`'liveness'` / `'readiness'` 只许挂在 `auth: 'public'` 上
   * （建表时抛），且只在对外模式下生效——本机形态逐字不变。
   */
  fence?: RouteFence
  /**
   * **只在界面面可达**的路由（`spec/web-transport-api-plane.md`）：`'ui'` = 来自受信浏览器源（API 面）的请求
   * 打到它一律 403。目前只有 `/auth`——它是种 cookie 的入口，而 API 面上 cookie 不被认（`/health` 不在此列）。
   * 不写 = 两个面都可达（API 面上仍须 Bearer）。
   */
  plane?: 'ui'
  /** 端点体。返回值直接作为响应——**基座不包装响应体**（响应信封是产品层的事，R3）。 */
  run: (request: Request, ctx: RouteCtx) => Promise<Response> | Response
}

/**
 * 请求体上限的**最后兜底**（R4）：1 MiB，与改动前逐字相同 ⇒ 不配任何东西的装配方行为**逐字不变**。
 * 它不再是"唯一真相"（改前 `server.ts` 顶部那个常量是），而是**三级优先级的末级**。
 */
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024

/** 上限必须是正整数：`0` / 负数 / 小数 / `NaN` / `Infinity` 都是"写了但不成立"的声明（fail loud）。 */
export function assertMaxBodyBytes(value: number, 出处: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${出处} 的 maxBodyBytes 必须是正整数，收到 ${String(value)}`)
  }
  return value
}

/**
 * 解析这条 (方法, 路径) 的请求体上限：**路由声明 > 装配方全局 > 内建缺省**。
 * 纯函数（判据直接喂输入）；语义只有这一条链，**不做"哪个大取哪个"**那种宽容。
 */
export function resolveMaxBodyBytes(routeLimit?: number, globalLimit?: number): number {
  if (routeLimit !== undefined) return assertMaxBodyBytes(routeLimit, 'RouteDef')
  if (globalLimit !== undefined) return assertMaxBodyBytes(globalLimit, 'DaluoServerOptions')
  return DEFAULT_MAX_BODY_BYTES
}

/** 匹配结果：命中的路由 + 解析出的参数。 */
export interface RouteMatch {
  route: RouteDef
  params: Record<string, string>
}

/**
 * 把路径切成段：**只裁首尾斜杠**（`/a/b/` 与 `/a/b` 同一条），**内部空段保留**。
 *
 * 为什么不做「滤掉所有空段」那种宽容：那会把 `/records//x` 悄悄当成 `/records/x`——
 * 拼错的调用拿到 200 而不是 404，错误被藏起来（本仓对这类「近似匹配」一贯的态度是不做）。
 * 保留空段 ⇒ 段数不同 ⇒ 不匹配 ⇒ 调用方拿到 404，问题当场可见。
 */
export function pathSegments(path: string): string[] {
  const 裁过 = path.replace(/^\/+/, '').replace(/\/+$/, '')
  return 裁过 === '' ? [] : 裁过.split('/')
}

/**
 * 路径模式 vs 实际路径：段数必须相同、字面段相等、`:param` 段捕获。
 * **不做尾斜杠宽容**（`/x/` 与 `/x` 是两条路径——宽容会掩盖拼错的调用，而这里没有兼容负担）。
 */
export function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  const p = pathSegments(pattern)
  const a = pathSegments(pathname)
  if (p.length !== a.length) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < p.length; i += 1) {
    const seg = p[i]!
    if (seg.startsWith(':')) {
      const name = seg.slice(1)
      if (name === '') return null // 光一个 `:` 是写错了——不猜
      const value = a[i]!
      if (value === '') return null // 空段不匹配（`/records//x` 不是 `/records/:id`）
      let 解出的: string
      try {
        解出的 = decodeURIComponent(value)
      } catch {
        return null // 坏百分号编码不是一条合法路径
      }
      params[name] = 解出的
      continue
    }
    if (seg !== a[i]) return null
  }
  return params
}

/**
 * 一条路由的排序权重（**越小越优先**）：参数段少的优先 → 段数多的优先 → 方法精确优先于 `ANY`。
 * 这样 `/records/new` 不会被 `/records/:id` 抢走（那正是注册表最容易出的错）。
 */
function rank(route: RouteDef): [number, number, number] {
  const p = pathSegments(route.path)
  return [p.filter((s) => s.startsWith(':')).length, -p.length, route.method === 'ANY' ? 1 : 0]
}

export interface RouteTable {
  /** 全部登记（按匹配优先级排好）——诊断/自审用。 */
  list(): readonly RouteDef[]
  match(method: string, pathname: string): RouteMatch | null
}

export function createRouteTable(defs: readonly RouteDef[]): RouteTable {
  // **配置错误在建表时就炸**（fail loud，别等线上有人撞上）：`public` 免认证 ⇒ 没有 principal ⇒
  // `roles` 永远无法满足 ⇒ 那条路由会恒 403。这种"写了但永远不成立"的声明要在装配期就报出来。
  for (const d of defs) {
    if (d.auth === 'public' && (d.roles?.length ?? 0) > 0) {
      throw new Error(`路由配置错误：${d.method} ${d.path} 声明了 auth: 'public' 又要 roles——public 没有身份，角色要求恒不成立`)
    }
    // R4：上限也在这里校验（同一个 fail-loud 位置）——建表期就炸，别等第一个请求
    if (d.maxBodyBytes !== undefined) assertMaxBodyBytes(d.maxBodyBytes, `路由 ${d.method} ${d.path}`)
    // 围栏例外只给免认证路由（`RouteFence`）：要凭证的路由豁免 Host 判据 = 闸门拆一半，同样是装配期就该炸的配置错误
    if (d.fence !== undefined && d.auth !== 'public') {
      throw new Error(
        `路由配置错误：${d.method} ${d.path} 声明了 fence: '${d.fence}' 却不是 auth: 'public'`
        + '——要凭证的路由豁免 Host 判据等于把闸门拆一半（围栏例外只给存活探针）',
      )
    }
  }
  const 序 = [...defs].sort((x, y) => {
    const [px, lx, ax] = rank(x)
    const [py, ly, ay] = rank(y)
    return px - py || lx - ly || ax - ay
  })
  return {
    list: () => 序,
    match: (method, pathname) => {
      for (const route of 序) {
        if (route.method !== 'ANY' && route.method !== method) continue
        const params = matchPath(route.path, pathname)
        if (params !== null) return { route, params }
      }
      return null
    },
  }
}
