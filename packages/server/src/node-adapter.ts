/**
 * node:http 适配器原语（拆 `server.ts` 第 25 刀）：`IncomingMessage → Fetch Request` 与 pathname 解析。
 *
 * **两条纪律**：
 * 1. **传字节不传字符串**：`toString('utf8')` 会把非 UTF-8 的字节改掉（附件上传判据抓到的真 bug）。
 * 2. **不替客户端补 Host**：HTTP/1.0 可以不带 Host，但那种请求没有浏览器参与、也不该被当作
 *    本机同源页面——让围栏去拒（见 `evaluateTrust` 的「缺 Host → 403」）。占位 host 只用于构造 URL。
 *
 * 适配器的下半（`createDaluoServer`）仍在载体里：它要把 `createDaluoFetch` 的句柄挂到 `Server` 上，
 * 那是载体自己的事。
 */
import type { IncomingMessage } from 'node:http'
import { readCappedBytes } from './request-body.ts'

/**
 * IncomingMessage → Fetch `Request`（node:http 适配器的上半）+ 体积是否超限。
 *
 * `maxBodyBytes`（R4）：**调用方先问 `handle.maxBodyBytesFor(method, pathname)` 再传进来**——
 * body 是在派发（含路由匹配）之前读的，所以"上限"必须在这一层就能确定，否则路由级的
 * `maxBodyBytes` 形同虚设。
 *
 * `signal`：客户端断开时中止——`/events` 靠它停止轮询（否则断连后 watcher 一直转）。
 */
export async function toRequest(req: IncomingMessage, maxBodyBytes: number): Promise<{ request: Request; tooLarge: boolean }> {
  // **不替客户端补 Host**：HTTP/1.0 可以不带 Host，但那种请求没有浏览器参与、
  // 也不该被当作本机同源页面——让围栏去拒（见 evaluateTrust 的「缺 Host → 403」）。
  // URL 需要一个 host 才能构造，故用占位；header 保持 Node 给的原文（可能没有）。
  const method = req.method ?? 'GET'
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string') headers[k] = v
    else if (Array.isArray(v)) headers[k] = v.join(', ')
  }
  const withBody = method !== 'GET' && method !== 'HEAD'
  // **传字节不传字符串**：toString('utf8') 会把非 UTF-8 的字节改掉（附件上传判据抓到的真 bug）
  const read = withBody ? await readCappedBytes(req, maxBodyBytes) : undefined
  const urlHost = headers.host ?? 'localhost' // 仅用于构造 URL；**不会**被当作 Host 传给围栏
  const ac = new AbortController()
  req.on('close', () => ac.abort())
  return {
    tooLarge: read?.tooLarge === true,
    request: new Request(`http://${urlHost}${req.url ?? '/'}`, {
      method,
      headers,
      signal: ac.signal,
      ...(read !== undefined && !read.tooLarge ? { body: read.bytes } : {}),
    }),
  }
}

/**
 * 从 `req.url`（原始 path+query，可能是 `undefined`）取 pathname。
 * 与派发层的 `new URL(request.url).pathname` **同口径**（host 与 pathname 无关，故占位即可）——
 * R4 要拿它去问"这条路径的上限"，两边不一致就会出现"匹配得到却按别的上限读"。
 */
export function urlPathnameOf(rawUrl: string | undefined): string {
  return new URL(rawUrl ?? '/', 'http://localhost').pathname
}
