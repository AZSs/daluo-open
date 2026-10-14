/**
 * 联网抓取（spec/web-fetch.md）：web_fetch 的传输层——SSRF 校验 + pin 直连 + 重定向逐跳校验 + 超时/body 上限。
 * 防 DNS rebinding：resolvePublicHost 校验后，把解析 IP 作为连接地址直连（servername 保 SNI、Host 头保虚拟主机），
 * 校验与连接同一地址，rebinding 无 TOCTOU 窗口。不引第三方依赖（node:http/https 原生）。
 * allowPrivateHosts 仅供测试注入（默认 false——连 localhost demo server 的测试显式打开）。
 */
import http from 'node:http'
import https from 'node:https'
import { assertFetchableUrl, resolvePublicHost } from './ssrf.ts'
import { 解码文本, 解析字符集 } from './charset.ts'

export interface FetchTextResult {
  status: number
  contentType: string
  text: string
  /** 实际用来解码的字符集（`G2-05`）：`utf-8` / 声明的标签 / BOM 判定值。 */
  charset: string
  /** 解码**不如实**时的说明（缺声明又不像 UTF-8、或声明的标签本机不认）——消费方必须带给模型。 */
  decodeNote?: string
}

export interface FetchTextOptions {
  maxRedirects?: number // 缺省 5
  timeoutMs?: number // 缺省 30_000
  maxBytes?: number // 缺省 2MB
  allowPrivateHosts?: boolean // 测试注入：允许私网（缺省 false）
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024

/** 用原生 request 抓一次（已 pin 到解析 IP），读 body 限 maxBytes、超时 timeoutMs。 */
function requestOnce(
  proto: 'http:' | 'https:',
  connectHost: string,
  port: number,
  servername: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ status: number; contentType: string; text: string; charset: string; decodeNote?: string; location?: string }> {
  const mod = proto === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const req = mod.request(
      {
        hostname: connectHost,
        port,
        servername: proto === 'https:' ? servername : undefined,
        method: 'GET',
        headers: { Host: servername, 'User-Agent': 'daluo-web-fetch/1.0', ...headers },
      },
      (res) => {
        const status = res.statusCode ?? 0
        const 原始类型头 = String(res.headers['content-type'] ?? '')
        const contentType = 原始类型头.split(';')[0]!.trim()
        const location = res.headers.location
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > maxBytes) {
            req.destroy()
            reject(new Error(`webfetch: 响应超过 ${maxBytes} 字节上限，已中止`))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          // 字符集（`G2-05`）：`charset=` 优先、HTML 嗅 `<meta>`、BOM 最权威；解不了就如实标注
          const 字节 = Buffer.concat(chunks)
          const 解 = 解码文本(字节, 解析字符集(原始类型头, 字节))
          resolve({
            status, contentType, location, text: 解.text, charset: 解.编码,
            ...(解.如实 !== undefined ? { decodeNote: 解.如实 } : {}),
          })
        })
        res.on('error', reject)
      },
    )
    req.setTimeout(timeoutMs, () => {
      req.destroy()
      reject(new Error(`webfetch: 请求超时（${timeoutMs}ms）`))
    })
    req.on('error', (err) => {
      if (err instanceof Error && err.message.includes('超过')) reject(err)
      else reject(new Error(`webfetch: 网络错误（${err instanceof Error ? err.message : String(err)}）`))
    })
    req.end()
  })
}

/**
 * 抓取 URL 文本。重定向手动跟随（每跳重新走 SSRF 校验），上限 maxRedirects。
 * 缺省拒绝私网/元数据/localhost（SSRF）；allowPrivateHosts 供测试注入放开。
 */
export async function fetchPublicText(raw: string, opts: FetchTextOptions = {}): Promise<FetchTextResult> {
  const maxRedirects = opts.maxRedirects ?? 5
  const timeoutMs = opts.timeoutMs ?? 30_000
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  let url = assertFetchableUrl(raw)
  const proto = url.protocol as 'http:' | 'https:'

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const hostname = url.hostname
    const port = url.port ? Number(url.port) : proto === 'https:' ? 443 : 80
    // SSRF 校验 + 解析（pin 直连第一地址）
    let connectHost = hostname
    if (!opts.allowPrivateHosts) {
      const { addresses } = await resolvePublicHost(hostname)
      connectHost = addresses[0]!
    }
    const result = await requestOnce(proto, connectHost, port, hostname, {}, timeoutMs, maxBytes)
    if (result.status >= 300 && result.status < 400 && result.location) {
      if (hop === maxRedirects) throw new Error(`webfetch: 重定向超过 ${maxRedirects} 次`)
      url = new URL(result.location, url) // 每跳重新校验（下轮 assertFetchableUrl + resolvePublicHost）
      continue
    }
    return {
      status: result.status, contentType: result.contentType, text: result.text, charset: result.charset,
      ...(result.decodeNote !== undefined ? { decodeNote: result.decodeNote } : {}),
    }
  }
  throw new Error('webfetch: 重定向循环')
}
