/**
 * 传输载体的安全原语（spec/web-transport.md）：**纯函数、零依赖、可单测**。
 *
 * 为什么单独成模块：这一层错了不是「功能不对」而是「把 RCE 交给网络」或「cookie 可伪造」。
 * 与路由/HTTP 解耦后，每条判据都能配阴性样本直接测（不必起服务）。
 *
 * 判据一律用**允许集**（loopback 白名单）而非黑名单——不枚举坏值。
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** 会话 cookie 名（browser 侧按它取）。 */
export const SESSION_COOKIE = 'daluo_session'

/** 会话 cookie 缺省有效期（12 小时——本机开发/使用场景，够长但不无限）。 */
export const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000

/** 只被接受的 loopback 主机名（`DALUO_SERVE_HOST` 的允许集）。 */
const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '::1'])

/** 该 host 是否 loopback（**允许集**语义；可带端口、IPv6 可带方括号）。 */
export function isLoopbackHostname(host: string): boolean {
  const h = host.trim().toLowerCase()
  if (h === '') return false
  // 先看整体（覆盖裸 `::1`：它没有方括号、又含冒号，落到下面的端口切分会被切成空串）
  if (LOOPBACK_NAMES.has(h)) return true
  if (h.startsWith('[')) {
    const end = h.indexOf(']')
    if (end === -1) return false
    const name = h.slice(1, end)
    // `]` 之后只允许「空」或「:端口」——`[::1]evil.com` / `[::1]@x` 都不是 loopback 主机名
    const 余下 = h.slice(end + 1)
    if (余下 !== '' && !/^:\d+$/.test(余下)) return false
    // 方括号里必须是 loopback 名字本体（裸 `::1`），不能是 `::1.` 之类
    return LOOPBACK_NAMES.has(name)
  }
  const idx = h.lastIndexOf(':')
  if (idx === -1) return false
  const name = h.slice(0, idx)
  const port = h.slice(idx + 1)
  if (!/^\d+$/.test(port)) return false // `[::1]` 之外的裸 IPv6 会落到这里 → 端口非数字 → 不是 loopback 主机名
  return LOOPBACK_NAMES.has(name)
}

/**
 * **对外（远程）模式的信任策略**（spec/web-transport.md §8）。
 *
 * 为什么是「加一份声明的允许集」而不是「把 loopback 判定放宽」：§1/§2 存在的唯一理由就是
 * 「agent 能执行命令与写文件，开给网络 = 把 RCE 交给网络」。放宽带宽的是攻击面；
 * 这里要的是把**允许集从「本机」换成「本机 + 声明的那几个」**——判据形状不变（白名单 → 白名单）。
 *
 * 三个字段对应**三件在真实反代后面各自独立的事实**（2026-09-20 实测得出，不是推测：
 * 探针应用读到的请求头显示，平台把 `Host` 原样留在沙箱端点上、而浏览器发的 `Origin`
 * 原样透传）：
 * - `origin`：**浏览器眼里**的那个源——`Origin` 头必须严格等于它；
 * - `host`：那个源的主机名（多数反代会保留 Host，这时它就是合法的 Host）；
 * - `hostSuffix`：**反代不保留 Host 时**（Host 会变成平台内部的端点名）额外放行的主机后缀。
 *   没有它，一个把 Host 改写成内部域名的反代会让**每个请求都 403**——那不是「更安全」，
 *   是应用根本不可用。
 */
export interface PublicTrustPolicy {
  /** 声明的公开源（`scheme//host[:port]`，无尾斜杠）——带 Origin 的请求必须**严格等于**它（界面面）。 */
  origin: string
  /** 公开源的主机名（小写、去方括号）。 */
  host: string
  /** 可选：反代转发时 Host 的允许后缀（以 `.` 开头），用于「Host 被改写成平台内部名」的部署。 */
  hostSuffix?: string
  /**
   * 可选：**受信的浏览器源**（API 面，`spec/web-transport-api-plane.md`，2026-12-02）——逗号分隔的**精确源**，
   * 归一成 `scheme//host[:port]`。`Origin` 在这里 ⇒ 放行且只认 Bearer（派发层执行）、响应带 CORS 头。
   * 不做后缀/通配：沙箱们全在同一个后缀下，允许后缀等于允许「A 沙箱页面打 B 沙箱」。
   * 不给 = 没有 API 面（行为与改动前逐字相同）。
   */
  apiOrigins?: readonly string[]
  /**
   * **全部公开源**（`spec/web-transport-public-deploy.md`，2026-12-02）：`DALUO_SERVE_PUBLIC_ORIGIN` 逗号分隔多值，归一去重；
   * `origin` 是其中第一个（主源）。围栏对它们一视同仁（任一命中即界面面）。手写策略可缺省——按 `[origin]` 处理。
   */
  origins?: readonly string[]
  /** 各公开源的主机名（小写、去方括号）；Host 允许集 = 它们 ∪ `hostSuffix`。手写策略可缺省——按 `[host]` 处理。 */
  hosts?: readonly string[]
}

/** 主机后缀的合法形态（`/^\.[a-z0-9.-]+$/` 太松——`..`、结尾 `.` 这类会变成"匹配一切"）。 */
const HOST_SUFFIX_RE = /^\.[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/

/**
 * 解析对外模式的声明。**它是对外模式的唯一开关**：
 * `origin` 未声明（未设/空串）⇒ 返回 `undefined` = 本机模式，行为与今天逐字相同。
 *
 * 非法值一律 **fail loud**（不静默回落）：这些值错一半就等于闸错一半——
 * ① origin 带路径/查询/片段 ⇒ 不是「源」，拿来比 Origin 必然全拒；
 * ② 非 http(s) ⇒ `new URL` 能解析（如 `ftp://h`），但浏览器不会用它当源，同样是哑闸；
 * ③ 只声明了 `hostSuffix` 却没声明 origin ⇒ 半个对外模式（谁也不认识该信谁），必须拒。
 */
export function resolvePublicTrust(input: {
  origin?: string | undefined
  hostSuffix?: string | undefined
  /** `DALUO_SERVE_TRUSTED_ORIGINS` 原文（逗号分隔；`spec/web-transport-api-plane.md`）。 */
  apiOrigins?: string | undefined
}): PublicTrustPolicy | undefined {
  const rawOrigin = input.origin?.trim() ?? ''
  // 公开源：逗号分隔多值（spec/web-transport-public-deploy.md）；空项当没写
  const 源们 = rawOrigin.split(',').map((x) => x.trim()).filter((x) => x !== '')
  // 写了非空原文、却只有逗号/空白 ⇒ 这是坏声明（2026-12-02 对抗审查）：静默回落成「本机模式」会让
  // 「我明明配了公开源」变成查不出的悬案。其它非法值一律 fail loud，这里同理。
  if (rawOrigin !== '' && 源们.length === 0) {
    throw new Error(`DALUO_SERVE_PUBLIC_ORIGIN 非法：'${input.origin}' —— 给了非空值却没有一个源（只有逗号/空白）`)
  }
  const rawSuffix = input.hostSuffix?.trim().toLowerCase() ?? ''
  // 受信源：逗号分隔、逐项归一；空项当没写（`a,,b` 与 `a,b` 等价）
  const 受信源们 = (input.apiOrigins ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '')
  if (源们.length === 0) {
    if (rawSuffix !== '') {
      throw new Error(
        'DALUO_SERVE_TRUST_HOST_SUFFIX 单独声明没有意义：先声明 DALUO_SERVE_PUBLIC_ORIGIN'
        + '（对外模式的开关，spec/web-transport.md §8）',
      )
    }
    if (受信源们.length > 0) {
      throw new Error(
        'DALUO_SERVE_TRUSTED_ORIGINS 单独声明没有意义：先声明 DALUO_SERVE_PUBLIC_ORIGIN'
        + '（对外模式的开关——没有公开源就没有 API 面，spec/web-transport-api-plane.md）',
      )
    }
    return undefined
  }
  const 公开源们 = 解析公开源(源们)
  let hostSuffix: string | undefined
  if (rawSuffix !== '') {
    if (!HOST_SUFFIX_RE.test(rawSuffix)) {
      throw new Error(
        `DALUO_SERVE_TRUST_HOST_SUFFIX 非法：'${input.hostSuffix}' —— 须以 '.' 开头的合法主机后缀（如 .example.com）`,
      )
    }
    hostSuffix = rawSuffix
  }
  return {
    origin: 公开源们[0]!,
    host: 主机名(公开源们[0]!),
    ...(hostSuffix === undefined ? {} : { hostSuffix }),
    origins: 公开源们,
    hosts: 公开源们.map(主机名),
    ...(受信源们.length === 0 ? {} : { apiOrigins: 解析受信源(受信源们, 公开源们) }),
  }
}

/** 源 → 主机名（小写、去方括号）。 */
function 主机名(源: string): string {
  return bareHostname(new URL(源).hostname).toLowerCase()
}

/**
 * 解析 `DALUO_SERVE_PUBLIC_ORIGIN` 的每一项（`spec/web-transport-public-deploy.md`）：归一成 `scheme//host[:port]`、去重；
 * 非法 **fail loud 并点名那个值**（多值里混进一个坏项，报整串原文没人知道是哪一项）。
 */
function 解析公开源(们: readonly string[]): string[] {
  const 出: string[] = []
  for (const 项 of 们) {
    let u: URL
    try {
      u = new URL(项)
    } catch {
      throw new Error(`DALUO_SERVE_PUBLIC_ORIGIN 非法：'${项}' —— 须是源形态，如 https://daluo.app.example.com`)
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      throw new Error(`DALUO_SERVE_PUBLIC_ORIGIN 非法：'${项}' —— 只接受 http/https（收到 '${u.protocol}'）`)
    }
    if ((u.pathname !== '' && u.pathname !== '/') || u.search !== '' || u.hash !== '') {
      throw new Error(`DALUO_SERVE_PUBLIC_ORIGIN 非法：'${项}' —— 只能是源，不带路径/查询/片段`)
    }
    const 源 = `${u.protocol}//${u.host}`
    if (!出.includes(源)) 出.push(源)
  }
  return 出
}

/**
 * 解析 `DALUO_SERVE_TRUSTED_ORIGINS` 的每一项（`spec/web-transport-api-plane.md`）：**精确源**，归一成
 * `scheme//host[:port]`，去重。非法一律 **fail loud 并点名那个值**——闸错一半等于没有闸：
 * - 解析不了 / 非 http(s)：浏览器不会拿它当源；
 * - 带路径/查询/片段：不是「源」，拿来比 `Origin` 必然全拒（哑闸）；
 * - 含 `*`：不做通配/后缀——那等于把兄弟沙箱的源一起放进来；
 * - 等于公开源本身：写了却永远不成立（界面面先判），与 `roles` + `public` 同类的配置错误。
 */
function 解析受信源(们: readonly string[], 公开源们: readonly string[]): string[] {
  const 出: string[] = []
  for (const 项 of 们) {
    let u: URL
    try {
      u = new URL(项)
    } catch {
      throw new Error(`DALUO_SERVE_TRUSTED_ORIGINS 非法：'${项}' —— 须是精确的源，如 https://qtp.example.com`)
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      throw new Error(`DALUO_SERVE_TRUSTED_ORIGINS 非法：'${项}' —— 只接受 http/https（收到 '${u.protocol}'）`)
    }
    if ((u.pathname !== '' && u.pathname !== '/') || u.search !== '' || u.hash !== '' || u.hostname.includes('*')) {
      throw new Error(`DALUO_SERVE_TRUSTED_ORIGINS 非法：'${项}' —— 须是精确的源（不带路径/查询/片段、不含 *）`)
    }
    const 源 = `${u.protocol}//${u.host}`
    if (公开源们.includes(源)) {
      throw new Error(`DALUO_SERVE_TRUSTED_ORIGINS 里不该列公开源本身：'${项}' —— 那是界面面（cookie 与 Bearer 都认），不是 API 面`)
    }
    if (!出.includes(源)) 出.push(源)
  }
  return 出
}

/** 该主机名是否落在声明的允许集里（`hostSuffix` 缺省时不放行任何后缀）。 */
export function hostInPublicAllowlist(name: string, policy: PublicTrustPolicy): boolean {
  if ((policy.hosts ?? [policy.host]).includes(name)) return true
  const suffix = policy.hostSuffix
  if (suffix === undefined) return false
  // **形状在这里再校一次**（2026-12-02 对抗审查）：`PublicTrustPolicy` 是导出类型，嵌入方可手写策略；
  // 漏了前导点的 `demo.corp` 会让 `endsWith` 命中 `evildemo.corp`。`resolvePublicTrust` 建出来的一定合格，
  // 但这条判据不能依赖「调用方走了解析函数」。
  if (!HOST_SUFFIX_RE.test(suffix)) return false
  return name === suffix.slice(1) || name.endsWith(suffix)
}

/**
 * 解析服务绑定 host：缺省 `127.0.0.1`，**只接受 loopback 值**，其它 fail loud。
 *
 * **对外模式（`policy` 非空）下才放行非 loopback**（spec/web-transport.md §8）：闸不在这一层，
 * 而在「必须先声明公开源」——声明了公开源 = 同时承认了「这个进程对外」这件事。
 * 于是 `DALUO_SERVE_HOST=0.0.0.0` 单独出现仍然是错（会让「我明明填了 0.0.0.0」变成查不出的悬案，
 * 与 `DALUO_SESSION_MAX_TURNS` 同规矩）。
 */
export function resolveServeHost(raw: string | undefined, policy?: PublicTrustPolicy | undefined): string {
  if (raw === undefined || raw.trim() === '') return '127.0.0.1'
  const value = raw.trim()
  if (isLoopbackHostname(value)) return '127.0.0.1'
  if (policy === undefined) {
    throw new Error(
      `DALUO_SERVE_HOST 非法：'${raw}' —— 只接受 loopback（127.0.0.1 / localhost / ::1）。`
      + 'daluo 的 agent 能执行命令与写文件，把端口开给非本机等于把 RCE 交给网络；'
      + '确实要对外请**同时**声明 DALUO_SERVE_PUBLIC_ORIGIN（spec/web-transport.md §8 对外模式）',
    )
  }
  return value
}

/**
 * 围栏判定的结果。`plane: 'api'` = 这条请求来自**受信的浏览器源**（`policy.apiOrigins`，
 * `spec/web-transport-api-plane.md`）：派发层据此切凭据（只认 Bearer）并加 CORS 头。
 * 没带 `plane` 的放行 = 原有的界面面 / 同源 / 服务间请求。
 */
export type TrustVerdict = { ok: true; plane?: 'api' } | { ok: false; status: 403; reason: string }

export interface TrustInput {
  /** 请求的 Host header（HTTP/1.1 必带）。 */
  host?: string | undefined
  /** 浏览器在跨源/非 GET 场景会带。 */
  origin?: string | undefined
  /** `Sec-Fetch-Site`（浏览器主动声明来源关系）。 */
  secFetchSite?: string | undefined
}

/**
 * 围栏的**例外声明**（探针一种，且只在对外模式下成立；2026-12-02 下游审查 issue #2，`postmortem/0017`；
 * 同日就绪探针 `#7` 复用：存活与就绪共用这一个豁免）。
 * 由派发层按路由上的 `fence`（`liveness` / `readiness`）转交——规则本身写在这里（围栏判据的单一来源），不在派发里散一份。
 */
export interface TrustOptions {
  /**
   * 这条请求是**探针**（编排系统的 kubelet 打 `/health` / `/ready`）：**对外模式下**豁免判据一
   * （Host 允许集）——探活的 Host 不带域（K8s 直连 Pod IP、Docker healthcheck、反代内部名），
   * `hostSuffix` 铺不到它；而 `{ok:true}` 不携带任何会话内容，围栏的威胁模型（rebinding）对它无物可失。
   *
   * 三条边界：①判据二/三（Origin / `Sec-Fetch-Site`）与「缺 Host 直接拒」照旧；②**本机模式不认**这条豁免
   * （`policy` 为空时它不起作用——那里 Host 是 rebinding 唯一伪造不了的 header，而探活用 loopback 就够）；
   * ③豁免的是「Host 判据」，不是「只放行某类 IP」——业务面一条不让（见 `trust-public.test.ts`）。
   */
  probe?: boolean
}

/** 去掉 IPv6 的方括号（`[::1]` → `::1`；其它原样）。 */
function bareHostname(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
}

/** host:port 归一（用于同源比较；缺端口视为同源）。 */
function hostPort(value: string): { name: string; port: string | undefined } {
  const v = value.trim().toLowerCase()
  if (v.startsWith('[')) {
    const end = v.indexOf(']')
    const name = v.slice(1, end)
    const port = v.slice(end + 1).replace(/^:/, '') || undefined
    return { name, port }
  }
  const idx = v.lastIndexOf(':')
  if (idx === -1) return { name: v, port: undefined }
  return { name: v.slice(0, idx), port: v.slice(idx + 1) || undefined }
}

/**
 * 这条 `Origin` 是否一个**受信的 API 面源**（精确匹配，`spec/web-transport-api-plane.md`）。
 * 给了就返回浏览器发来的**原始串**（CORS 回显必须逐字回原值，不能回归一化后的）；不是受信源返回 `undefined`。
 *
 * 为什么派发层需要它、而不是等 `evaluateTrust` 的 `plane`：围栏**失败**时（例如 Host 不在允许集）也要把 CORS 头
 * 加在那个 403 上——否则浏览器只看得到「网络错误」，读不到原因（2026-12-02 对抗审查发现的排障盲区）。
 * 它不参与放行判定，只回答「这个响应该不该能被这个源读到」。
 */
export function trustedApiOriginOf(origin: string | undefined, policy?: PublicTrustPolicy | undefined): string | undefined {
  if (origin === undefined || policy?.apiOrigins === undefined) return undefined
  const raw = origin.trim()
  if (raw === '') return undefined
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return undefined
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined
  if (u.username !== '' || u.password !== '') return undefined
  if ((u.pathname !== '' && u.pathname !== '/') || u.search !== '' || u.hash !== '') return undefined
  return policy.apiOrigins.includes(`${u.protocol}//${u.host}`) ? raw : undefined
}

/**
 * 信任围栏（每个请求都过）：本机同源页面来的请求才放行。
 *
 * 三条判据与理由（dsh `client/connection/src/api-request-trust.ts:1-16` 的原理同样适用）：
 * 1. **Host 必须 loopback**——纯 HTTP 下浏览器读请求不附 Origin/Fetch-Metadata，
 *    **Host 是 rebinding 唯一伪造不了的 header**。
 * 2. **带 Origin 则必须与 Host 同源**（主机名 + 端口都比）——拦「跨站页面拿着 cookie 发请求」。
 * 3. **`Sec-Fetch-Site: cross-site` 直接拒**——浏览器会主动声明，有它就用它。
 *
 * 唯一的例外是**探针**（`options.probe`，路由上声明 `fence: 'liveness' | 'readiness'`，即 `/health` 与 `/ready`）：
 * 对外模式下判据一对它让路——探活的 Host 不带域，而它们的响应无物可失；本机模式与判据二/三、缺 Host 一条不让（见 `TrustOptions`）。
 */
export function evaluateTrust(
  input: TrustInput,
  policy?: PublicTrustPolicy | undefined,
  options?: TrustOptions | undefined,
): TrustVerdict {
  const host = input.host?.trim() ?? ''
  if (host === '') return { ok: false, status: 403, reason: '缺少 Host header' }
  // 判据一：Host 必须在**允许集**里。缺省允许集只有 loopback；对外模式（§8）额外放行
  // 声明的公开主机、以及声明的反代主机后缀——判据形状没变（仍是白名单），只是集合多了显式声明项。
  const 是公开主机 = policy !== undefined && hostInPublicAllowlist(hostPort(host).name, policy)
  // 探针豁免（存活 / 就绪）：**只在对外模式下成立**。本机模式下这条判据是 rebinding 的唯一防线，没有任何豁免。
  const 探针豁免 = options?.probe === true && policy !== undefined
  if (!isLoopbackHostname(host) && !是公开主机 && !探针豁免) {
    return {
      ok: false,
      status: 403,
      reason:
        policy === undefined
          ? `Host 不是 loopback（${host}）——拒绝外部/rebinding 访问`
          : `Host 不在允许集（${host}）——只接受 loopback 与声明的公开主机 '${(policy.hosts ?? [policy.host]).join("' / '")}'`
            + (policy.hostSuffix === undefined ? '' : ` / 后缀 '${policy.hostSuffix}'`),
    }
  }
  const site = (input.secFetchSite ?? '').trim().toLowerCase()
  if (site === 'cross-site') {
    return { ok: false, status: 403, reason: 'Sec-Fetch-Site: cross-site' }
  }
  const origin = input.origin?.trim() ?? ''
  if (origin !== '') {
    let parsed: URL
    try {
      parsed = new URL(origin)
    } catch {
      return { ok: false, status: 403, reason: `Origin 无法解析（${origin}）` }
    }
    // **带 userinfo 的 Origin 一律拒**（2026-12-02 对抗审查）：`https://evil.com@a.demo.corp` 的 `URL.host` 是
    // `a.demo.corp`，只比 host 会把它当同源。浏览器不会发这种形态，但「严格等于」不该依赖「攻击者守规矩」。
    if (parsed.username !== '' || parsed.password !== '') {
      return { ok: false, status: 403, reason: `Origin 带 userinfo（${origin}）——不是合法来源` }
    }
    /**
     * **对外模式（§8）**：Origin 必须严格等于声明的那个源，**不给 loopback 例外**——
     * 跨源请求本来就不带 `SameSite=Strict` 的 cookie，放行它只多一个洞、不解决任何真问题。
     *
     * 这条同时是对 `X-Forwarded-Proto` 的处置：**不读它**，只认自己声明的那个源。
     * 中间层把源改坏了就 403（fail loud）——「静默放行」才是这里唯一不能接受的结果。
     *
     * **唯一的例外是 API 面**（`spec/web-transport-api-plane.md`，2026-12-02）：`Origin` 在 `policy.apiOrigins`
     * 里的请求放行并标记 `plane: 'api'`。它不破坏上面那条不变量——**环境凭据不跨源**：同站子域之间
     * `SameSite=Strict` 的 cookie 其实会跟着发（这句原注释没料到的拓扑），所以派发层在 API 面上
     * **只认 Bearer、cookie 一律不算**；放行的是「声明过的调用方 + 它自己的凭据」，不是 cookie。
     * `Sec-Fetch-Site: cross-site` 在这之前已经拒了（用户 2026-12-02 明确保留）：受信源必须与公开源同站。
     */
    if (policy !== undefined) {
      // 「严格等于」要连**不成路径**一起判：`https://h/evil` 的 `URL.host` 也是 `h`，
      // 只比 host 会把它当同源。浏览器不会这么发，但判据不该依赖「攻击者守规矩」。
      const 干净 = (parsed.pathname === '' || parsed.pathname === '/') && parsed.search === '' && parsed.hash === ''
      const got = `${parsed.protocol}//${parsed.host}`
      if (!干净) {
        return { ok: false, status: 403, reason: `Origin（${origin}）不是声明的公开源（${(policy.origins ?? [policy.origin]).join('、')}）` }
      }
      // API 面：声明过的浏览器源 ⇒ 放行，凭据与 CORS 由派发层按这个标记处理（Host 判据在前面已经过了）
      if (policy.apiOrigins?.includes(got) === true) return { ok: true, plane: 'api' }
      const 公开源们 = policy.origins ?? [policy.origin]
      if (!公开源们.includes(got)) {
        return { ok: false, status: 403, reason: `Origin（${origin}）不是声明的公开源（${公开源们.join('、')}）` }
      }
      return { ok: true }
    }
    if (!isLoopbackHostname(parsed.host)) {
      return { ok: false, status: 403, reason: `Origin 不是 loopback（${origin}）` }
    }
    // **严格同源**判定：scheme + 主机名 + 有效端口三者都比（"同源"的定义）。
    // 为什么不能只比端口（2026-09-15 独立自审证伪的旧实现）：`Origin: http://localhost` 对
    // `Host: 127.0.0.1:3000` 会被放行，`Origin: https://127.0.0.1:3000` 也放行——与「同源」声明不符。
    // 浏览器场景下两端必然一致（页面按哪个地址访问、Host 就是哪个），故严格比较不会误伤。
    const want = hostPort(host)
    const wantScheme = 'http:'
    const wantPort = want.port ?? '80' // 本服务只可能是 http（loopback 不加 TLS）
    const gotPort = parsed.port === '' ? (parsed.protocol === 'https:' ? '443' : '80') : parsed.port
    // 主机名比较要**去过方括号**：WHATWG `URL.hostname` 对 IPv6 返回 `[::1]`，
    // 而 `hostPort()` 返回 `::1`——2026-09-15 二次自审实测：不去括号会把「完全一致的 IPv6 同源」误拒。
    if (parsed.protocol !== wantScheme || bareHostname(parsed.hostname) !== want.name || gotPort !== wantPort) {
      return {
        ok: false,
        status: 403,
        reason: `Origin（${origin}）与 Host（${host}）不同源（要求 scheme+主机名+端口全等）`,
      }
    }
  }
  return { ok: true }
}

/** 解析 Cookie header（容忍空白/多个/值里含 `=`）。 */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (header === undefined || header === '') return out
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    const k = part.slice(0, idx).trim()
    const v = part.slice(idx + 1).trim()
    if (k !== '') out[k] = v
  }
  return out
}

function hmac(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex')
}

/** 生成签名 cookie：`<sid>.<exp>.<sig>`（exp = epoch ms）。 */
export function signSession(
  secret: string,
  sessionId: string,
  nowMs: number,
  ttlMs: number = DEFAULT_SESSION_TTL_MS,
): string {
  const exp = nowMs + ttlMs
  return `${sessionId}.${exp}.${hmac(secret, `${sessionId}.${exp}`)}`
}

/**
 * 验签 + 验期。**任何畸形输入都只返回 false，不抛**（它跑在请求路径上，
 * 抛异常会把「伪造 cookie」变成 500 而不是 401）。
 */
export function verifySession(secret: string, cookie: string | undefined, nowMs: number): boolean {
  if (typeof cookie !== 'string' || cookie === '') return false
  const parts = cookie.split('.')
  if (parts.length !== 3) return false
  const [sid, expRaw, sig] = parts as [string, string, string]
  if (sid === '' || expRaw === '' || sig === '') return false
  const exp = Number(expRaw)
  if (!Number.isFinite(exp)) return false
  const want = hmac(secret, `${sid}.${exp}`)
  // 长度不同时 timingSafeEqual 会抛——先比长度（长度不是秘密）
  if (want.length !== sig.length) return false
  if (!timingSafeEqual(Buffer.from(want, 'utf8'), Buffer.from(sig, 'utf8'))) return false
  return exp > nowMs
}

/** 新的 launch token（32 字节 hex，仅进程内有效、只打印给本机用户）。 */
export function newLaunchToken(): string {
  return randomBytes(32).toString('hex')
}

/**
 * 常量时间比较两个 token（长度不同直接 false——长度不是秘密）。
 * 放在这里而不是 `server.ts`：它是**传输原语**，`auth.ts` 的默认验证器与 `/auth` 端点都要用，
 * 而 `@daluo/server` 的包面本来就导出这一层（嵌入方自己挂载体时用得着）。
 */
export function sameToken(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}
