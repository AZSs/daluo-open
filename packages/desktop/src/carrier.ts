/**
 * 桌面载体的请求重写（`spec/web-desktop-shell.md` 决策 2）。
 *
 * **纯函数、不 import electron**：判据不需要起 GUI，也不需要真窗口。
 *
 * 为什么必须重写：页面 origin 是 `app://daluo`，而服务端的信任围栏只认 **loopback Host**
 * （`spec/web-transport.md` §2，`packages/server/src/trust.ts` 的允许集）。把 URL 换成
 * `http://127.0.0.1/<path>` 是「用服务端本来就会接受的形状说话」——闸的语义一个字没动。
 */
export const 桌面协议 = 'app'
export const 桌面主机 = 'daluo'
/** 页面 origin（CSP 的 `'self'` 就是它）。 */
export const 桌面源 = `app://daluo`
/** 内部请求的 authority：必须是 loopback，否则信任围栏 403。 */
export const 内部主机 = '127.0.0.1'
export const 内部源 = `http://${内部主机}`

/** 这个 URL 是不是本应用自己的地址（协议 + 主机都匹配才认）。 */
export function 是桌面请求(url: URL): boolean {
  /**
   * **端口也要比**（`U-32` 审查 P2）：`app://daluo:8080` 的 hostname 同样是 `daluo`，
   * 但按 WHATWG 它是**另一个源**（`origin` 含端口）。只比 hostname 就等于把另一个源当自己人。
   */
  return url.protocol === `${桌面协议}:` && url.hostname === 桌面主机 && url.port === ''
}

/**
 * 把 `app://daluo/<path>` 重写成 loopback 的内部请求。
 *
 * - 其它 origin 一律返回 `null`（AC-4：协议处理器只服务自己，不替别人转发）；
 * - **重写 `host`、删 `origin`**：`app://daluo` 不是 loopback 主机名，原样透传必然被围栏拒；
 *   `Request` 对象在 undici 里**不会**自动补 Host（只有真发网络时才补），所以必须显式写；
 * - 其余头原样保留（`content-type` / `accept` / `last-event-id` 都是业务语义）；
 * - 方法、查询串、请求体透传（AC-2），响应回来时由调用方原样返回（AC-3 的流不被聚合）。
 */
export function 桌面请求(请求: Request): Request | null {
  const url = new URL(请求.url)
  if (!是桌面请求(url)) return null

  const 头 = new Headers(请求.headers)
  头.delete('origin')
  // 围栏只认 loopback Host（spec/web-transport.md §2）；这个 Request 不经过网络层，不会自动补。
  头.set('host', 内部主机)

  // 只换 origin，path + query 原样——`/events?session=…&after=…` 这类语义都在查询串里。
  const 目标 = `${内部源}${url.pathname}${url.search}`
  const 有体 = 请求.method !== 'GET' && 请求.method !== 'HEAD'
  const 初始: RequestInit & { duplex?: 'half' } = { method: 请求.method, headers: 头 }
  if (有体 && 请求.body !== null) {
    初始.body = 请求.body
    // Node/undici 对「流式 body」要求显式声明半双工；缺了它会在构造期抛。
    初始.duplex = 'half'
  }
  return new Request(目标, 初始)
}

/**
 * **主进程自己发起的内部请求**（`D-08`/`D-09`）：托盘轮询、项目切换这些不经过页面，
 * 所以拿不到页面的那些头 —— 但**围栏一个字节都不放宽**，照样要 loopback Host。
 *
 * 这条是补一个真缺陷的：我第一版直接 `host.fetch(new Request('http://127.0.0.1/tasks'))`，
 * 看起来"url 就是 loopback"，但 `Request` 对象**不带 Host 头**（undici 只在真发网络时补），
 * 于是每条都是 **403「缺少 Host header」**；而轮询把非 ok 当"没有数据"，现场恒为 `{0,0,0}` ——
 * **静默失败伪装成"一切空闲"**。所以内部请求也必须走同一个重写函数，不许自己拼 URL。
 */
export function 内部请求(路径: string, init: RequestInit & { duplex?: 'half' } = {}): Request {
  const 头 = new Headers(init.headers)
  头.delete('origin')
  头.set('host', 内部主机)
  const 目标 = `${内部源}${路径.startsWith('/') ? 路径 : `/${路径}`}`
  return new Request(目标, { ...init, headers: 头 })
}
