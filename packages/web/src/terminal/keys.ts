/**
 * 真 PTY 的按键转发（**类型化门面**）：逻辑逐字在 `core/keys.ts`（`@ts-nocheck` 的旧页原样移植），
 * 这里只把它包成有类型的入口，让组件与判据不必在调用点写 `as`。
 *
 * 三条约定（与旧页 `keys-core` 一致，别在调用点重写）：
 * - 一个键 → 该写给 PTY 的字节；`null` = 这个键不接管（交给浏览器/输入法）；
 * - 组合期（IME）的键**一个字节都不发**——组件那侧先用 `core/ime.ts` 的 `isComposingKey` 挡；
 * - Cmd（meta）一概不接管（macOS 上它是应用修饰键，送进 PTY 会变成 ETX 之类）。
 */

import { keyBytes as rawKeyBytes } from '../core/keys.ts'
import { mouseReport as rawMouseReport } from '../core/keys.ts'
import { pasteBytes as rawPasteBytes } from '../core/keys.ts'

import type { TerminalMouseMode } from './types.ts'

/** 发键时能看到的键面（只取编码用得上的字段）。 */
export interface TerminalKeyEvent {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  /** 应用光标键模式（DECCKM：vim/htop 认 `ESC O x` 方言）。 */
  applicationCursorKeys?: boolean
}

/** 鼠标上报的一次事件（SGR 编码；`mode` 决定哪些事件该发）。 */
export interface TerminalMouseInput {
  mode: TerminalMouseMode
  kind: 'down' | 'up' | 'move' | 'wheelUp' | 'wheelDown'
  /** SGR 的键号：0 左 / 1 中 / 2 右（旧页原样）。 */
  button?: number
  col: number
  row: number
  pressed?: boolean
  shift?: boolean
  alt?: boolean
  ctrl?: boolean
}

/** 一个键 → 字节；`null` = 不接管。 */
export function terminalKeyBytes(event: TerminalKeyEvent): string | null {
  const bytes = rawKeyBytes({
    key: event.key,
    ctrlKey: event.ctrlKey === true,
    metaKey: event.metaKey === true,
    altKey: event.altKey === true,
    shiftKey: event.shiftKey === true,
    applicationCursorKeys: event.applicationCursorKeys === true,
  }) as string | null
  return typeof bytes === 'string' ? bytes : null
}

/** 粘贴：应用开了括号粘贴就包 `ESC[200~ … ESC[201~`（否则里面的换行会被当成提交）。 */
export function terminalPasteBytes(text: string, bracketed: boolean): string {
  const bytes = rawPasteBytes(text, bracketed) as string | null
  return typeof bytes === 'string' ? bytes : ''
}

/** 鼠标 → SGR 序列；`null` = 这个档不发这类事件（交给浏览器做选区/滚动）。 */
export function terminalMouseBytes(input: TerminalMouseInput): string | null {
  const bytes = rawMouseReport({
    mode: input.mode,
    kind: input.kind,
    button: input.button ?? 0,
    col: input.col,
    row: input.row,
    pressed: input.pressed === true,
    shift: input.shift === true,
    alt: input.alt === true,
    ctrl: input.ctrl === true,
  }) as string | null
  return typeof bytes === 'string' ? bytes : null
}
