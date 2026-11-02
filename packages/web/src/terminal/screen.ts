/**
 * 屏幕档的**纯函数**：解析 `/terminal/screen` 的回包与 `/terminal/events` 的帧，把一屏切成「行 → 格」。
 *
 * 为什么要有这一层：旧页 `renderScreen`（`packages/server/src/ui/page.js` 的 `renderScreen`）
 * 直接在 DOM 上 walk 段并切光标；新渲染层是 React，DOM 只能整体重画 ⇒ 把「一屏 → 行/格」先算成数据，
 * 组件只负责铺元素。判据拿真回包形状直接跑这里（无 jsdom）。
 */

import { isWide } from '../core/ansi.ts'

import type {
  TerminalFrame,
  TerminalModes,
  TerminalMouseMode,
  TerminalScreenCell,
  TerminalScreenRow,
  TerminalScreenSpan,
  TerminalScreenView,
  TerminalSessionStatus,
} from './types.ts'

/** 缺省输入模式（回包没带 / 字段非法时用它：全都不接管，交给浏览器）。 */
export const DEFAULT_MODES: TerminalModes = { mouseTracking: 'none', applicationCursorKeys: false, bracketedPaste: false }

const MOUSE_MODES: readonly TerminalMouseMode[] = ['none', 'x10', 'vt200', 'drag', 'any']

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** 非负整数（服务端给的是格坐标；坏值直接当缺省）。 */
function nonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && isFinite(value) && value >= 0 ? Math.floor(value) : null
}

/** 光标格：负/小数是坏值，**夹到 0** 而不是整屏作废（光标画歪不如图画不出来的代价小）。 */
function cursorInt(value: unknown): number | null {
  return typeof value === 'number' && isFinite(value) ? Math.max(0, Math.floor(value)) : null
}

/** `{ kind:'running' } | { kind:'exited', exitCode, signal }`（core 的联合，逐字校验）。 */
export function parseStatus(value: unknown): TerminalSessionStatus | null {
  if (!isObject(value)) return null
  if (value.kind === 'running') return { kind: 'running' }
  if (value.kind !== 'exited') return null
  const exitCode = typeof value.exitCode === 'number' && isFinite(value.exitCode) ? value.exitCode : null
  const signal = typeof value.signal === 'string' ? value.signal : null
  return { kind: 'exited', exitCode, signal }
}

function parseSpan(value: unknown): TerminalScreenSpan | null {
  if (!isObject(value) || typeof value.text !== 'string' || value.text === '') return null
  const span: TerminalScreenSpan = { text: value.text }
  if (typeof value.fg === 'string' && value.fg !== '') span.fg = value.fg
  if (typeof value.bg === 'string' && value.bg !== '') span.bg = value.bg
  if (value.bold === true) span.bold = true
  if (value.dim === true) span.dim = true
  if (value.italic === true) span.italic = true
  if (value.underline === true) span.underline = true
  if (value.inverse === true) span.inverse = true
  return span
}

function parseModes(value: unknown): TerminalModes {
  if (!isObject(value)) return { ...DEFAULT_MODES }
  const tracking = MOUSE_MODES.find((mode) => mode === value.mouseTracking) ?? 'none'
  return {
    mouseTracking: tracking,
    applicationCursorKeys: value.applicationCursorKeys === true,
    bracketedPaste: value.bracketedPaste === true,
  }
}

/**
 * `GET /terminal/screen` 的回包 → `ScreenView`；**形状不认识就 null**（调用方据此当作「这一帧丢了」，
 * 下一帧补上——不拿半个屏幕去骗人）。
 */
export function parseScreenView(value: unknown): TerminalScreenView | null {
  if (!isObject(value)) return null
  const cols = nonNegativeInt(value.cols)
  const rows = nonNegativeInt(value.rows)
  const cursorX = cursorInt(value.cursorX)
  const cursorY = cursorInt(value.cursorY)
  if (cols === null || rows === null || cursorX === null || cursorY === null) return null
  if (!Array.isArray(value.lines)) return null
  const lines: TerminalScreenSpan[][] = []
  for (const line of value.lines) {
    if (!Array.isArray(line)) return null
    const spans: TerminalScreenSpan[] = []
    for (const raw of line) {
      const span = parseSpan(raw)
      if (span !== null) spans.push(span)
    }
    lines.push(spans)
  }
  return { cols, rows, cursorX, cursorY, lines, modes: parseModes(value.modes) }
}

/** `/terminal/events` 的一条 `data:` 帧；不认识的形状 → null（跳过这一帧）。 */
export function parseFrame(raw: string): TerminalFrame | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(value)) return null
  const text = typeof value.text === 'string' ? value.text : ''
  if (value.kind === 'snapshot') return { kind: 'snapshot', text, status: parseStatus(value.status) }
  if (value.kind === 'chunk') return { kind: 'chunk', text, prompt: typeof value.prompt === 'string' ? value.prompt : null }
  if (value.kind === 'status') {
    const status = parseStatus(value.status)
    return status === null ? null : { kind: 'status', status }
  }
  return null
}

function spanStyle(span: TerminalScreenSpan): Omit<TerminalScreenSpan, 'text'> {
  const style: Omit<TerminalScreenSpan, 'text'> = {}
  if (span.fg !== undefined) style.fg = span.fg
  if (span.bg !== undefined) style.bg = span.bg
  if (span.bold === true) style.bold = true
  if (span.dim === true) style.dim = true
  if (span.italic === true) style.italic = true
  if (span.underline === true) style.underline = true
  if (span.inverse === true) style.inverse = true
  return style
}

/**
 * 一屏 → 行/格。光标落在哪一行就把那一行切成「光标前 / 光标格 / 光标后」（旧页 `renderScreen`
 * 的同一件事），光标越过行尾时补一格空格当光标。
 *
 * 比旧页多做的一件事：**列号按显示宽度算**（CJK/emoji 占两列，`core/ansi.ts` 的 `isWide`）。
 * 旧页用字符个数当列号，中文行里光标会偏一格；屏幕档是 xterm 的**格坐标**，本就该按列算。
 */
export function screenRows(view: TerminalScreenView): TerminalScreenRow[] {
  const rows: TerminalScreenRow[] = []
  for (let y = 0; y < view.lines.length; y += 1) {
    const spans = view.lines[y] ?? []
    const cells: TerminalScreenCell[] = []
    let columns = 0
    for (const span of spans) {
      for (const ch of span.text) {
        cells.push({ text: ch, style: spanStyle(span), cursor: false })
        columns += isWide(ch) === true ? 2 : 1
      }
    }
    if (y === view.cursorY) {
      if (view.cursorX >= columns) {
        cells.push({ text: ' ', style: {}, cursor: true })
      } else {
        let at = 0
        for (const cell of cells) {
          const width = isWide(cell.text) === true ? 2 : 1
          if (view.cursorX >= at && view.cursorX < at + width) {
            cell.cursor = true
            break
          }
          at += width
        }
      }
    }
    rows.push({ cells })
  }
  return rows
}
