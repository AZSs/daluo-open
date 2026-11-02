/**
 * 终端页的**呈现层**：无 hooks、无 fetch、无随机 id —— 判据可以用 `renderToStaticMarkup` 直接判结构，
 * 也可以直接调用它拿到的 handler（点「清屏/重启/中断」、敲一行回车），与旧页 `makeTerminalPage`
 * 建出来的 DOM 逐字对齐（`.termwrap/.thead/.ftitle/.tstatus/.trestart/.tclear/.tsig/.tout/.trow/.tcur/
 * .tdone/.tline-live/.tcursor/.tform/.tprompt/.tline`）。
 *
 * 两条渲染路（旧页同款）：
 * - **屏幕档**（`screen !== null`，真 PTY）：按格子重画，光标格 `.tcur`；`.tout` 加 `.tscreen`；
 * - **管道档**（`screen === null`）：文本流按段上色，已完成行 `.tdone`、没换行的那一行 `.tline-live`，
 *   行尾 `.tcursor` 方块。**管道档没有行编辑/回显**（状态行会写明），页面自己画敲进去的那一行。
 */

import type {
  ClipboardEvent as ReactClipboardEvent,
  CSSProperties,
  CompositionEvent as ReactCompositionEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactElement,
  ReactNode,
  Ref,
  WheelEvent as ReactWheelEvent,
} from 'react'

import { TERM_CLEAR_TITLE, TERM_SIGNAL_TITLE, TERM_TITLE } from './labels.ts'
import { screenRows } from './screen.ts'
import { lineSpans, type AnsiSpan, type AnsiSpanStyle } from './text.ts'

import type { TerminalScreenSpan, TerminalTextState } from './types.ts'

/** 终端页的生命周期档（决定状态行与「重启」钮）。 */
export type TerminalPhase = 'opening' | 'live' | 'failed' | 'exited'

export interface TerminalViewState {
  phase: TerminalPhase
  /** `.tstatus` 的正文（文案由 `labels.ts` 的纯函数给，组件不另拼）。 */
  statusText: string
  /** `.ftitle` 的 title（终端是工作区级的：这句要让用户看得到）。 */
  title: string
  /** 非 null ⇒ 屏幕档按格子画；null ⇒ 管道档按文本流画。 */
  screen: TerminalScreenViewForView | null
  /** 管道档的文本缓冲（屏幕档时组件不画它）。 */
  text: TerminalTextState
  /** 受控输入框（PTY 档是「按键落点」，值恒为 ''；管道档是正在敲的一行）。 */
  inputValue: string
  inputPlaceholder: string
  /** 输入禁掉（已退出 / 还没连上）。 */
  disabled: boolean
  /** 管道档命令跑起来了：光标先收掉。 */
  busy: boolean
  /** 是否真 PTY（管道档的提交走 form，PTY 档走按键转发）。 */
  pty: boolean
  /** 重启钮是否出现（已退出/开不起来时为 true）。 */
  restartVisible: boolean
}

/** 屏幕数据（与 `types.ts` 同形；单列别名让本文件不依赖契约文件里的其它类型）。 */
export type TerminalScreenViewForView = import('./types.ts').TerminalScreenView

export interface TerminalViewActions {
  onClear: () => void
  onSignal: () => void
  onRestart: () => void
  /** 管道档：整行提交（服务端会补 `\n`）。 */
  onLineSubmit: (line: string) => void
  onValueChange: (value: string) => void
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void
  onCompositionStart: () => void
  onCompositionEnd: (event: ReactCompositionEvent<HTMLInputElement>) => void
  onPaste: (event: ReactClipboardEvent<HTMLInputElement>) => void
  /** 屏幕档的滚动钉底判定（`termPinned`）。 */
  onScroll: () => void
  /** 屏幕档鼠标上报（管道档不传：没有屏幕，也没有 tty 口径）。 */
  onMouseDown?: (event: ReactMouseEvent<HTMLDivElement>) => void
  onMouseUp?: (event: ReactMouseEvent<HTMLDivElement>) => void
  onMouseMove?: (event: ReactMouseEvent<HTMLDivElement>) => void
  onWheel?: (event: ReactWheelEvent<HTMLDivElement>) => void
  outRef?: Ref<HTMLDivElement>
  inputRef?: Ref<HTMLInputElement>
}

export interface TerminalViewProps {
  state: TerminalViewState
  actions: TerminalViewActions
}

function styleOf(style: Omit<TerminalScreenSpan, 'text'> | AnsiSpanStyle | undefined): CSSProperties | undefined {
  if (style === undefined) return undefined
  const css: CSSProperties = {}
  if (style.fg !== undefined) css.color = style.fg
  if (style.bg !== undefined) css.backgroundColor = style.bg
  if (style.bold === true) css.fontWeight = 700
  if (style.dim === true) css.opacity = 0.7
  if (style.italic === true) css.fontStyle = 'italic'
  const underline = style.underline === true
  const strike = 'strike' in style && style.strike === true
  const hidden = 'hidden' in style && style.hidden === true
  if (underline || strike) {
    css.textDecoration = underline && strike ? 'underline line-through' : underline ? 'underline' : 'line-through'
  }
  if (hidden === true) css.visibility = 'hidden'
  if ('inverse' in style && style.inverse === true) {
    // 屏幕档里 inverse 正常已被服务端交换；极端情况下自己交换一次（与旧页 termSpanEl 同口径：只落 fg/bg）
    if (style.fg !== undefined) css.backgroundColor = style.fg
    if (style.bg !== undefined) css.color = style.bg
  }
  return Object.keys(css).length === 0 ? undefined : css
}

function spanNodes(spans: readonly AnsiSpan[]): ReactNode {
  return spans.map((span, index) => (
    <span style={styleOf(span.style)} key={index}>
      {span.text}
    </span>
  ))
}

/** 一块正文档（屏幕档：按格；管道档：按段 + 活行）。 */
function output(state: TerminalViewState): ReactNode {
  const screen = state.screen
  if (screen !== null) {
    return screenRows(screen).map((row, index) => (
      <div className="trow" key={index}>
        {row.cells.map((cell, cellIndex) =>
          cell.cursor ? (
            <span className="tcur" key={cellIndex}>
              {cell.text}
            </span>
          ) : (
            <span style={styleOf(cell.style)} key={cellIndex}>
              {cell.text}
            </span>
          ),
        )}
      </div>
    ))
  }
  const hasLive = state.text.lines.length > 0 || state.text.live !== ''
  return (
    <>
      {state.text.lines.map((line, index) => (
        <span className="tdone" key={index}>
          {spanNodes(lineSpans(line))}
          {'\n'}
        </span>
      ))}
      {hasLive ? (
        <span className="tline-live">
          {spanNodes(lineSpans(state.text.live))}
          {state.busy ? null : <span className="tcursor">{' '}</span>}
        </span>
      ) : null}
    </>
  )
}

export function TerminalView({ state, actions }: TerminalViewProps): ReactElement {
  const outClass = state.screen === null ? 'tout' : 'tout tscreen'
  return (
    <div className="termwrap">
      <div className="thead">
        <span className="ftitle" title={state.title}>
          {TERM_TITLE}
        </span>
        <span className="tstatus" role="status" aria-live="polite">
          {state.statusText}
        </span>
        {state.restartVisible ? (
          <button className="btn trestart" type="button" onClick={actions.onRestart}>
            重启
          </button>
        ) : null}
        <button className="btn tclear" type="button" title={TERM_CLEAR_TITLE} onClick={actions.onClear}>
          清屏
        </button>
        <button className="btn tsig" type="button" title={TERM_SIGNAL_TITLE} onClick={actions.onSignal}>
          中断
        </button>
      </div>
      <div
        className={outClass}
        role="log"
        aria-live="polite"
        ref={actions.outRef}
        onScroll={actions.onScroll}
        onMouseDown={state.pty ? actions.onMouseDown : undefined}
        onMouseUp={state.pty ? actions.onMouseUp : undefined}
        onMouseMove={state.pty ? actions.onMouseMove : undefined}
        onWheel={state.pty ? actions.onWheel : undefined}
      >
        {output(state)}
      </div>
      <form
        className="tform"
        onSubmit={(event) => {
          event.preventDefault()
          if (state.pty) return // PTY 档：回车也走按键转发（input.onKeyDown）
          if (state.disabled) return
          actions.onLineSubmit(state.inputValue)
        }}
      >
        <span className="tprompt">$</span>
        <input
          className="tline"
          type="text"
          value={state.inputValue}
          placeholder={state.inputPlaceholder}
          aria-label="终端输入"
          disabled={state.disabled}
          ref={actions.inputRef}
          onChange={(event) => {
            actions.onValueChange(event.target.value)
          }}
          onKeyDown={actions.onKeyDown}
          onCompositionStart={actions.onCompositionStart}
          onCompositionEnd={actions.onCompositionEnd}
          onPaste={actions.onPaste}
        />
      </form>
    </div>
  )
}
