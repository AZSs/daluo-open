/**
 * 工作区文件读面（spec/web-files.md，M2-3）：右侧文件树的宿主能力。
 *
 * 上游证据：dsh `packages/api/workspace-files/src/index.ts` 的 `@Remote read/list`（479 行）——
 * **逐字实读过再改写**，借来的机制有三件，都在这里点名：
 * ①「先 lstat 路径本身，再跟随」（`inspect`：*Gate on the path itself before anything follows it*）、
 * ②「拒绝与截断分两种口径」（*a silently cut page reads as the whole page* ⇒ 超页**拒绝**，列表超限才**截断且报**）、
 * ③「线上只带名字与元数据，绝不带绝对路径」（`directoryEntry()` 专门剥掉解析后的子目标）。
 *
 * **与上游刻意不同的一处**（spec 决策 3）：上游 `read` 明确允许工作区外的路径（边界交给 sandbox policy），
 * 我们**连 read 也 confine 到工作区根**——这是一条 cookie 就能到达的 HTTP 面，不能让 cookie 成为唯一一道墙。
 * 路径门与 `resolveSessionFile` 同款三层（相对路径 / isWithinDir / realpath 包含判定），一个都不能少：
 * 少最后一道，工作区里一个指向 `/etc` 的软链就读得到外面（那条洞在会话那条路上自审实测修过）。
 */
import { lstat, open, realpath, readdir, stat } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'

import { isWithinDir } from '@daluo/core/internal'
import type { ErrorCode } from './error-codes.ts'

/** 列表条目上限：超了**截断并报** `truncated`（列表的语义本来就是「一部分」）。 */
export const MAX_ENTRIES = 2000
/** 一页最大行数；`limit` 请求超过它**拒绝**（上游同款：asking for more is refused）。 */
export const MAX_LINES = 5000
/** 一页最大字节；超了**拒绝**（413），**绝不静默截断**——看着像整页比报错更坏。 */
export const MAX_PAGE_BYTES = 2 * 1024 * 1024
/** 单次读块：一个 10GB 日志不会因为「看一眼第 1 行」把内存吃掉。 */
export const MAX_READ_BYTES = 256 * 1024
/**
 * **原始字节读面**（`GET /file/raw`，图片预览）的单次上限：16 MiB。
 * 图片预览要的是原始字节（`/file` 的 UTF-8 fatal 解码会把图当 415、每页 2MiB 会 413），
 * 但「看一眼图」也不该把服务端内存变成上传通道的镜像：超上限**拒绝（413）**，绝不静默截断。
 */
export const MAX_RAW_BYTES = 16 * 1024 * 1024

/** 带状态码与稳定 `code` 的用户级错误（UI 按 code 分支，不用猜中文措辞）。 */
export class FileApiError extends Error {
  // 显式字段而不是构造参数属性：本仓开了 `erasableSyntaxOnly`（Node 原生直跑 .ts 的前提），
  // 参数属性是 TS 专有语法、**擦不掉**（`npm run check:erasable` 与 tsc 都会拦）。
  readonly status: number
  /**
   * R3（spec/web-errors.md）：类型是**词表**而不是 `string`——写错一个码由**编译器**拦，
   * 不必等运行时 `withErrorCode` 抛。这条是补的：第一版只把码写进词表，于是 `files.ts` 里
   * `not-text` / `not-directory` / `not-regular-file` 三个码**在词表外**，端点当场变 500（全量跑逮到的）。
   */
  readonly code: ErrorCode
  constructor(status: number, code: ErrorCode, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export interface DirEntry {
  name: string
  /** 软链报**它解析后的类型**（`file` 只是「列出来是这个」，不等于内容读得到——`/file` 自己还会再判）。 */
  type: 'file' | 'directory' | 'other'
  /** 字节数，只对常规文件且有 stat 时给出。 */
  size?: number
}

export interface DirListing {
  path: string
  entries: DirEntry[]
  truncated: boolean
}

export interface FilePage {
  path: string
  text: string
  lines: number
  offset: number
  eof: boolean
  bytes?: number
  /**
   * 读到这份内容时文件的**版本**（mtimeMs）。预览端「变更条」的依据：再探一次
   * （`statWorkspaceVersion`）对得上 ⇒ 磁盘上还是你看的那份；对不上 ⇒ 出条（dsh TextPreview
   * 的 `.changed`）。announce 不 apply——读者手里那份不动，重不重载由他点。
   */
  version?: number
}

/** `realpath` 的可空包装（路径还不存在时不抛）。 */
async function tryRealpath(path: string): Promise<string | undefined> {
  try {
    return await realpath(path)
  } catch {
    return undefined
  }
}

/**
 * 路径门（spec 决策 3 的五道里的前四道）：把「相对工作区根的路径」解析成绝对路径，越界即抛。
 * 返回的路径是**字符串层面已确认在根内**的绝对路径；符号链接的包含判定也在这一层做完。
 */
export async function resolveWorkspacePath(root: string, rel: string): Promise<string> {
  if (rel.includes('\0')) throw new FileApiError(400, 'bad-request', 'path 不得含 NUL 字节')
  // 只收相对路径：绝对路径（POSIX / 盘符 / UNC）直接拒——比「解析后比前缀」少一整类绕过
  if (rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:/.test(rel)) {
    throw new FileApiError(400, 'bad-request', `path 只能是相对工作区根的路径：${rel}`)
  }
  const segments = rel.split('/').filter((s) => s !== '' && s !== '.')
  if (segments.some((s) => s === '..')) {
    throw new FileApiError(400, 'bad-request', `path 不得含 .. 段：${rel}`)
  }
  const file = segments.length > 0 ? join(root, ...segments) : root
  if (!isWithinDir(root, file)) throw new FileApiError(400, 'outside-workspace', `path 越界：${rel}`)
  // 第四道：**解析后**判包含（`isWithinDir` 的字符串分支会提前 return true，走不到 realpath）
  const realRoot = await tryRealpath(root)
  const real = await tryRealpath(file)
  if (realRoot !== undefined && real !== undefined && !(real === realRoot || real.startsWith(realRoot + sep))) {
    throw new FileApiError(400, 'outside-workspace', `path 指向工作区之外（符号链接？）：${rel}`)
  }
  return file
}

/** 条目的线上形态：**只带名字与元数据**，绝不动绝对路径（别把工作区根泄露给页面）。 */
async function entryOf(dir: string, name: string): Promise<DirEntry> {
  const full = join(dir, name)
  try {
    const link = await lstat(full)
    if (link.isSymbolicLink()) {
      // 软链报目标类型；断链/循环 → other（列得出来，但读不到）
      const target = await stat(full)
      if (target.isFile()) return { name, type: 'file', size: target.size }
      return { name, type: target.isDirectory() ? 'directory' : 'other' }
    }
    if (link.isFile()) return { name, type: 'file', size: link.size }
    return { name, type: link.isDirectory() ? 'directory' : 'other' }
  } catch {
    return { name, type: 'other' }
  }
}

/** 列一层目录（不递归；展开由 UI 逐层请求）。条目按名字稳定排序，超上限截断并如实报。 */
export async function listWorkspace(root: string, rel: string): Promise<DirListing> {
  const dir = await resolveWorkspacePath(root, rel)
  let info
  try {
    info = await lstat(dir)
  } catch {
    throw new FileApiError(404, 'not-found', `没有这个路径：${rel === '' ? '(根)' : rel}`)
  }
  if (!info.isDirectory()) {
    throw new FileApiError(400, 'not-directory', `${rel} 不是目录`)
  }
  // 排序后才截断：超上限时不做无用的 stat（3000 个条目只要前 2000 个的元数据）
  const names = (await readdir(dir)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const kept = names.slice(0, MAX_ENTRIES)
  const entries: DirEntry[] = []
  for (const name of kept) entries.push(await entryOf(dir, name))
  return { path: rel, entries, truncated: names.length > MAX_ENTRIES }
}

/**
 * 读一页文本（1-based 行号，行以 `\n` 结尾）。三条硬约束：
 * - **读到本页末尾就停**（后面不再读）——有界内存，与文件大小解耦；
 * - **超 `MAX_PAGE_BYTES` 拒绝**（413），不截断；
 * - **非法 UTF-8 / NUL → 415**（用 fatal 解码器，**不静默替换成 U+FFFD**——预览不该改内容还装作读到了）。
 */
export async function readWorkspaceText(
  root: string,
  rel: string,
  opts: { offset?: number; limit?: number } = {},
): Promise<FilePage> {
  if (rel.trim() === '') throw new FileApiError(400, 'bad-request', 'path 必填（相对工作区根的文件路径）')
  const file = await resolveWorkspacePath(root, rel)
  const offset = opts.offset ?? 1
  const limit = opts.limit ?? MAX_LINES
  if (!Number.isSafeInteger(offset) || offset < 1) throw new FileApiError(400, 'bad-request', `offset 必须是 >= 1 的整数：${opts.offset}`)
  if (!Number.isSafeInteger(limit) || limit < 1) throw new FileApiError(400, 'bad-request', `limit 必须是 >= 1 的整数：${opts.limit}`)
  if (limit > MAX_LINES) throw new FileApiError(400, 'bad-request', `limit 超过上限 ${MAX_LINES}（要更多请分页）`)

  let link
  try {
    link = await lstat(file)
  } catch {
    throw new FileApiError(404, 'not-found', `没有这个文件：${rel}`)
  }
  if (!link.isFile() && !link.isSymbolicLink()) throw new FileApiError(400, 'not-regular-file', `${rel} 不是常规文件`)
  // 跟随后复核（上游 `locateFile` 的第二段）：解析后必须仍是常规文件（软链指向目录/断链在这里被挡）
  const followed = await stat(file)
  if (!followed.isFile()) throw new FileApiError(400, 'not-regular-file', `${rel} 解析后不是常规文件`)

  const decoder = new TextDecoder('utf-8', { fatal: true })
  const last = offset + limit - 1
  const lines: string[] = []
  let current = ''
  let lineNumber = 1
  let position = 0
  let pageBytes = 0
  let eof = true
  const handle = await open(file, 'r')
  try {
    for (;;) {
      const size = (await handle.stat()).size
      if (size <= position) break
      const length = Math.min(MAX_READ_BYTES, size - position)
      const buf = Buffer.allocUnsafe(length)
      const { bytesRead } = await handle.read(buf, 0, length, position)
      if (bytesRead <= 0) break
      position += bytesRead
      let text: string
      try {
        text = decoder.decode(buf.subarray(0, bytesRead), { stream: true })
      } catch {
        throw new FileApiError(415, 'not-text', `${rel} 不是 UTF-8 文本（预览不替换字节）`)
      }
      let i = 0
      let done = false
      while (i < text.length) {
        const nl = text.indexOf('\n', i)
        const segment = nl === -1 ? text.slice(i) : text.slice(i, nl)
        if (lineNumber >= offset) {
          pageBytes += Buffer.byteLength(segment, 'utf8')
          if (pageBytes > MAX_PAGE_BYTES) {
            throw new FileApiError(413, 'payload-too-large', `第 ${offset}-${last} 行超过 ${MAX_PAGE_BYTES} 字节上限（要更小的窗口请缩小 limit）`)
          }
          current += segment
        }
        if (nl === -1) break
        if (lineNumber >= offset) {
          lines.push(current)
          current = ''
          pageBytes += 1
        }
        lineNumber += 1
        i = nl + 1
        if (lineNumber > last) {
          eof = false
          done = true
          break
        }
      }
      if (done) break
    }
  } finally {
    await handle.close()
  }
  if (eof) {
    // 文件读完：flush 解码器（截断的多字节序列在这里**抛** ⇒ 415，而不是变成 U+FFFD）
    try {
      current += decoder.decode()
    } catch {
      throw new FileApiError(415, 'not-text', `${rel} 尾部不是完整 UTF-8 序列`)
    }
    // 末行只在**有内容**时算一行（末尾的 \n 是终止符，不是新起一个空行——与上游同款）
    if (current !== '' && lineNumber >= offset) lines.push(current)
  }
  const text = lines.join('\n')
  if (text.includes('\0')) throw new FileApiError(415, 'not-text', `${rel} 含 NUL 字节（二进制）`)
  return { path: rel, text, lines: lines.length, offset, eof, bytes: followed.size, version: followed.mtimeMs }
}

/**
 * 只探不读（stat-only）：给「变更条」用的轻量探针——预览着的文件在磁盘上还是不是打开时的那份。
 * 同一道路径门（`resolveWorkspacePath`）与同一套错误码（404 / 400 not-regular-file），不带内容。
 */
export async function statWorkspaceVersion(root: string, rel: string): Promise<{ version: number; size: number }> {
  if (rel.trim() === '') throw new FileApiError(400, 'bad-request', 'path 必填（相对工作区根的文件路径）')
  const file = await resolveWorkspacePath(root, rel)
  let link
  try {
    link = await lstat(file)
  } catch {
    throw new FileApiError(404, 'not-found', `没有这个文件：${rel}`)
  }
  if (!link.isFile() && !link.isSymbolicLink()) throw new FileApiError(400, 'not-regular-file', `${rel} 不是常规文件`)
  const followed = await stat(file)
  if (!followed.isFile()) throw new FileApiError(400, 'not-regular-file', `${rel} 解析后不是常规文件`)
  return { version: followed.mtimeMs, size: followed.size }
}

/**
 * **原始字节读面**（`GET /file/raw`，模块 10 P1 图片预览）：读出来是 `Uint8Array`，不是文本。
 *
 * 与 `readWorkspaceText` 同一道路径门与同一套边界码（404 不存在 / 400 不是常规文件 / 400 bad-request），
 * 只有两处不同：
 * ① **不解码**——图片的字节不能过 UTF-8（会 415），也不能被换行处理改动；
 * ② **超上限拒绝**——`maxBytes`（缺省 16 MiB）之外**413，绝不截断**：半张图看起来像坏图，
 *    比「明确说太大」更难查（同 `/file` 的超页口径）。
 *
 * 读取按块进行且有界：先按 `stat` 预判（大文件不读一个字节就拒），再按块读到上限+1 字节为止——
 * 即使文件在 `stat` 之后**继续长大**，也只会 413，不会把内存吃掉。
 */
export async function readWorkspaceBytes(
  root: string,
  rel: string,
  opts: { maxBytes?: number } = {},
): Promise<{ bytes: Uint8Array; size: number }> {
  if (rel.trim() === '') throw new FileApiError(400, 'bad-request', 'path 必填（相对工作区根的文件路径）')
  const maxBytes = opts.maxBytes ?? MAX_RAW_BYTES
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new FileApiError(400, 'bad-request', `maxBytes 必须是 >= 1 的整数：${String(opts.maxBytes)}`)
  }
  const file = await resolveWorkspacePath(root, rel)
  let link
  try {
    link = await lstat(file)
  } catch {
    throw new FileApiError(404, 'not-found', `没有这个文件：${rel}`)
  }
  if (!link.isFile() && !link.isSymbolicLink()) throw new FileApiError(400, 'not-regular-file', `${rel} 不是常规文件`)
  const followed = await stat(file)
  if (!followed.isFile()) throw new FileApiError(400, 'not-regular-file', `${rel} 解析后不是常规文件`)
  // 预判：比上限大的文件一个字节都不读（`stat` 说谎/文件在长大时下面的循环还会兜住）
  if (followed.size > maxBytes) {
    throw new FileApiError(413, 'payload-too-large', `${rel} 有 ${followed.size} 字节，超过 ${maxBytes} 字节上限（原始字节读面不截断）`)
  }
  const chunks: Buffer[] = []
  let total = 0
  const handle = await open(file, 'r')
  try {
    for (;;) {
      // 最多再读 1 字节越过上限：刚好在上限处收尾与「又长了」区分得开
      const length = Math.min(MAX_READ_BYTES, maxBytes + 1 - total)
      const buf = Buffer.allocUnsafe(length)
      const { bytesRead } = await handle.read(buf, 0, length, total)
      if (bytesRead <= 0) break
      total += bytesRead
      if (total > maxBytes) {
        throw new FileApiError(413, 'payload-too-large', `${rel} 超过 ${maxBytes} 字节上限（原始字节读面不截断）`)
      }
      chunks.push(buf.subarray(0, bytesRead))
    }
  } finally {
    await handle.close()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes, size: total }
}

/**
 * 原始字节读面认的扩展名 → content-type：**只列「浏览器能安全内联渲染」的类型**——图片（P1）+ PDF（P2）。
 * 其余一律（含 `.html`）八位字节流。PDF 不是图片，但同属浏览器内置查看器渲染的文档格式：
 * 给 `application/pdf` 才能让 Chrome 走内联查看器（给 octet-stream 就成了「下载」而不是「预览」）。
 */
const RAW_INLINE_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
}

/**
 * `/file/raw` 的 content-type。**不能复用静态资源那份 `mimeOf`**：静态挂载是给"我们自己发布的产物"用的，
 * 它认 `.html`；这条端点回吐的是**用户工作区里的任意文件**——一个 `.html` 被当文档解释就是存储型 XSS
 * （nosniff 是第二道，不是唯一一道）。所以这里是「浏览器可内联渲染」的**白名单**（图片 + PDF），
 * 认不出一律 octet-stream——`.html` **仍然不许**（PDF 能放是因为它只能被 PDF 查看器解释，不是可执行文档）。
 */
export function rawContentType(fileName: string): string {
  return RAW_INLINE_TYPES[extname(fileName).toLowerCase()] ?? 'application/octet-stream'
}

/** 把 `FileApiError` 映射成响应；其它错误如实 500（不伪装成用户错误）。 */
export function fileErrorStatus(error: unknown): { status: number; body: { error: string; code: ErrorCode } } {
  if (error instanceof FileApiError) {
    return { status: error.status, body: { error: error.message, code: error.code } }
  }
  return { status: 500, body: { error: error instanceof Error ? error.message : String(error), code: 'internal' } }
}
