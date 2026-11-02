/**
 * 文件图标的**纯逻辑**（分类结果 → 用哪套字形 / 哪个 CSS 颜色档）：
 * - `classifyIcon`（`core/classify.ts`）决定「这是目录 / 哪门语言 / 哪类传统文件」；
 * - 语言档用 dsh 生成区段的彩色 `CODE_ART`（48 门语言，逐字没改）；传统档用 `GLYPH` 的
 *   单色文件字形 + CSS 的 `.ft-*` 颜色档；两者都靠 `icons.ts` 同一份表，不复制。
 *
 * 语言图标在旧页是 `DOMParser` 建出来的 `<svg>`；React 侧**不**用 `dangerouslySetInnerHTML`，
 * 改成同一段 SVG 的 **data URI 图片**（CSP 是 `img-src data:`，静态冻结图形没有注入面）。
 */
import { classifyIcon } from '../core/classify.ts'
import { CODE_ART, GLYPH } from '../core/icons.ts'

/** `GLYPH` 的一枚标记（`marks[<kind>]`：传统类别 / `code` 的纹样）。 */
export interface GlyphMark {
  large?: boolean
  rule?: string
  ds?: readonly string[]
}

export interface FileGlyph {
  body: string
  fold: string
  markTransform: string
  largeMarkTransform: string
  folder: string
  folderLine: string
  folderMarkTransform: string
  marks: Readonly<Record<string, GlyphMark | undefined>>
}

const classifyIconTyped = classifyIcon as (name: string, isDir: boolean) => string

/** 图标字形表（只读；来自 `icons.ts` 的生成区段）。 */
export function fileGlyph(): FileGlyph {
  return GLYPH as unknown as FileGlyph
}

/** 语言图标的内联 SVG 片段（没有这门语言的彩色图时 undefined）。 */
export function codeArtOf(lang: string): string | undefined {
  return (CODE_ART as unknown as Record<string, string | undefined>)[lang]
}

/** `code:<lang>` → `<lang>`；不是语言档给空串。 */
export function codeIconLangOf(kind: string): string {
  return kind.startsWith('code:') ? kind.slice('code:'.length) : ''
}

/**
 * 语言档 → data URI（`<svg viewBox="0 0 20 20">` 包住同一段 art）。
 *
 * 每个 data URI 是**独立文档**，`__DSH_CODE_ICON_INSTANCE__*` 这类内部 id 不会跨实例撞车，
 * 所以不用像旧页那样给每个实例编唯一后缀。
 */
export function codeIconDataUri(kind: string): string | null {
  const lang = codeIconLangOf(kind)
  if (lang === '') return null
  const art = codeArtOf(lang)
  if (art === undefined || art === '') return null
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">${art}</svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

/** 文件名 → 图标类别（目录优先；与旧页 `svgIcon` 走同一个 `classifyIcon`）。 */
export function fileIconKindOf(name: string, isDir = false): string {
  return classifyIconTyped(name, isDir)
}

/** 图标类别 → CSS 颜色档类名（目录 `ft-dir`；语言档统一 `ft-code`；其余 `ft-<类别>`）。 */
export function iconClassOf(kind: string): string {
  if (kind === 'dir') return 'ft-dir'
  if (kind.startsWith('code:')) return 'ft-code'
  return `ft-${kind}`
}

/** 这个类别有没有彩色语言图标（没有就走单色传统字形）。 */
export function hasCodeArt(kind: string): boolean {
  return codeIconDataUri(kind) !== null
}
