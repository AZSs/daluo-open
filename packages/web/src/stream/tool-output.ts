/**
 * 工具卡结果的**形态判定**（文本 / unified diff / ANSI 终端）。
 *
 * 三种渲染器都在 `core/` 里（`diffLineRole` / `ansiLines`），本模块只回答「这段该走哪条路」，
 * 不另写一套上色/分词：
 *   · `core/git.ts` 的 `diffLineRole` 给每一行定角色（add/del/hunk/meta/context）；
 *   · `core/ansi.ts` 的 `hasSgr` / `ansiLines` 把 SGR 序列解成带样式的段（宽字符、光标重放都在 core）。
 *
 * 为什么按 kind 之外还要看内容：`shell` 卡里跑 `git diff` 是常见形态（工具只有 `shell` 一个 kind），
 * 只看 kind 会把 diff 画成一大坨灰色文本；反过来 `file-edit` 的输出是「已替换 N 处」而不是 diff。
 * 判定只做**保守的形态识别**（认不出就按纯文本画——不假装会）。
 */
import { ansiLines, hasSgr } from '../core/ansi.ts'
import { diffLineRole } from '../core/git.ts'

/** 一段 ANSI 段（`core/ansi.ts` 的 `spansOf` 输出；@ts-nocheck 模块，这里收窄成渲染层要用的形状）。 */
export interface AnsiSpan {
  text: string
  style: AnsiStyle
}

export interface AnsiStyle {
  fg?: string
  bg?: string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  hidden?: boolean
}

export interface DiffLine {
  role: string
  text: string
}

export type OutputView =
  | { kind: 'ansi'; lines: AnsiSpan[][] }
  | { kind: 'diff'; lines: DiffLine[] }
  | { kind: 'text'; text: string }

/** 一次工具卡结果的展示上限（旧页 `short(text, 6000)`；超出的部分截断而不是把页面卡住）。 */
export const RESULT_TEXT_MAX = 6000

interface RawSpan {
  text: unknown
  style?: Record<string, unknown>
}

function pickStyle(raw: Record<string, unknown> | undefined): AnsiStyle {
  const style: AnsiStyle = {}
  if (raw === undefined) return style
  if (typeof raw.fg === 'string') style.fg = raw.fg
  if (typeof raw.bg === 'string') style.bg = raw.bg
  if (raw.bold === true) style.bold = true
  if (raw.dim === true) style.dim = true
  if (raw.italic === true) style.italic = true
  if (raw.underline === true) style.underline = true
  if (raw.strike === true) style.strike = true
  if (raw.hidden === true) style.hidden = true
  return style
}

/** ANSI 文本 → 行/段（换行与光标重放全部交给 `core/ansi.ts`）。 */
export function ansiView(text: string): AnsiSpan[][] {
  const lines = ansiLines(text) as RawSpan[][]
  return lines.map((line) =>
    line.map((span) => ({
      text: String(span.text ?? ''),
      style: pickStyle(span.style),
    })),
  )
}

/**
 * 这坨文本是不是 unified diff？判据是**结构**（`diff --git` 头，或 `---` / `+++` / `@@` 三件齐），
 * 不是"包含 `-` 号"——日志正文里随便一个列表都能命中后者。
 */
export function looksLikeDiff(text: string): boolean {
  const lines = text.split('\n')
  if (lines.some((line) => line.startsWith('diff --git '))) return true
  const hasOld = lines.some((line) => line.startsWith('--- '))
  const hasNew = lines.some((line) => line.startsWith('+++ '))
  const hasHunk = lines.some((line) => line.startsWith('@@ '))
  return hasOld && hasNew && hasHunk
}

/** 结果正文 → 渲染形态（判定顺序：ANSI 优先——彩色输出里的 diff 也该保留颜色）。 */
export function outputView(text: string): OutputView {
  if (text === '') return { kind: 'text', text: '' }
  if (hasSgr(text) === true) return { kind: 'ansi', lines: ansiView(text) }
  if (looksLikeDiff(text)) {
    return {
      kind: 'diff',
      lines: text.split('\n').map((line) => ({ role: diffLineRole(line) as string, text: line })),
    }
  }
  return { kind: 'text', text }
}
