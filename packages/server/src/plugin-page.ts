/**
 * 页面侧插件贡献的**载体端**（`spec/plugin-page.md`）：
 * ①`GET /plugin-assets/<id>/<mount>/<file>`——静态素材，**支持 Range**（视频要能拖动/边下边播）；
 * ②`GET /plugin-data/<id>/<name>`——现问插件要 JSON（设置、清单这类会变的东西）。
 *
 * **与 `static.ts` 共用同一套路径门**（`staticSubPath` 先解码再逐段拒、`resolveStaticTarget` 做
 * realpath 包含判定）——不另写一份的原因很直接：URL 路径的穿越写法（`%2e%2e` / `%2f` / `%00`）
 * 只有一份正确答案，两份门必然漂。这里只补 `static.ts` 没有的两件事：**Range** 与**流式读**。
 *
 * **为什么必须流式 + Range**：启动动画的素材是几十 MB 的 mp4，浏览器播视频时先发
 * `Range: bytes=0-`、再按需续取；`readStaticFile` 那条路（整读进内存 + 16 MiB 上限）既撑不住，
 * 也会让「拖进度条」退化成重新下载。Range 的语义按 RFC 9110 只做**单段**；
 * 多段请求（`bytes=0-1,3-4`）**忽略 Range 回整个文件**（合法且简单——没有浏览器用它取视频）。
 */
import type { FileHandle } from 'node:fs/promises'
import { Readable } from 'node:stream'

import { PluginPageError, type DecisionAssembly, type PluginPageAsset, type PluginPageRegistry } from '@daluo/core/internal'
import { mimeOf, openVerifiedStaticFile, resolveStaticTarget } from './static.ts'
import type { RouteDef } from './routes.ts'

/** 素材响应的公共头：不缓存（URL 无版本指纹）+ 禁嗅探（同 `static.ts` 的理由）。 */
const ASSET_HEADERS: Readonly<Record<string, string>> = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'accept-ranges': 'bytes',
}

/** 失败响应（形状与 `server.ts` 的 `json()` 同口径：`{ error, code? }`）。 */
function 问题(status: number, error: string, code?: string): Response {
  return new Response(JSON.stringify(code === undefined ? { error } : { error, code }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  })
}

/** 解析出来的单段区间（闭区间，`end` 含）。 */
export interface RangeSpan {
  start: number
  end: number
}

/**
 * 解析 `Range` 头（纯函数，判据直接喂输入）。
 *
 * 返回 `undefined` = **没有 Range 或该忽略它**（含多段、非 `bytes` 单位——RFC 允许服务端忽略）；
 * 返回 `null` = 语法合法但**不可满足**（载体回 416 + `content-range: bytes *\/size`）。
 *
 * 只做单段（`bytes=a-b` / `bytes=a-` / `bytes=-n`）：多段响应要 multipart/byteranges，
 * 而浏览器取视频只用单段；多段请求按 RFC 9110 §14.2「服务端可以忽略 Range」回整文件。
 */
export function parseRange(header: string | null, size: number): RangeSpan | null | undefined {
  if (header === null || header.trim() === '') return undefined
  const 匹配 = /^bytes=(\d*)-(\d*)$/u.exec(header.trim())
  if (匹配 === null) return undefined // 多段 / 其它单位：忽略（不是错误）
  const 起 = 匹配[1] ?? ''
  const 止 = 匹配[2] ?? ''
  if (起 === '' && 止 === '') return undefined
  if (起 === '') {
    // 后缀形式 `bytes=-N`：最后 N 字节
    const n = Number(止)
    if (!Number.isSafeInteger(n) || n <= 0) return null
    const start = Math.max(0, size - n)
    return size === 0 ? null : { start, end: size - 1 }
  }
  const start = Number(起)
  if (!Number.isSafeInteger(start) || start < 0) return null
  if (start >= size) return null
  if (止 === '') return { start, end: size - 1 }
  const 原始止 = Number(止)
  if (!Number.isSafeInteger(原始止) || 原始止 < start) return null
  return { start, end: Math.min(原始止, size - 1) }
}

/** 读**已身份复核的 fd** 的一段（`end` 含）→ web `ReadableStream`（autoClose 负责收 fd）。 */
function streamSlice(handle: FileHandle, span?: RangeSpan): ReadableStream {
  const stream = handle.createReadStream({
    autoClose: true,
    ...(span === undefined ? {} : { start: span.start, end: span.end }),
  })
  return Readable.toWeb(stream) as unknown as ReadableStream
}

/**
 * 服务一个素材文件。
 *
 * `fileRaw` 是 URL 上**未解码**的那一段（`matchPath` 已经解出一份，但门要的是原始形态：
 * 先解码再判才是门，判过的再编码等于没判）。
 *
 * 分档（与 `static.ts` 同口径）：400 = 路径形状不对（可自查）；404 = 没这个文件（含指向界外的软链）；
 * 500 = 挂载本身配坏了（目录不存在/不是绝对路径，运维看）。
 */
export async function servePluginAsset(mount: PluginPageAsset, fileRaw: string, request: Request): Promise<Response> {
  const 子路径 = fileRaw === '' ? '/' : '/' + fileRaw
  const 解析 = await resolveStaticTarget({ prefix: '/', dir: mount.dir, auth: 'any' }, 子路径)
  if (!解析.ok) {
    // 目录挂载本身坏掉时**说清是哪个插件**（否则运维只看到「目录不存在」不知道从哪来）
    const 消息 = 解析.status === 500 ? `${mount.id}/${mount.mount}：${解析.原因}` : 解析.原因
    return 问题(解析.status, 消息, 解析.status === 400 ? 'bad-request' : 解析.status === 404 ? 'not-found' : 'mount-broken')
  }

  // 只从身份复核过的 fd 提供内容：resolve 后 symlink 被换到根外时，openVerified 会拒或 fstat 对不上。
  const 开 = await openVerifiedStaticFile(解析.hit.file, mount.dir)
  if (!开.ok) return 问题(404, '没有这个文件', 'not-found')
  const size = 开.size

  const 区间 = parseRange(request.headers.get('range'), size)
  if (区间 === null) {
    await 开.handle.close().catch(() => undefined)
    return new Response(null, {
      status: 416,
      headers: { ...ASSET_HEADERS, 'content-range': `bytes */${size}`, 'content-type': 'text/plain; charset=utf-8' },
    })
  }

  const 类型 = mimeOf(解析.hit.file)
  try {
    if (区间 === undefined) {
      return new Response(streamSlice(开.handle), {
        status: 200,
        headers: { ...ASSET_HEADERS, 'content-type': 类型, 'content-length': String(size) },
      })
    }
    return new Response(streamSlice(开.handle, 区间), {
      status: 206,
      headers: {
        ...ASSET_HEADERS,
        'content-type': 类型,
        'content-length': String(区间.end - 区间.start + 1),
        'content-range': `bytes ${区间.start}-${区间.end}/${size}`,
      },
    })
  } catch (error) {
    await 开.handle.close().catch(() => undefined)
    throw error
  }
}

/**
 * 服务一个动态 JSON 端点：**现问注册表**（插件是唯一真相，宿主不缓存）。
 *
 * 404 = 没有这个端点；500 = 端点自己坏了（`get` 抛错 / 返回值不可序列化）——
 * 两者必须分开：前者是调用方拼错，后者是插件 bug，混成一个码就没人能查。
 */
export async function servePluginJson(registry: PluginPageRegistry, id: string, name: string): Promise<Response> {
  let value: unknown
  try {
    value = await registry.readJson(id, name)
  } catch (error) {
    if (error instanceof PluginPageError) return 问题(404, error.message, 'not-found')
    return 问题(500, `插件 JSON 端点 ${id}/${name} 取值失败：${error instanceof Error ? error.message : String(error)}`)
  }
  let body: string | undefined
  try {
    body = JSON.stringify(value)
  } catch (error) {
    return 问题(500, `插件 JSON 端点 ${id}/${name} 的返回值不可序列化：${error instanceof Error ? error.message : String(error)}`)
  }
  if (body === undefined) return 问题(500, `插件 JSON 端点 ${id}/${name} 的返回值不可序列化（undefined）`)
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  })
}

/**
 * 页面侧插件的两条 GET 路由（`spec/plugin-page.md`）：素材面与数据面。
 *
 * **为什么是工厂而不是写在 `server.ts` 的端点表里**：`server.ts` 顶在源码预算 ceiling 上，
 * 而这两条路由的行为细节（Range/分档/404/500）全在本文件；把「路由声明 + 处理器」放在一起，
 * 载体那边只留一行 spread。装配来源用回调注入（`assembly()`），因为「按根缓存的决策点装配」
 * 属于载体（`decisionFor`），本文件不该知道它怎么建。
 */
export function pluginPageRoutes(assembly: () => Promise<DecisionAssembly>): RouteDef[] {
  return [
    {
      method: 'GET',
      path: '/plugin-assets/:id/:mount/:file',
      auth: 'any',
      run: async (request, ctx) => {
        const asm = await assembly()
        const asset = asm.page.findAsset(ctx.params.id ?? '', ctx.params.mount ?? '')
        if (asset === undefined) {
          return 问题(404, `没有这个插件素材挂载：${ctx.params.id ?? ''}/${ctx.params.mount ?? ''}`, 'not-found')
        }
        // 门要的是**未解码**的文件名段（先解码再判才是门）；路由模式钉死 5 段，取最后一段原始值。
        const 段 = ctx.url.pathname.split('/')
        return servePluginAsset(asset, 段.length === 5 ? (段[4] ?? '') : '', request)
      },
    },
    {
      method: 'GET',
      // 动态 JSON：每次现问插件（插件是唯一真相，宿主不缓存）。
      path: '/plugin-data/:id/:name',
      auth: 'any',
      run: async (request, ctx) => {
        const asm = await assembly()
        return servePluginJson(asm.page, ctx.params.id ?? '', ctx.params.name ?? '')
      },
    },
  ]
}
