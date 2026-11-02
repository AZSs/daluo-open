/**
 * 预览页的**纯逻辑**：按文件类型选渲染方式、分页状态文案、失败档位。
 *
 * 对齐旧页 `page.js:7320-7460` 的三条：①分页读 `/file?offset=`，`eof` / `还有更多` / 字节数
 * 都**说出来**；②错误显示服务端 code（`not-text` 与 `payload-too-large` 各是一句不同的话，
 * 不混成「读不到」）；③markdown 文件按文档渲染（旧页只做纯文本，这里换渲染层，行为增量见报告）。
 *
 * **图片为什么只出说明不画图**（有据的边界，不是没做）：服务端读面只回文本——
 * `/file` 对二进制回 `415 not-text`（`files.ts:readWorkspaceText`），全部静态面里没有回吐
 * 工作区原始字节的端点（`server.ts` 的 GET 路由表），CSP 又是 `img-src data:`
 * （`static.ts:42`）⇒ 没有字节来源可喂给 `<img>`。详见交付报告「缺口」。
 */
import { failureInfo, failureText } from './errors.ts'
import type { DockFilePage } from './types.ts'

export type PreviewMode = 'markdown' | 'image' | 'text' | 'binary' | 'too-large'

/** markdown 档（markdown 子集渲染走 `components/Markdown.tsx`，与流里同一份）。 */
const MARKDOWN_EXTS = new Set(['md', 'markdown', 'mdx', 'mdown', 'mkd'])

/**
 * 图片档：这些扩展名**不**走文本预览（画不了，先如实说明）。
 * `.svg` 特意不在表里：它本身就是 UTF-8 文本，服务端读得到，按文本预览才是能看的那种。
 */
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'tif', 'tiff', 'heic', 'heif'])

/** 文件扩展名（小写；无扩展名给空串）。 */
export function fileExtOf(path: string): string {
  const base = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const dot = base.lastIndexOf('.')
  return dot < 0 ? '' : base.slice(dot + 1).toLowerCase()
}

/** 路径拆成「目录前缀（含尾斜杠）/ 名字」，预览页头显示用。 */
export function splitPreviewPath(path: string): { dir: string; name: string } {
  const cut = path.lastIndexOf('/')
  return cut < 0 ? { dir: '', name: path } : { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) }
}

/**
 * 预览方式：先看失败码（服务端说了算），再按扩展名。
 * `not-text` ⇒ binary（二进制 / 非 UTF-8 兜底）；`payload-too-large` ⇒ too-large（超页拒绝）。
 */
export function previewModeOf(path: string, failureCode: string | null = null): PreviewMode {
  if (failureCode === 'not-text') return 'binary'
  if (failureCode === 'payload-too-large') return 'too-large'
  const ext = fileExtOf(path)
  if (MARKDOWN_EXTS.has(ext)) return 'markdown'
  if (IMAGE_EXTS.has(ext)) return 'image'
  return 'text'
}

/** 图片档的说明（有据：见文件头）。 */
export const IMAGE_PREVIEW_NOTE =
  '图片预览：服务端读面只回文本（没有回吐原始字节的端点），这里显示不了图片；文件名与路径仍按上面的地址。'

export interface PreviewFailure {
  /** 已经拼好的文案（含服务端 code）。 */
  text: string
  /** 服务端稳定错误码（决定渲染档位；非 ApiError 为空串）。 */
  code: string
}

/** 失败 → 文案 + 码。两个特殊码各补一句「为什么」，其余走通用 `读不到：…（code）`。 */
export function previewFailureOf(error: unknown): PreviewFailure {
  const info = failureInfo(error)
  if (info.code === 'not-text') {
    return {
      text: `读不到：${info.message}（not-text）——二进制或非 UTF-8 文本，预览不替换字节。`,
      code: info.code,
    }
  }
  if (info.code === 'payload-too-large') {
    return {
      text: `读不到：${info.message}（payload-too-large）——一页超过上限，服务端拒绝而不是静默截断。`,
      code: info.code,
    }
  }
  return { text: failureText('读不到', error), code: info.code }
}

/** 字节数的短写（旧页 `humanSize` 逐字）：B / KB / MB。 */
export function humanSize(n: number): string {
  if (n < 1024) return `${n}B`
  if (n < 1048576) return `${Math.round(n / 1024)}KB`
  return `${(n / 1048576).toFixed(1)}MB`
}

/** 已读文本 → 行数组（空文件 0 行；行内不保留换行符，渲染时补）。 */
export function previewLinesOf(text: string): string[] {
  return text === '' ? [] : text.split('\n')
}

/** 加载更多时把新一页拼到已读文本后（分页之间用换行连接，与旧页 join('\n') 一致）。 */
export function mergePreviewText(prev: string, next: string): string {
  if (next === '') return prev
  return prev === '' ? next : `${prev}\n${next}`
}

/** 预览页分页状态的公共面（`FilePage` 的子集，测试可用最小对象）。 */
export interface PreviewPageLike {
  offset?: number
  lines?: number
  eof?: boolean
  bytes?: number
  text?: string
}

/** 下一页从第几行开始（旧页 `ctx.next = offset + lines`）。 */
export function nextOffsetOf(page: PreviewPageLike): number {
  return (page.offset ?? 1) + (page.lines ?? 0)
}

/** 还有没有更多行：`eof` 为真或这一页一行都没读到 ⇒ 没有。 */
export function canLoadMore(page: PreviewPageLike): boolean {
  return page.eof !== true && (page.lines ?? 0) > 0
}

/** 分页状态行（旧页同款文案）：`12KB · 已到第 40 行，还有更多` / `（文件末尾）` / `没有更多行了`。 */
export function previewStatusOf(page: PreviewPageLike): string {
  const offset = page.offset ?? 1
  const lines = page.lines ?? 0
  const bytes = typeof page.bytes === 'number' ? `${humanSize(page.bytes)} · ` : ''
  if (lines === 0) return `${bytes}没有更多行了`
  const at = `已到第 ${offset + lines - 1} 行`
  return `${bytes}${at}${page.eof === true ? '（文件末尾）' : '，还有更多'}`
}

/** 这一页是不是「空响应」的合法形状（用于把 `undefined` 字段收敛成 0/1）。 */
export function normalizePage(raw: DockFilePage | null | undefined): PreviewPageLike {
  if (raw === null || raw === undefined) return { offset: 1, lines: 0, eof: true, text: '' }
  return {
    offset: typeof raw.offset === 'number' ? raw.offset : 1,
    lines: typeof raw.lines === 'number' ? raw.lines : 0,
    eof: raw.eof === true,
    ...(typeof raw.bytes === 'number' ? { bytes: raw.bytes } : {}),
    ...(typeof raw.text === 'string' ? { text: raw.text } : {}),
  }
}
