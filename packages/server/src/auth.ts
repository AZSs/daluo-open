/**
 * **身份（R5）与可插拔认证通道（R6 后半）**——spec/auth-principal.md。
 *
 * 这一层只回答两个问题：**"你是谁"**（`Principal`）与**"这次是怎么认出来的"**（`via`）。
 * **授权判定是纯函数**（`decideAuth`）：给档位、角色要求、验证结果，回放行/401/403——
 * 于是「哪一档配哪种身份会怎样」能直接喂输入验，不必起 HTTP。
 *
 * 为什么 `verified` 要带 `via`：`cookie` 与 `bearer` 是**两条不同的通道**（R6 原话「API 调用走
 * `Authorization: Bearer`；同时兼容 cookie 会话」）。产品接了 verifier 之后，基座从它的返回值里
 * 猜不出这次靠哪条通道认出来的——**猜错就等于档位形同虚设**（声明 `cookie` 的路由被一枚 Bearer 走通）。
 */
import { SESSION_COOKIE, parseCookies, sameToken, verifySession } from './trust.ts'
import type { RouteAuth } from './routes.ts'

/**
 * **每请求解析出来的"你是谁"**（R5 原话要的 `{id, email, roles}`）。
 * `id` 是产品自己的稳定用户标识；`extra` 是给实现方挂东西的地方（tenant / org / claims…），
 * **基座不看它、原样递给处理器**。
 */
export interface Principal {
  id: string
  email?: string
  roles?: readonly string[]
  extra?: Readonly<Record<string, unknown>>
}

/** 验证结果：认出来了，且知道是**哪条通道**认出来的。 */
export interface Verified {
  principal: Principal
  /** `local` = 本机免 token 模式（loopback + 未声明 token）：没有通道可言，见 `decideAuth` ②。 */
  via: 'cookie' | 'bearer' | 'local'
}

/**
 * **可插拔验证器**（R6）。
 *
 * 契约两条（都由判据钉着）：
 * ①认不出回 `undefined`（派发处据档位判 401）；
 * ②**抛异常也按"没认出来"处理**——沿用 `verifySession` 那条纪律的原话（`trust.ts` 头注）：
 *   它跑在请求路径上，抛出去会把「伪造凭证」变成 500，而 **500 比 401 多告诉攻击者一件事**
 *   （这个输入让服务端炸了）。产品要记日志/告警就在自己的 verifier 里做。
 */
export type RequestVerifier = (request: Request) => Promise<Verified | undefined> | Verified | undefined

/** 默认验证器认出来的那个人：**本机持有 launch token 的操作员**（spec 决策 5）。 */
export const LOCAL_PRINCIPAL: Principal = { id: 'local', roles: ['owner'] }

export interface DefaultVerifierOptions {
  launchToken: string
  /** 取当前时间（判据注入，别在纯函数里摸 `Date.now()`）。 */
  now: () => number
}

/**
 * **默认验证器**：与 R1/R6 落的现状**逐字等价**——cookie 过 `verifySession`（签名 + 有效期），
 * bearer 是 `Authorization: Bearer <launchToken>` 的常量时间比较。
 *
 * 两条都有效时取 **cookie**（决策 6：浏览器场景才是两条并存的常态，而 Bearer 是脚本/API 场景；
 * 定死顺序而不是"看谁先算完"——异步 verifier 下后者是竞态）。
 */
export function defaultVerifier(opts: DefaultVerifierOptions): RequestVerifier {
  return (request: Request): Verified | undefined => {
    const cookies = parseCookies(request.headers.get('cookie') ?? undefined)
    if (verifySession(opts.launchToken, cookies[SESSION_COOKIE], opts.now())) {
      return { principal: LOCAL_PRINCIPAL, via: 'cookie' }
    }
    const auth = request.headers.get('authorization') ?? ''
    if (auth.startsWith('Bearer ') && sameToken(auth.slice('Bearer '.length), opts.launchToken)) {
      return { principal: LOCAL_PRINCIPAL, via: 'bearer' }
    }
    return undefined
  }
}

export type AuthDecision = { ok: true; principal: Principal | undefined } | { ok: false; status: 401 | 403; reason: string }

/**
 * **授权判定（纯函数）**。
 *
 * 顺序与理由：
 * ①`public` ⇒ 直接放行，**`principal` 恒为 `undefined`**（决策 3：public 不调用验证器——
 *   产品的 verifier 可能是一次网络往返，而 public 面上跑的是登录页/静态产物/存活探针；
 *   也不让不可信请求触发产品 verifier 的副作用）。
 * ②档位与"认出来的通道"必须相配：声明 `cookie` 的路由**不接受**靠 Bearer 认出来的身份（反之亦然），
 *   `any` 两条都收。不相配 = **没通过**（401），不是 403——那等于"凭证类型不对"。
 *   **例外：`via: 'local'`**（本机免 token 模式）跳过通道匹配——那个模式下根本没有凭证通道，
 *   若还按通道判，所有 `cookie` 路由都会 401，等于"免 token"的声明是假的。
 * ③渠道过了再看角色：声明了 `roles` 就要**全部**具备。缺角色 ⇒ **403**。
 *
 * 401 与 403 的分界（如实记，判据钉着）：**没身份 ⇒ 401**（"你是谁"没答上来）；
 * **有身份但权限不够 ⇒ 403**（答上来了，只是不许）。403 不破反泄漏——它只在**已验证**的请求上出现，
 * 没带凭证的探测者无论目标存不存在一律 401（R1 那条顺序原样保留）。
 */
export function decideAuth(input: {
  auth: RouteAuth
  roles?: readonly string[]
  verified: Verified | undefined
}): AuthDecision {
  if (input.auth === 'public') return { ok: true, principal: undefined }

  if (input.verified === undefined) {
    return { ok: false, status: 401, reason: '未授权：先 POST /auth { token }（token 见启动行）换 cookie，或用 Authorization: Bearer <token>' }
  }
  const 要通道 = input.auth === 'any' ? undefined : input.auth
  if (input.verified.via !== 'local' && 要通道 !== undefined && input.verified.via !== 要通道) {
    return { ok: false, status: 401, reason: `未授权：这条路由要求 ${要通道} 通道，这次是 ${input.verified.via}` }
  }
  const 要角色 = input.roles ?? []
  if (要角色.length > 0) {
    const 有 = new Set(input.verified.principal.roles ?? [])
    const 缺 = 要角色.filter((r) => !有.has(r))
    if (缺.length > 0) {
      return { ok: false, status: 403, reason: `权限不足：这条路由要求角色 ${要角色.join('、')}（缺 ${缺.join('、')}）` }
    }
  }
  return { ok: true, principal: input.verified.principal }
}
