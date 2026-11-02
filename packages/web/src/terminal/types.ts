/**
 * 终端管道档/屏幕档消费的服务端响应形状（**手写投影**，字段逐字取自服务端，不引第二套契约）。
 *
 * 契约出处（`packages/server/src/server.ts`）：
 * - `POST /terminal`（:3078）→ `{ id, motd, status, pid|null, pty }`（201）；
 * - `GET /terminal/screen?id=`（:3112）→ `ScreenView`，**管道档回 501** `{ error, code:'no-screen' }`；
 * - `GET /terminal/events?id=`（:3146）→ SSE `data: {kind:'snapshot'|'chunk'|'status', …}`；
 * - `POST /terminal/send|resize|signal|close`（:3232/:3256/:3276/:3296）→ `{ok}` / `{delivered}` / `{closed}`。
 *
 * `ScreenView` 的字段来自 `packages/core/src/terminal/screen.ts:120`（`screenView()` 的返回），
 * `TerminalSessionStatus` 来自 `packages/core/src/terminal/session.ts:59`。
 */

/** 一格里的一段文本（同态连续格合并后；`packages/core/src/terminal/screen.ts:85` 的 `ScreenSpan`）。 */
export interface TerminalScreenSpan {
  text: string
  /** 前景：token 或 `rgb(r, g, b)`（core 的 ansi 映射已在服务端做完）。 */
  fg?: string
  bg?: string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
  /** 反显（xterm 已把 fg/bg 交换好时不会出现）。 */
  inverse?: boolean
}

/** 鼠标上报档（`screen.ts` 的 `ScreenModes.mouseTracking`）。 */
export type TerminalMouseMode = 'none' | 'x10' | 'vt200' | 'drag' | 'any'

/** 终端输入模式（与屏幕一起下发：页面据此编码按键/粘贴/鼠标）。 */
export interface TerminalModes {
  mouseTracking: TerminalMouseMode
  applicationCursorKeys: boolean
  bracketedPaste: boolean
}

/** 一屏：行列、光标、每行的段（`GET /terminal/screen` 的原样回包）。 */
export interface TerminalScreenView {
  cols: number
  rows: number
  cursorX: number
  cursorY: number
  lines: TerminalScreenSpan[][]
  modes: TerminalModes
}

/** 会话顶层状态（core `TerminalSessionStatus`）：跑着 / 已退出（exit code 或信号）。 */
export type TerminalSessionStatus =
  | { kind: 'running' }
  | { kind: 'exited'; exitCode: number | null; signal: string | null }

/** `POST /terminal` 的 201 回包（`pty:false` = 管道档：没有行编辑/回显，页面自己画输入行）。 */
export interface TerminalOpenInfo {
  id: string
  motd: string
  status: TerminalSessionStatus
  pid: number | null
  pty: boolean
}

/** `/terminal/events` 的一条帧（首帧 snapshot 是整段回滚，之后 chunk 是增量）。 */
export type TerminalFrame =
  | { kind: 'snapshot'; text: string; status: TerminalSessionStatus | null }
  | { kind: 'chunk'; text: string; prompt: string | null }
  | { kind: 'status'; status: TerminalSessionStatus }

/** 页面侧的文本缓冲（已完成的行 + 还没换行的那一行；结构同旧页 `made.buf` 的拆法）。 */
export interface TerminalTextState {
  lines: string[]
  live: string
}

/** 一格子（光标被切成独立一格；宽字符占两列但仍是 `text` 里的一个码点）。 */
export interface TerminalScreenCell {
  text: string
  style: Omit<TerminalScreenSpan, 'text'>
  cursor: boolean
}

/** 屏幕的一行（按段；光标格由 `screenRows` 切出来）。 */
export interface TerminalScreenRow {
  cells: TerminalScreenCell[]
}
