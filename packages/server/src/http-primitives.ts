/**
 * HTTP 层的**共享原语**（`server.ts` 拆分第 1 刀，2026-11-11）。
 *
 * 为什么单独一个文件：`json()` 是**全仓所有端点的唯一响应漏斗**（R3 错误码补全在这里），
 * `readJsonObject()` 是多个 POST 端点共用的读体小函数。它们本来住在 `server.ts` 里，
 * 而拆分后每个路由模块都要 import 同一份 —— 放在任何一个路由模块里都会造成「A 模块 import B 模块只为拿 json」
 * 这种反向依赖，所以提到最底层（只依赖 `error-codes.ts`，不认识任何路由）。
 *
 * 与 `routes.ts` 的分工：`routes.ts` 是**匹配与声明**（纯函数，判据直接喂输入），
 * 本文件是**响应构造**（碰 `Response`，但不碰 IO、不碰闭包状态）。
 */
import { withErrorCode } from './error-codes.ts'

/**
 * **JSON 响应的唯一漏斗**（R3；spec/web-errors.md）：`status >= 400` 时经 `withErrorCode` 补 `code`
 * ——能由状态码推出的（400/401/403/404/405/409/413/415/500/501）不必每条手写，于是**不会漂移**
 * （改前实测：202 处错误响应里 36 处没有 code）。要更具体的码就在 payload 里显式写（`busy` 之于 409）。
 *
 * 抛出的三种情形（码不在词表 / 状态码没缺省码又没给 / 体不是对象）都会落进派发层的 `try`
 * ⇒ 最坏是一条带 `code: 'internal'` 的 500，而不是空 body。
 *
 * 注入路由（`RouteDef.run` 返回的 `Response`）**不经过这里**——产品自己的信封是它自己的事（决策 1）。
 */
export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(withErrorCode(status, body)), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

/**
 * 文件读面的响应头：`nosniff` 是**必须**的，不是顺手加的——这条端点回吐的是**工作区里的文件内容**，
 * 没有 nosniff 时一个内容像 HTML 的文件有被浏览器当文档解释的余地（存储型 XSS 的经典入口）。
 * 回吐的是 JSON 且页面一律 textContent 渲染，但两道都要在（同一节课：不靠单一防线）。
 */
export const NOSNIFF: Record<string, string> = { 'x-content-type-options': 'nosniff' }

/** 读一个 JSON 对象体（空体 = `{}`；非对象/坏 JSON = null ⇒ 400）。多个 POST 端点共用。 */
export async function readJsonObject(req: Request): Promise<Record<string, unknown> | null> {
  const raw = await req.text()
  if (raw.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}
