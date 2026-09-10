/**
 * SSRF 防护（spec/web-fetch.md）：web_fetch 工具的联网安全纯函数层。
 * 禁私网/元数据/保留地址、IPv6 内嵌 v4 形态、localhost/*.internal；协议白名单 http/https。
 * 防 DNS rebinding：不靠「先解析校验再 fetch」——调用方把解析并校验后的 IP 直连（servername 保 SNI、
 * Host 头保虚拟主机），校验与连接同一地址，rebinding 无窗口。本模块只出判定 + 解析，不碰 fetch。
 */
import { lookup } from 'node:dns/promises'
import net from 'node:net'

/** 主机名黑名单（含尾点归一后）。 */
const BLOCKED_HOSTS = new Set(['localhost', 'metadata.google.internal'])

/** 主机名后缀黑名单。 */
function isBlockedHostSuffix(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')
}

/** 小写 + 去尾点归一（IPv6 字面量保持原样，`[::1]` 由调用方剥离方括号）。 */
export function normalizeHost(host: string): string {
  let h = host.trim().toLowerCase()
  while (h.endsWith('.')) h = h.slice(0, -1)
  return h
}

/** 两个 16 位 hex 组 → 点分十进制 v4（NAT64/6to4 内嵌地址解出）。 */
function hexPairToV4(g1: string, g2: string): string {
  const n1 = Number.parseInt(g1 || '0', 16)
  const n2 = Number.parseInt(g2 || '0', 16)
  return `${n1 >> 8}.${n1 & 0xff}.${n2 >> 8}.${n2 & 0xff}`
}

/**
 * 判断 IP 是否落在禁段。IPv4：私网/回环/链路本地/元数据/保留/组播/广播；
 * IPv6：回环、ULA(fc00::/7)、链路本地(fe80::/10)、组播(ff00::/8)、未指定(::)、
 * 内嵌 v4（v4-mapped ::ffff:0:0/96、NAT64 64:ff9b::/96、6to4 2002::/16——解出内嵌 v4 再判）。
 */
export function isBlockedIp(ip: string): boolean {
  const v = net.isIP(ip)
  if (v === 4) {
    const parts = ip.split('.').map((n) => Number(n))
    const a = parts[0]!
    const b = parts[1]!
    if (a === 0) return true // 0.0.0.0/8
    if (a === 10) return true // 10/8
    if (a === 100 && b >= 64 && b <= 127) return true // 100.64/10 (CGNAT)
    if (a === 127) return true // 127/8
    if (a === 169 && b === 254) return true // 169.254/16（含 169.254.169.254 元数据）
    if (a === 172 && b >= 16 && b <= 31) return true // 172.16/12
    if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true // 192.0.0/24, 192.0.2/24
    if (a === 192 && b === 168) return true // 192.168/16
    if (a === 198 && (b === 18 || b === 19)) return true // 198.18/15
    if (a === 198 && b === 51 && parts[2] === 100) return true // 198.51.100/24
    if (a === 203 && b === 0 && parts[2] === 113) return true // 203.0.113/24
    if (a >= 224) return true // 224/4 组播 + 240/4 保留
    return false
  }
  if (v === 6) {
    if (ip === '::' || ip === '::1') return true
    const lower = ip.toLowerCase()
    // v4-mapped ::ffff:a.b.c.d
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
    if (mapped) return isBlockedIp(mapped[1]!)
    // NAT64 64:ff9b::/96：内嵌 v4 在最后 32 位（2 个 16 位 hex 组）
    const nat64 = /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower)
    if (nat64) return isBlockedIp(hexPairToV4(nat64[1]!, nat64[2]!))
    // 6to4 2002::/16：内嵌 v4 在 2002: 后 32 位
    const sixTo4 = /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/.exec(lower)
    if (sixTo4) return isBlockedIp(hexPairToV4(sixTo4[1]!, sixTo4[2]!))
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true // fc00::/7 ULA
    if (/^fe[89ab]/.test(lower)) return true // fe80::/10 链路本地
    if (lower.startsWith('ff')) return true // ff00::/8 组播
    return false
  }
  return false
}

/** 把主机名解析为地址；任一地址落禁段 → 抛（SSRF 拦截）。返回全部地址供调用方直连。 */
export async function resolvePublicHost(host: string): Promise<{ addresses: string[] }> {
  const norm = normalizeHost(host)
  if (isBlockedHostSuffix(norm)) {
    throw new Error(`SSRF 拦截：主机名 ${norm} 为本地/内部地址`)
  }
  if (net.isIP(norm)) {
    if (isBlockedIp(norm)) throw new Error(`SSRF 拦截：IP ${norm} 为私网/保留地址`)
    return { addresses: [norm] }
  }
  const records = await lookup(norm, { all: true })
  const addresses = records.map((r) => r.address)
  for (const a of addresses) {
    if (isBlockedIp(a)) throw new Error(`SSRF 拦截：${norm} 解析到私网/保留地址 ${a}`)
  }
  return { addresses }
}

/** 校验 URL 可抓（协议 http/https；host 非空）。返回 URL 对象（调用方进一步 resolvePublicHost）。 */
export function assertFetchableUrl(raw: string): URL {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new Error('webfetch: URL 非法')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`webfetch: 仅支持 http/https（得到 ${u.protocol}）`)
  }
  if (!u.hostname) throw new Error('webfetch: URL 缺 host')
  return u
}
