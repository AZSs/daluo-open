/**
 * 管道档的**文本缓冲**（纯函数）：把 SSE 增量拼成「已完成的行 + 活行」，并按页面侧上限从前面丢。
 *
 * 与旧页 `termAppend`（"按行、按段上色，把还没换行的那一行做成会重画的活行"）同一套语义，
 * 只是把 DOM 那半换成数据：组件拿到 `{lines, live}` 再铺元素。上限常量复用 `core/term.ts` 的
 * `TERM_PAGE_MAX_CHARS`（服务端的回滚才是真相，页面侧只是别把内存撑爆）。
 */

import { ansiLines } from '../core/ansi.ts'
import { TERM_PAGE_MAX_CHARS } from '../core/term.ts'

import type { TerminalTextState } from './types.ts'

/** ANSI 段（`core/ansi.ts` 的产物形状；那边是 `@ts-nocheck`，这里给它一份可读类型）。 */
export interface AnsiSpanStyle {
  fg?: string
  bg?: string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  hidden?: boolean
}

export interface AnsiSpan {
  text: string
  style?: AnsiSpanStyle
}

/** 空缓冲。 */
export function emptyText(): TerminalTextState {
  return { lines: [], live: '' }
}

/** 一行原始文本 → 带样式的段（取 `ansiLines` 的第一行：单行输入不会有换行）。 */
export function lineSpans(raw: string): AnsiSpan[] {
  const rows = ansiLines(raw) as unknown as AnsiSpan[][]
  const first = rows[0] ?? []
  const spans: AnsiSpan[] = []
  for (const span of first) {
    if (typeof span !== 'object' || span === null) continue
    if (typeof span.text !== 'string' || span.text === '') continue
    spans.push(span)
  }
  return spans
}

/** 追加一段增量文本的结果。`trimmed` 只是给「丢掉过前面内容」留个可判的痕迹（页面不提示）。 */
export interface AppendResult {
  state: TerminalTextState
  trimmed: boolean
}

/**
 * 把 `chunk` 拼进缓冲：换行切成已完成行，最后一段留在活行。
 * 超上限时**从头丢**（整行整行丢，只有单行本身超上限才切它的头）——与 `termTrimLength` 同口径。
 */
export function appendText(state: TerminalTextState, chunk: string, maxChars: number = TERM_PAGE_MAX_CHARS): AppendResult {
  if (chunk === '') return { state, trimmed: false }
  const lines = state.lines.slice()
  const parts = (state.live + chunk).split('\n')
  let live = parts[parts.length - 1] ?? ''
  for (let i = 0; i < parts.length - 1; i += 1) lines.push(parts[i] ?? '')
  const limit = isFinite(maxChars) && maxChars > 0 ? maxChars : TERM_PAGE_MAX_CHARS
  let total = live.length + lines.reduce((sum, line) => sum + line.length + 1, 0)
  let trimmed = false
  while (total > limit && lines.length > 0) {
    const dropped = lines.shift()
    if (dropped === undefined) break
    total -= dropped.length + 1
    trimmed = true
  }
  if (total > limit) {
    live = live.slice(total - limit)
    trimmed = true
  }
  return { state: { lines, live }, trimmed }
}

/**
 * 快照帧是**整段覆盖**（服务端那份是真相，重连/重开幂等）——所以先把缓冲清空再追加。
 * 返回 `AppendResult` 以统一调用方的处理。
 */
export function replaceText(text: string, maxChars: number = TERM_PAGE_MAX_CHARS): AppendResult {
  return appendText({ lines: [], live: '' }, text, maxChars)
}
