/**
 * 终端尺寸的**纯函数**：正文区量出来的像素 → PTY 的 cols/rows；指针 → 格坐标。
 *
 * 逐条对齐旧页（`syncTerminalSize` / `wireTerminalMouse` 的 `格()`）：
 * 列数按等宽字符宽度估（`fontSize * 0.6`），四周留 24px / 20px；行列都有下限（20/5）。
 * 指针坐标是**缩放后**的视觉坐标，而字号/行高/scrollTop 是布局空间的 ⇒ 先除回缩放（决策 62）。
 */

/** PTY 的最小尺寸（旧页 `Math.max(20, …)` / `Math.max(5, …)`）。 */
export const TERM_MIN_COLS = 20
export const TERM_MIN_ROWS = 5
/** 等宽字符宽度相对字号的估算比（旧页 0.6）。 */
export const TERM_CELL_RATIO = 0.6
/** 正文区四周留白（旧页 24 / 20 / 8 / 6 四个数）。 */
export const TERM_PAD_X = 24
export const TERM_PAD_Y = 20
export const TERM_MOUSE_PAD_X = 8
export const TERM_MOUSE_PAD_Y = 6
/** 字号/行高取不到时的回落（旧页 `parseFloat(...) || 12 / 20`）。 */
export const TERM_FONT_FALLBACK = 12
export const TERM_LINE_FALLBACK = 20

export interface TerminalSize {
  cols: number
  rows: number
}

function positive(value: number, fallback: number): number {
  return isFinite(value) && value > 0 ? value : fallback
}

function safeScale(scale: number): number {
  return isFinite(scale) && scale > 0 ? scale : 1
}

/** 正文区像素宽高 → PTY 的 cols/rows（与旧页同一串算式与夹取）。 */
export function terminalSize(widthPx: number, heightPx: number, fontSize: number, lineHeight: number): TerminalSize {
  const font = positive(fontSize, TERM_FONT_FALLBACK)
  const line = positive(lineHeight, TERM_LINE_FALLBACK)
  const width = isFinite(widthPx) ? widthPx : 0
  const height = isFinite(heightPx) ? heightPx : 0
  return {
    cols: Math.max(TERM_MIN_COLS, Math.floor((width - TERM_PAD_X) / (font * TERM_CELL_RATIO))),
    rows: Math.max(TERM_MIN_ROWS, Math.floor((height - TERM_PAD_Y) / line)),
  }
}

/** 一次鼠标事件换算格坐标需要的量（全部是布局空间/纯数字，判据直接喂）。 */
export interface TerminalCellInput {
  clientX: number
  clientY: number
  /** 正文区 `getBoundingClientRect()` 的左上角（**视觉坐标**）。 */
  left: number
  top: number
  scrollTop: number
  fontSize: number
  lineHeight: number
  /** 页面根 `zoom`（视觉坐标 → 布局空间的除数）。 */
  scale: number
}

export interface TerminalCell {
  /** 从 1 开始的列/行（SGR 鼠标上报的约定）。 */
  col: number
  row: number
}

/** 指针 → 格坐标（旧页 `格()` 的 `col/row` 算式）。 */
export function terminalCell(input: TerminalCellInput): TerminalCell {
  const scale = safeScale(input.scale)
  const font = positive(input.fontSize, TERM_FONT_FALLBACK)
  const line = positive(input.lineHeight, TERM_LINE_FALLBACK)
  const layoutX = (input.clientX - input.left) / scale
  const layoutY = (input.clientY - input.top) / scale
  const scrollTop = isFinite(input.scrollTop) ? input.scrollTop : 0
  return {
    col: Math.max(1, Math.floor((layoutX - TERM_MOUSE_PAD_X) / (font * TERM_CELL_RATIO)) + 1),
    row: Math.max(1, Math.floor((layoutY - TERM_MOUSE_PAD_Y + scrollTop) / line) + 1),
  }
}
