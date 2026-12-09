/**
 * 静态资源托管 + SPA fallback + 可配 CSP（R2；spec/web-static.md）。
 *
 * **两层**：纯函数（前缀归一 / 段对齐匹配 / URL 路径门 / MIME 白名单）与一层 IO（realpath 包含判定、
 * 目录 → `index.html`、fallback）。纯函数那半不碰磁盘，判据可以直接喂畸形输入。
 *
 * **为什么 URL 路径这一侧要单独一套门**（不能照抄 `files.ts` 的 `resolveWorkspacePath`）：
 * 那条路的入参是**客户端给的工作区相对路径**（原样字符串）；这条路的入参是 **URL 路径**——
 * 它是**百分号编码的**，`%2e%2e` 就是 `..`、`%2f` 就是 `/`、`%00` 就是 NUL。
 * 「先判后解码」等于没判，所以这里**先逐段解码、再逐段拒**（顺序本身就是一道门）。
 */
import { constants } from 'node:fs'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { extname, isAbsolute, join, sep } from 'node:path'

import { isWithinDir } from '@daluo/core/internal'

/** 静态挂载的认证档（与路由表同四档；R6）。 */
export type StaticAuth = 'public' | 'cookie' | 'bearer' | 'any'

export interface StaticMount {
  /** 挂载前缀：`'/'` 或 `'/app'`。段对齐——`'/app'` 不匹配 `'/apple'`。 */
  prefix: string
  /** 磁盘目录（**绝对路径**；相对路径是配置错误，解析时按 500 暴露）。 */
  dir: string
  /** SPA fallback：未命中时回这个文件（相对 `dir`）。**不写 = 未命中就是 404**（要显式声明）。 */
  fallback?: string
  /** 该挂载的 CSP；不给 = `DEFAULT_STATIC_CSP`。 */
  csp?: string
  /** `cache-control`；缺省 `no-store`（理由见 spec 决策 7）。 */
  cacheControl?: string
  /** 认证档；缺省 `any`（**不默认 public**——那是"忘了写就悄悄开了个免认证文件面"，spec 决策 3）。 */
  auth?: StaticAuth
  /**
   * 单个文件的字节上限；缺省 `MAX_STATIC_BYTES`。**做成可配**：产品的产物可能有单个大包
   * （几 MB 的 wasm/字体），而"上限是多少"是装配方的事，不是基座的常量。
   */
  maxBytes?: number
}

/** 基座缺省 CSP：与内建 UI 逐字相同（不借着这次改动放松任何一条）。 */
export const DEFAULT_STATIC_CSP =
  "default-src 'none'; img-src data:; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'"

/** 缺省不缓存：URL 无版本指纹时浏览器启发式缓存会让「重启后刷新还是旧界面」（server.ts 那次现场）。 */
export const DEFAULT_STATIC_CACHE_CONTROL = 'no-store'

/** 缺省认证档：两条通道任一有效（与 65 条端点同口径：表项 67 − 2 条 public）。 */
export const DEFAULT_STATIC_AUTH: StaticAuth = 'any'

/** 认不出的扩展名一律这个——**绝不猜 `text/html`**（存储型 XSS 的经典入口；spec 决策 5）。 */
export const DEFAULT_STATIC_MIME = 'application/octet-stream'

/** 单个静态文件的上限（只防"顺手挂了个巨大文件把内存吃掉"；静态产物远小于它）。 */
export const MAX_STATIC_BYTES = 16 * 1024 * 1024

/** MIME 白名单。没列的一律 `application/octet-stream`（要加类型是**加一行**，不是加特判）。 */
const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  // 视频/音频：页面侧插件素材要用（启动动画的 mp4）。浏览器 `<video>` 的播放/拖动依赖正确的
  // `content-type` + Range，认不出的扩展名会被当八位字节流，有些浏览器就**不播**。
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
}

/** 扩展名 → MIME（大小写不敏感；认不出回 `DEFAULT_STATIC_MIME`）。 */
export function mimeOf(fileName: string): string {
  return MIME_BY_EXT[extname(fileName).toLowerCase()] ?? DEFAULT_STATIC_MIME
}

/**
 * 挂载前缀归一：`'/'`、`'/app'`、`'/app/'` → 规范形（无尾斜杠，`'/'` 保持 `'/'`）。
 * **配置期就拒**（返 `undefined`）：相对路径、带 `%`、带 `\` / NUL / 查询符 / 片段符、内部空段、
 * `..` 段，以及**非 ASCII 字符**。
 *
 * **为什么非 ASCII 要拒**（这条是实测逼出来的）：匹配发生在**原始 URL 路径**上，而 URL 里非 ASCII
 * 一律是百分号编码形态（`'/私'` 在线上是 `'/%E7%A7%81'`）。收下 `'/私'` 的话它**永远匹配不上**——
 * 一个静默失效的挂载比配置报错难查得多。要挂非 ASCII 前缀就写它 URL 里的那个形态（`'/%E7%A7%81'`）。
 * 注意这只约束**前缀**：前缀之后的**文件名**可以是任何字符（`/app/%E4%B8%AD.txt` 照常解得出来）。
 */
export function normalizeMountPrefix(prefix: string): string | undefined {
  if (!prefix.startsWith('/')) return undefined
  if (/[%\\\u0000?#]/u.test(prefix)) return undefined
  for (const ch of prefix) {
    const c = ch.codePointAt(0)!
    if (c > 0x7e || c < 0x21) return undefined // 非 ASCII 或空白：URL 里不是这个形态
  }
  const 裁 = prefix.replace(/\/+$/u, '')
  if (裁 === '') return '/'
  const 段 = 裁.slice(1).split('/')
  if (段.some((s) => s === '' || s === '.' || s === '..')) return undefined
  return 裁
}

/**
 * 段对齐的**最长前缀**匹配。命中回 `{ mount, subPath }`——`subPath` 是**前缀之后的原始 URL 路径**
 * （含前导 `/`，**未解码**；解码与逐段检查在 `staticSubPath` 里，那里才是门）。
 *
 * 段对齐是关键：`'/app'` **不**匹配 `'/apple'`（否则两个挂载会互相吃掉对方的路径）。
 * 同长度并列（例如登记了两个 `'/'`）按**登记顺序**先到先得——可预测，且判据钉着。
 */
export function matchStaticMount(
  mounts: readonly StaticMount[],
  pathname: string,
): { mount: StaticMount; subPath: string } | undefined {
  let 最好: { mount: StaticMount; subPath: string; 长: number } | undefined
  for (const mount of mounts) {
    const 前缀 = normalizeMountPrefix(mount.prefix)
    if (前缀 === undefined) continue // 配置期已拒：这个挂载被跳过（不静默当成 '/'）
    const 命中 = 前缀 === '/' || pathname === 前缀 || pathname.startsWith(前缀 + '/')
    if (!命中) continue
    if (最好 === undefined || 前缀.length > 最好.长) {
      最好 = { mount, subPath: 前缀 === '/' ? pathname : pathname.slice(前缀.length), 长: 前缀.length }
    }
  }
  return 最好 === undefined ? undefined : { mount: 最好.mount, subPath: 最好.subPath }
}

export type SubPathResult = { ok: true; segments: string[] } | { ok: false; 原因: string }

/** 段里出现这些就拒：解码后的 `/` `\`（分隔符）、`:`（NTFS 数据流 `a.txt:evil`）、NUL、控制字符。 */
function 段里不允许(seg: string): string | undefined {
  if (seg.includes('\u0000')) return 'NUL'
  if (seg.includes('/')) return '解码后含 /'
  if (seg.includes('\\')) return '含反斜杠（Windows 上是分隔符）'
  if (seg.includes(':')) return '含冒号（NTFS 数据流）'
  for (const ch of seg) {
    const c = ch.codePointAt(0)!
    if (c < 0x20 || c === 0x7f) return '含控制字符' // 换行/制表只会让日志与头解析出岔子
  }
  return undefined
}

/**
 * URL 子路径 → 挂载内的相对路径段。**先解码再判**（顺序本身就是一道门）。
 *
 * 拒：NUL、`..` / `.` / 空段、段内分隔符与冒号、坏百分号编码。`''` 与 `'/'`（目录请求）
 * 都回**空段数组**——那是决策 6 的 `index.html` 场景。尾斜杠只剥**一个**，`'//'` 仍会因空段被拒。
 */
export function staticSubPath(subPath: string): SubPathResult {
  if (subPath.includes('\u0000')) return { ok: false, 原因: 'NUL' }
  if (subPath !== '' && !subPath.startsWith('/')) return { ok: false, 原因: '子路径不以 / 开头' }
  const 体 = subPath.replace(/^\//u, '').replace(/\/$/u, '')
  if (体 === '') return { ok: true, segments: [] }
  const segments: string[] = []
  for (const raw of 体.split('/')) {
    if (raw === '') return { ok: false, 原因: '空段（//）' }
    let 解: string
    try {
      // **先解码再判**：`%2e%2e` → `..`、`%2f` → `/`，先判后解码等于没判
      解 = decodeURIComponent(raw)
    } catch {
      return { ok: false, 原因: '坏百分号编码' }
    }
    if (解 === '') return { ok: false, 原因: '空段' }
    if (解 === '.' || 解 === '..') return { ok: false, 原因: `${解} 段` }
    const 坏 = 段里不允许(解)
    if (坏 !== undefined) return { ok: false, 原因: 坏 }
    segments.push(解)
  }
  return { ok: true, segments }
}

/** 配置里的相对路径（如 `fallback`）同样过门——装配方写 `'../../x'` 也不能把文件面送出去。 */
export function configRelPath(rel: string): string[] | undefined {
  const 门 = staticSubPath('/' + rel.replace(/^\/+/u, ''))
  return 门.ok ? 门.segments : undefined
}

/** `realpath` 拿不到就回 `undefined`（不存在/不可达）——**不抛**，调用方按"没有这个文件"处理。 */
async function tryRealpath(path: string): Promise<string | undefined> {
  try {
    return await realpath(path)
  } catch {
    return undefined
  }
}

export interface StaticHit {
  file: string
  /** `file` = 直接命中；`index` = 目录 → 里面的 index.html；`fallback` = SPA 回落。 */
  kind: 'file' | 'index' | 'fallback'
}

/**
 * 失败要分档，因为**回给客户端的码不同**：`400` = 客户端给的路径形状不对（可自查）；
 * `404` = 门过了但没这个文件（含"软链指向外面"——**不告诉探测者这里有个指向外面的软链**）；
 * `500` = 挂载本身配坏了（相对路径 / 目录不存在），那是**运维**要看的，不该伪装成用户的 404。
 */
export type StaticResolve = { ok: true; hit: StaticHit } | { ok: false; status: 400 | 404 | 500; 原因: string }

/**
 * 把（原始 URL 的）子路径解析成磁盘上的文件。**第 5 道门在这里**：`isWithinDir` +
 * 解析后（realpath）包含判定——少最后一道，目录里一个指向外面的软链就把文件面送出去了。
 *
 * 顺带两条形状约束：①只认**普通文件**（FIFO/设备会让读阻塞或读出奇怪东西，`stat().isFile()` 挡掉）；
 * ②目录走 `index.html`（决策 6）；③认不出就是"没有"（有 fallback 才回落）。
 */
export async function resolveStaticTarget(mount: StaticMount, subPath: string): Promise<StaticResolve> {
  if (!isAbsolute(mount.dir)) return { ok: false, status: 500, 原因: `挂载目录必须是绝对路径：${mount.dir}` }

  const 门 = staticSubPath(subPath)
  if (!门.ok) return { ok: false, status: 400, 原因: 门.原因 }

  const 根 = mount.dir
  const 候选 = 门.segments.length > 0 ? join(根, ...门.segments) : 根
  // 越界要**分档**（码不同，语义也不同）：`..` 已在门里拒了，所以这里判外只剩**界内软链指向外面**
  // （`P1-43` 之后 `isWithinDir` 按真身判）——那要当"没有这个文件"（404），不能告诉探测者
  // 这里有个指向外面的软链。真·形状越界（理论上到不了这里）仍报 400。
  if (!isWithinDir(根, 候选)) {
    const 字符串在根内 = 候选 === join(根) || 候选.startsWith(join(根) + sep)
    return { ok: false, status: 字符串在根内 ? 404 : 400, 原因: '越界' }
  }

  const realRoot = await tryRealpath(根)
  if (realRoot === undefined) return { ok: false, status: 500, 原因: `挂载目录不存在：${根}` }

  /** 解析后的包含判定（第 5 道门）+ 必须落成**普通文件**。不满足就回 undefined（= 没有）。 */
  const 落定 = async (target: string): Promise<string | undefined> => {
    const real = await tryRealpath(target)
    if (real === undefined) return undefined
    if (!(real === realRoot || real.startsWith(realRoot + sep))) return undefined
    try {
      return (await stat(target)).isFile() ? target : undefined
    } catch {
      return undefined
    }
  }

  const 直 = await 落定(候选)
  if (直 !== undefined) return { ok: true, hit: { file: 直, kind: 'file' } }

  // 目录 → 它里面的 index.html（`/app` 与 `/app/` 都走这条）
  const 索引 = await 落定(join(候选, 'index.html'))
  if (索引 !== undefined) return { ok: true, hit: { file: 索引, kind: 'index' } }

  // SPA fallback：**只有显式声明了才回**（未声明就是真 404，spec「有意收紧」第 4 条）
  if (mount.fallback !== undefined) {
    const 段 = configRelPath(mount.fallback)
    if (段 === undefined || 段.length === 0) return { ok: false, status: 500, 原因: `fallback 不合法：${mount.fallback}` }
    const 回 = await 落定(join(根, ...段))
    if (回 !== undefined) return { ok: true, hit: { file: 回, kind: 'fallback' } }
  }
  return { ok: false, status: 404, 原因: '没有这个文件' }
}

export type StaticOpen =
  | { ok: true; handle: FileHandle; size: number; mtimeMs: number; real: string }
  | { ok: false; 原因: string }

/**
 * **打开并身份复核**一个已解析的静态文件（GitHub #143）。
 *
 * `resolveStaticTarget` 只返回路径字符串；校验与实际读取之间若 symlink 被 rename 替换，按路径再 open
 * 就会读穿到挂载根外。这里把安全边界压到 fd 上：
 * 1. `O_NONBLOCK` 打开（FIFO 不会把请求吊死）；
 * 2. `fstat` 拿到**真正要读的 inode**，必须普通文件；
 * 3. `realpath(file)` 必须仍在 `root` 真身内；
 * 4. `stat(real)` 的 dev/ino 必须与 fd 一致（中间再换 symlink 就对不上）。
 * 返回后调用方**只准从这个 handle 读**，不得再按路径打开。
 */
/**
 * 复核一个**已经打开的 fd** 是否仍对应 `real` 这个界内路径。
 *
 * `real` 必须是调用方刚 `realpath` 出来的规范路径。这里用 `lstat` 而不是 `stat`：
 * `realpath` 的结果本不应再是软链；若末段被换成软链，`lstat` 会在不跟随的情况下看见并拒绝。
 * 再做 `realpath(real) === real`，防中间目录被换成软链；最后要求 stat 身份与 fd 一致。
 */
export async function verifyOpenedStaticPath(
  handle: FileHandle,
  real: string,
  root: string,
): Promise<{ ok: true; size: number; mtimeMs: number } | { ok: false; 原因: string }> {
  try {
    const st = await handle.stat()
    // **先确认是普通文件再读**：FIFO 上的 read 会一直挂着（把连接吊死），设备文件会读出奇怪东西
    if (!st.isFile()) return { ok: false, 原因: '不是普通文件' }
    const realRoot = await realpath(root)
    if (!(real === realRoot || real.startsWith(realRoot + sep))) return { ok: false, 原因: '越界' }
    // 不跟随末段：realpath 的结果若又被换成软链，这里必须看见软链本身并拒绝。
    const 复核 = await lstat(real)
    if (!复核.isFile()) return { ok: false, 原因: '身份不符' }
    if (复核.dev !== st.dev || 复核.ino !== st.ino) return { ok: false, 原因: '身份不符' }
    // 中间目录若被换成软链，realpath(real) 会离开 canonical 路径。
    if (await realpath(real) !== real) return { ok: false, 原因: '身份不符' }
    return { ok: true, size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return { ok: false, 原因: '读失败' }
  }
}

export async function openVerifiedStaticFile(file: string, root: string): Promise<StaticOpen> {
  let handle: FileHandle | undefined
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK)
  } catch {
    return { ok: false, 原因: '打不开' }
  }
  let 交接 = false
  try {
    const real = await realpath(file)
    const 复核 = await verifyOpenedStaticPath(handle, real, root)
    if (!复核.ok) return 复核
    交接 = true
    return { ok: true, handle, size: 复核.size, mtimeMs: 复核.mtimeMs, real }
  } catch {
    return { ok: false, 原因: '读失败' }
  } finally {
    if (!交接) await handle.close().catch(() => undefined)
  }
}

/** 读文件（带上限检查；只从**身份复核过的 fd**读）。超过 `maxBytes` 回 `{ ok: false, 原因: 'too-large' }`。 */
export async function readStaticFile(
  file: string,
  root: string,
  maxBytes: number = MAX_STATIC_BYTES,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; 原因: string }> {
  const 开 = await openVerifiedStaticFile(file, root)
  if (!开.ok) return 开
  try {
    if (开.size > maxBytes) return { ok: false, 原因: 'too-large' }
    // 按 fstat 的上限**分块读**：文件可能在 fstat 之后增长，不能 readFile 整块吃进内存再判。
    const 块: Buffer[] = []
    let 总 = 0
    for (;;) {
      const 余 = maxBytes + 1 - 总
      if (余 <= 0) return { ok: false, 原因: 'too-large' }
      const buf = Buffer.allocUnsafe(Math.min(64 * 1024, 余))
      const { bytesRead } = await 开.handle.read(buf, 0, buf.length, null)
      if (bytesRead === 0) break
      总 += bytesRead
      if (总 > maxBytes) return { ok: false, 原因: 'too-large' }
      块.push(buf.subarray(0, bytesRead))
    }
    return { ok: true, bytes: new Uint8Array(Buffer.concat(块, 总)) }
  } catch {
    return { ok: false, 原因: '读失败' }
  } finally {
    await 开.handle.close().catch(() => undefined)
  }
}
