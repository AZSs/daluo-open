/**
 * **请求处理器的装配**（从 `server.ts` 拆出，`D-18` 多窗口时 `server.ts` 撞了源码预算）。
 *
 * 只做一件事：把「路由表 + 静态挂载 + 验证器 + 信任策略 + 上限 + 本 host 归属」交给
 * `createFetchHandler`。拆出来的动机纯粹是**体积**（`server.ts` 的 ceiling 只降不升），
 * 不是改变分层 —— 顺序与三条纪律仍在 `server-handle.ts` 的头注里。
 */
import type { RequestVerifier } from './auth.ts'
import { createFetchHandler, type FetchHandler } from './server-handle.ts'
import type { RouteTable } from './routes.ts'
import type { StaticMount } from './static.ts'
import type { PublicTrustPolicy } from './trust.ts'

export interface 请求处理器输入 {
  readonly routes: RouteTable
  readonly staticMounts: readonly StaticMount[]
  readonly verifier: RequestVerifier
  /** 本 host 的归属 id（`D-18`）：请求整段包进 `runAsHost`，后台任务才记得住"谁起的"。 */
  readonly hostOwner: string
  readonly trust?: PublicTrustPolicy
  readonly maxBodyBytes?: number
  readonly serveStatic: (mount: StaticMount, subPath: string, method: string, pathname: string) => Promise<Response>
}

export function 造请求处理器(input: 请求处理器输入): { fetchHandler: FetchHandler; maxBodyBytesFor: FetchHandler['maxBodyBytesFor'] } {
  const fetchHandler = createFetchHandler({
    routes: input.routes,
    staticMounts: input.staticMounts,
    verifier: input.verifier,
    hostOwner: input.hostOwner,
    ...(input.trust === undefined ? {} : { trust: input.trust }),
    ...(input.maxBodyBytes === undefined ? {} : { maxBodyBytes: input.maxBodyBytes }),
    serveStatic: input.serveStatic,
  })
  return { fetchHandler, maxBodyBytesFor: fetchHandler.maxBodyBytesFor }
}
