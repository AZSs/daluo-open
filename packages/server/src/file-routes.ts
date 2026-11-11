/**
 * 工作区**文件面**五条（拆 `server.ts`，第 12 刀）：`GET /files`（列目录）、`GET/POST /file`
 * （读/写）、`GET /file/raw`（原始字节）、`GET /file-version`（版本戳）、`GET /watch`（变更 SSE）。
 *
 * **搬运动机**：这一族只认「当前根 + 盘面订阅集」。读写原语与路径门早就在 `files.ts`
 * （`resolveWorkspacePath` / `readWorkspaceText` / `statWorkspaceVersion`…），这里只是它们的 HTTP 声明；
 * 订阅集（`文件订阅集`，`spec/file-watch.md` `G2-40`）由载体持有并 `close`，按 `taskId` 隔离订阅者。
 *
 * **两条纪律**：
 * 1. **用户输入决定路径的地方一个都别绕开 `resolveWorkspacePath`**（`files.ts` 的唯一边界；
 *    错误一律经 `fileErrorStatus` 映射成 400/403/404，别自己造码）。
 * 2. **`/watch` 的订阅键是 `taskId`**（不是连接对象）：同一会话重连要能接上同一条订阅，
 *    断连只摘自己那一个——摘错了会让别人的面板静默停更。
 */
import { basename } from 'node:path'

import { 缺省忽略, type 文件订阅集 as 文件订阅集类型 } from '@daluo/core/internal'

import { HEARTBEAT_FRAME, HEARTBEAT_MS, resolveSessionFile } from './events.ts'

import {
  fileErrorStatus,
  listWorkspace,
  rawContentType,
  readWorkspaceBytes,
  readWorkspaceText,
  resolveWorkspacePath,
  statWorkspaceVersion,
} from './files.ts'
import { NOSNIFF, json } from './http-primitives.ts'
import type { RouteDef } from './routes.ts'
import { sessionsDirOf } from './session-summaries.ts'

export interface FileRoutesDeps {
  /** 当前根（载体里的 `let`，切根会变 ⇒ 只收 getter）。 */
  readonly root: () => string
  /** 盘面订阅集（载体持有并在关闭时 `close`；这里只 `订阅`）。 */
  readonly watches: 文件订阅集类型
}

export function fileRoutes(deps: FileRoutesDeps): RouteDef[] {
  const root = deps.root
  const { watches } = deps
  return [
    {
      method: 'GET',
      path: '/files',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        try {
          return json(200, await listWorkspace(root(), url.searchParams.get('path') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      },
    },
    {
      method: 'GET',
      path: '/file',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        // 缺省不传 ⇒ undefined；传了但非数字/越界 ⇒ NaN 落到 readWorkspaceText 判成 400（不在这里悄悄兜底）
        const num = (name: string): number | undefined => {
          const value = url.searchParams.get(name)
          return value === null ? undefined : Number(value)
        }
        try {
          const page = await readWorkspaceText(root(), url.searchParams.get('path') ?? '', {
            offset: num('offset'),
            limit: num('limit'),
          })
          return json(200, page, NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      },
    },
    {
      method: 'GET',
      path: '/file/raw',
      // R6：cookie 或 Bearer **任一**有效（与 /file、/files、/file-version 同族）。
      auth: 'any',
      /**
       * **原始字节读面**（模块 10 P1 图片预览）：`/file` 是文本页——UTF-8 fatal 解码（图片会 415）、
       * 每页 2 MiB（大图会 413）、且按行分页（字节会被换行语义改动）。图片预览要的是**原始字节**，
       * 所以单开这条：不解码、不分页、**超 16 MiB 拒绝（413）而不是截断**（半张图比报错更坏）。
       *
       * content-type 只认图片扩展名（`rawContentType`），其余一律 `application/octet-stream`——
       * 工作区里的 `.html` **绝不**能被当文档解释（存储型 XSS 的经典入口；nosniff 是第二道防线）。
       */
      run: async (request, ctx) => {
        const { url, method } = ctx
        const rel = url.searchParams.get('path') ?? ''
        try {
          const raw = await readWorkspaceBytes(root(), rel)
          return new Response(raw.bytes, {
            status: 200,
            headers: {
              'content-type': rawContentType(rel),
              // 与静态资源同两条纪律：不猜类型、不缓存（预览要看到磁盘上当前那份）
              'x-content-type-options': 'nosniff',
              'cache-control': 'no-store',
              'content-length': String(raw.size),
              // `image/svg+xml` 的脚本在 `<img>` 里不执行，但**直接导航**到这条 URL 时会在同源执行
              // （nosniff 不防这个）。沙箱 CSP 让这条永远只是「资源」：脚本/表单/同源读全关。
              'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            },
          })
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      },
    },
    {
      method: 'GET',
      path: '/file-version',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        try {
          return json(200, await statWorkspaceVersion(root(), url.searchParams.get('path') ?? ''), NOSNIFF)
        } catch (error) {
          const { status, body } = fileErrorStatus(error)
          return json(status, body, NOSNIFF)
        }
      },
    },
    {
      method: 'GET',
      path: '/watch',
      // R6：cookie 或 Bearer **任一**有效（与 /events /live /terminal/events 同族）。
      auth: 'any',
      /**
       * **工作区变更订阅**（spec/file-watch.md；`G2-40`）：把「磁盘变了」这件事推给页面。
       *
       * 为什么它不是 `/events` 的一部分：`/events` 的真相是**会话日志**（append-only + fold），
       * 文件变动**不是**事件、不进日志（用户拍板过的既决）——它是一条**过程态**通道，
       * 与 `/live` 同档：可丢、可重连、不写盘。此前页面只能靠「会话事件来了就探一眼」
       * （`page.js` 的 `scheduleVersionProbe`）⇒ 用户在编辑器里存盘、后台进程写产物、
       * `git checkout` 换分支，页面全都看不见（那是这条通道存在的唯一理由）。
       *
       * 帧：`ready`（水位/监听模式，告诉页面「接到哪儿了、有没有漏看」）→ `change`（一条变更，
       * `id:` 就是 seq）→ `gap`（起点滑出保留窗口，页面该**整块重取**，不许当成「只差这几条」）。
       * 重连靠浏览器的 `Last-Event-ID`：带上就**按 seq 续取**（够得着的补发，够不着的老实报 gap）。
       */
      run: async (request, ctx) => {
        const { url } = ctx
        let 会话名: string
        try {
          // 只用来当隔离键，但仍过同一道路径门（`/events` 同款）：越界/带分隔符的键直接 400，
          // 别让一个 `../x` 变成一条永远不会被认领的订阅。
          会话名 = basename(resolveSessionFile(sessionsDirOf(root()), url.searchParams.get('session') ?? ''))
        } catch (error) {
          return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
        }
        const 订 = watches.订阅({ root: root(), taskId: 会话名 })
        const encoder = new TextEncoder()
        const queue: string[] = []
        const MAX_QUEUE = 1024
        let closed = false
        let target: ReadableStreamDefaultController<Uint8Array> | undefined
        let 丢过 = false
        const flush = (): void => {
          const c = target
          if (c === undefined || closed) return
          while (queue.length > 0 && (c.desiredSize ?? 1) > 0) {
            try { c.enqueue(encoder.encode(queue.shift()!)) } catch { closed = true; return }
          }
        }
        const push = (frame: string): void => {
          if (closed) return
          // 满则丢最旧：变更帧**可丢**（页面下一次会整块重取），但**丢过就要说**
          // ——「少了几条却看着像全都收到了」比丢帧本身更坏（与 /terminal/events 同一处分叉）。
          if (queue.length >= MAX_QUEUE) { queue.shift(); 丢过 = true }
          queue.push(frame)
          flush()
        }
        const 发 = (e: { seq: number; kind: string; path: string }): void => {
          push(`id: ${e.seq}\ndata: ${JSON.stringify({ kind: 'change', event: e })}\n\n`)
        }
        // 续取：`Last-Event-ID`（浏览器重连自带）优先于 `?since=`。够得着就补发，够不着就报 gap。
        const 起点 = Number(request.headers.get('last-event-id') ?? url.searchParams.get('since') ?? '0')
        const 补 = 订.取(Number.isFinite(起点) && 起点 > 0 ? 起点 : 0)
        if (补.断档) push(`data: ${JSON.stringify({ kind: 'gap', seq: 补.seq })}\n\n`)
        for (const e of 补.events) 发(e)
        const 水位 = 订.状态()
        push(`data: ${JSON.stringify({ kind: 'ready', seq: 订.取().seq, taskId: 会话名, mode: 水位.mode, dirs: 水位.dirs, truncated: 水位.truncated, ignores: 缺省忽略 })}\n\n`)
        const off = 订.on(发)
        const beat = setInterval(() => {
          if (丢过) { 丢过 = false; push(`data: ${JSON.stringify({ kind: 'gap', seq: 0 })}\n\n`) }
          push(HEARTBEAT_FRAME)
        }, HEARTBEAT_MS)
        const stop = (): void => {
          if (closed) return
          closed = true
          off()
          clearInterval(beat)
          订.close() // 订阅集里最后一个走的人会把盘面监听一起收掉（不泄漏 watcher/定时器）
          try { target?.close() } catch { /* 已经关了 */ }
        }
        request.signal.addEventListener('abort', stop, { once: true })
        const stream = new ReadableStream<Uint8Array>({
          start(controller) { target = controller; flush() },
          pull() { flush() },
          cancel() { stop() },
        })
        return new Response(stream, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-store',
            connection: 'keep-alive',
          },
        })
      },
    },
  ]
}
