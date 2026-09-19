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
    return end !== -1 && LOOPBACK_NAMES.has(h.slice(1, end))
  }
  const idx = h.lastIndexOf(':')
  if (idx === -1) return false
  const name = h.slice(0, idx)
  const port = h.slice(idx + 1)
  if (!/^\d+$/.test(port)) return false // `[::1]` 之外的裸 IPv6 会落到这里 → 端口非数字 → 不是 loopback 主机名
  return LOOPBACK_NAMES.has(name)
}

/**
 * 解析服务绑定 host：缺省 `127.0.0.1`；**只接受 loopback 值**，其它 fail loud。
 *
 * 为什么不是「静默回落成 127.0.0.1」：那会让「我明明填了 0.0.0.0」变成查不出的悬案——
 * 用户以为开了对外、其实没有（或反之）。与 `DALUO_SESSION_MAX_TURNS` 同规矩。
 */
export function resolveServeHost(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === '') return '127.0.0.1'
  if (!isLoopbackHostname(raw)) {
    throw new Error(
      `DALUO_SERVE_HOST 非法：'${raw}' —— 只接受 loopback（127.0.0.1 / localhost / ::1）。`
      + 'daluo 的 agent 能执行命令与写文件，把端口开给非本机等于把 RCE 交给网络（spec/web-transport.md）',
    )
  }
  return '127.0.0.1'
}

export type TrustVerdict = { ok: true } | { ok: false; status: 403; reason: string }

export interface TrustInput {
  /** 请求的 Host header（HTTP/1.1 必带）。 */
  host?: string | undefined
  /** 浏览器在跨源/非 GET 场景会带。 */
  origin?: string | undefined
  /** `Sec-Fetch-Site`（浏览器主动声明来源关系）。 */
  secFetchSite?: string | undefined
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
 * 信任围栏（每个请求都过）：本机同源页面来的请求才放行。
 *
 * 三条判据与理由（dsh `client/connection/src/api-request-trust.ts:1-16` 的原理同样适用）：
 * 1. **Host 必须 loopback**——纯 HTTP 下浏览器读请求不附 Origin/Fetch-Metadata，
 *    **Host 是 rebinding 唯一伪造不了的 header**。
 * 2. **带 Origin 则必须与 Host 同源**（主机名 + 端口都比）——拦「跨站页面拿着 cookie 发请求」。
 * 3. **`Sec-Fetch-Site: cross-site` 直接拒**——浏览器会主动声明，有它就用它。
 */
export function evaluateTrust(input: TrustInput): TrustVerdict {
  const host = input.host?.trim() ?? ''
  if (host === '') return { ok: false, status: 403, reason: '缺少 Host header' }
  if (!isLoopbackHostname(host)) {
    return { ok: false, status: 403, reason: `Host 不是 loopback（${host}）——拒绝外部/rebinding 访问` }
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
    // origin 是 "null"（沙箱 iframe / file://）时 URL 解析会失败，上面已拒。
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
