/**
 * 终端页的**接线层**（唯一允许 hooks/fetch/EventSource 的地方）：开一枚服务端 shell、订 `/terminal/events`、
 * 真 PTY 档轮询 `/terminal/screen` 并按格子重画、把按键/粘贴/鼠标转发给 PTY、退出立刻画出来并给重启钮。
 *
 * 四条纪律逐条对齐旧页（`page.js` 的 `makeTerminalPage`/`startTerminal`/`termMarkDead`）：
 * ① 退出立刻画出来（状态帧到就禁输入、给重启钮）；②「清屏」只清这一页（服务端回滚不动）；
 * ③ 关这枚标签/卸载 = 关掉那个 shell（长驻进程不留在后台当孤儿）；④ 增量是 SSE，断线由浏览器自己重连。
 *
 * **管道档与屏幕档**：`POST /terminal` 回 `pty` 决定走哪条路。当前服务端实现恒为管道档
 * （`packages/core/src/terminal/session.ts` 的启动规格注释：macOS `script` 在管道下起不来 ⇒ 不借 PTY），
 * `/terminal/screen` 对管道档回 501。管道档**没有行编辑、没有回显、没有 tty 尺寸这回事**：状态行写明
 * 「（管道档：无行编辑）」，页面自己画敲进去的那一行；不画假终端、也不假装 Tab/Ctrl-C 通。
 * 屏幕档那套（按格重画 + 鼠标上报 + resize + DECCKM/括号粘贴）照样实现并由 `screen/keys` 的纯函数判据钉住
 * ——服务端哪天有 PTY 就自动用上，不用再改页面。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  ClipboardEvent as ReactClipboardEvent,
  CompositionEvent as ReactCompositionEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactElement,
  WheelEvent as ReactWheelEvent,
} from 'react'

import { isComposingKey } from '../core/ime.ts'
import { termPinned } from '../core/term.ts'

import {
  TERMINAL_KEY_FLUSH_MS,
  TERMINAL_SCREEN_POLL_MS,
  closeTerminal,
  fetchTerminalScreen,
  openTerminal,
  resizeTerminal,
  sendTerminalText,
  signalTerminal,
  terminalEventsUrl,
} from './api.ts'
import { measureTerminal } from './dom.ts'
import {
  TERM_OPENING_TEXT,
  TERM_PIPE_PLACEHOLDER,
  TERM_PTY_PLACEHOLDER,
  TERM_WRITE_FAILED_TEXT,
  exitedStatusText,
  openFailureText,
  sessionStatusText,
  terminalTitle,
} from './labels.ts'
import { terminalCell, terminalSize } from './size.ts'
import { parseFrame } from './screen.ts'
import { appendText, emptyText, replaceText } from './text.ts'
import { terminalKeyBytes, terminalMouseBytes, terminalPasteBytes } from './keys.ts'
import { TerminalView } from './TerminalView.tsx'
import type { TerminalPhase, TerminalViewActions, TerminalViewState } from './TerminalView.tsx'

import type {
  TerminalFrame,
  TerminalModes,
  TerminalOpenInfo,
  TerminalScreenView,
  TerminalSessionStatus,
  TerminalTextState,
} from './types.ts'

/** 打开失败时给服务端原话（拿不到才回落到 `String(error)`）。 */
function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return String(error)
}

export interface TerminalPaneProps {
  /**
   * 当前**聊天会话**名。终端是**工作区级**的（旧页同款：`POST /terminal {}` 用工作区根当 cwd，
   * 切聊天会话不重建 shell）——这个值只进 `.ftitle` 的 title，把「与聊天会话无关」写在界面上。
   */
  session: string | null
  /**
   * 这枚标签页是否**当前可见**。新 dock 会把所有标签页都预挂载（`hidden` 属性切换显隐），
   * 隐藏时不该去开 shell —— 旧页是「开标签时才建页」，这里的 `active` 就是那个时机。
   */
  active?: boolean
}

export function TerminalPane({ session, active = true }: TerminalPaneProps): ReactElement {
  const [phase, setPhase] = useState<TerminalPhase>('opening')
  const [statusText, setStatusText] = useState<string>(TERM_OPENING_TEXT)
  const [info, setInfo] = useState<TerminalOpenInfo | null>(null)
  const [screen, setScreen] = useState<TerminalScreenView | null>(null)
  const [text, setText] = useState<TerminalTextState>(emptyText())
  const [inputValue, setInputValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [dead, setDead] = useState(false)

  const outRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const termId = useRef('')
  const pty = useRef(false)
  const modes = useRef<TerminalModes | null>(null)
  const deadRef = useRef(false)
  const mounted = useRef(false)
  const openedOnce = useRef(false)
  const pinned = useRef(true)
  const pressed = useRef(false)
  const composingUntil = useRef(0)
  const pending = useRef('')
  const flushTimer = useRef<number | null>(null)
  const esRef = useRef<EventSource | null>(null)
  const inputValueRef = useRef('')
  const history = useRef<string[]>([])
  const historyAt = useRef(0)

  const setValue = useCallback((next: string): void => {
    inputValueRef.current = next
    setInputValue(next)
  }, [])

  const flushKeys = useCallback((): void => {
    if (flushTimer.current !== null) {
      clearTimeout(flushTimer.current)
      flushTimer.current = null
    }
    const batch = pending.current
    pending.current = ''
    const id = termId.current
    if (id === '' || batch === '') return
    void sendTerminalText(id, batch, true).then((ok) => {
      if (!ok && !deadRef.current) setStatusText(TERM_WRITE_FAILED_TEXT)
    })
  }, [])

  /** 按键合并（旧页 `termSendKeys`：12ms 一批，否则一个键一个 POST 会字符交错）。 */
  const sendKeys = useCallback(
    (bytes: string): void => {
      if (bytes === '' || deadRef.current || termId.current === '') return
      pending.current += bytes
      if (flushTimer.current !== null) return
      flushTimer.current = window.setTimeout(() => {
        flushTimer.current = null
        flushKeys()
      }, TERMINAL_KEY_FLUSH_MS)
    },
    [flushKeys],
  )

  const applyDead = useCallback((status: TerminalSessionStatus | null): void => {
    if (deadRef.current) return
    deadRef.current = true
    setDead(true)
    setPhase('exited')
    setStatusText(exitedStatusText(status))
    setScreen(null)
    setBusy(false)
    if (esRef.current !== null) {
      esRef.current.close()
      esRef.current = null
    }
    const id = termId.current
    termId.current = ''
    if (id !== '') void closeTerminal(id)
  }, [])

  const start = useCallback(async (): Promise<void> => {
    if (esRef.current !== null) {
      esRef.current.close()
      esRef.current = null
    }
    setPhase('opening')
    setStatusText(TERM_OPENING_TEXT)
    setInfo(null)
    setScreen(null)
    setText(emptyText())
    setValue('')
    setBusy(false)
    setDead(false)
    deadRef.current = false
    modes.current = null
    termId.current = ''
    pty.current = false
    try {
      const opened = await openTerminal()
      if (!mounted.current) {
        void closeTerminal(opened.id)
        return
      }
      termId.current = opened.id
      pty.current = opened.pty
      setInfo(opened)
      setPhase('live')
      setStatusText(sessionStatusText(opened))
      if (opened.status.kind === 'exited') applyDead(opened.status)
    } catch (error) {
      if (!mounted.current) return
      setPhase('failed')
      setStatusText(openFailureText(errorMessage(error)))
    }
  }, [applyDead, setValue])

  // 挂载/卸载：卸载 = 关掉那个 shell（旧页 tab dispose 同款）
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (flushTimer.current !== null) clearTimeout(flushTimer.current)
      if (esRef.current !== null) esRef.current.close()
      const id = termId.current
      termId.current = ''
      if (id !== '') void closeTerminal(id)
    }
  }, [])

  // 首次可见才开 shell（新 dock 会预挂载所有标签页）
  useEffect(() => {
    if (!active || openedOnce.current) return
    openedOnce.current = true
    void start()
  }, [active, start])

  // 增量流（snapshot 整段覆盖 / chunk 追加 / status 退出）
  useEffect(() => {
    if (info === null || dead) return
    const source = new EventSource(terminalEventsUrl(info.id))
    esRef.current = source
    source.onmessage = (event: MessageEvent) => {
      const frame: TerminalFrame | null = parseFrame(String(event.data))
      if (frame === null) return
      if (frame.kind === 'snapshot') {
        pinned.current = true
        setText(replaceText(frame.text).state)
        if (frame.status !== null && frame.status.kind === 'exited') applyDead(frame.status)
        return
      }
      if (frame.kind === 'chunk') {
        setText((previous) => appendText(previous, frame.text).state)
        return
      }
      if (frame.status.kind === 'exited') applyDead(frame.status)
    }
    // 断了由浏览器自己重连（回滚在服务端，snapshot 幂等）；这里不画错误条
    source.onerror = () => undefined
    return () => {
      source.close()
      if (esRef.current === source) esRef.current = null
    }
  }, [info, dead, applyDead])

  // 真 PTY：开出来后把正文区量到的行列报给 PTY（旧页只在打开时同步一次）
  useEffect(() => {
    if (info === null || !info.pty || dead) return
    const out = outRef.current
    if (out === null) return
    const metrics = measureTerminal(out)
    const size = terminalSize(metrics.width, metrics.height, metrics.fontSize, metrics.lineHeight)
    void resizeTerminal(info.id, size.cols, size.rows)
  }, [info, dead])

  // 屏幕档轮询（120ms 一帧本地 GET；丢一帧下一帧补上）。旧页每帧先看 `out.hidden`：
  // 页藏着（栏收起 / 不是当前标签）就不轮询——这里用 `offsetParent` 判同一件事。
  useEffect(() => {
    if (info === null || !info.pty || dead || !active) return
    let cancelled = false
    const timer = window.setInterval(() => {
      const out = outRef.current
      if (out === null || out.offsetParent === null) return
      void fetchTerminalScreen(info.id).then((view) => {
        if (cancelled || view === null) return
        modes.current = view.modes
        setScreen(view)
      })
    }, TERMINAL_SCREEN_POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [info, dead, active])

  // 钉底：**屏幕档每帧都钉底**（旧页 `renderScreen` 末尾无条件 `out.scrollTop = out.scrollHeight`：
  // TUI 自己管滚动，页面不跟用户抢），管道档只在用户本来就贴着底时才钉（`termPinned` 的判定在 onScroll）。
  useEffect(() => {
    const out = outRef.current
    if (out === null) return
    if (screen !== null || pinned.current) out.scrollTop = out.scrollHeight
  }, [text, screen])

  const onScroll = useCallback((): void => {
    const out = outRef.current
    if (out === null) return
    pinned.current = termPinned(out.scrollTop, out.clientHeight, out.scrollHeight) === true
  }, [])

  const onClear = useCallback((): void => {
    setText(emptyText())
    setScreen(null)
    pinned.current = true
  }, [])

  const onSignal = useCallback((): void => {
    const id = termId.current
    if (id === '') return
    void signalTerminal(id)
  }, [])

  const onRestart = useCallback((): void => {
    void start()
  }, [start])

  /** 管道档：整行提交 + 页面自己画那一行（管道没有 tty 回显）。 */
  const onLineSubmit = useCallback((line: string): void => {
    const id = termId.current
    if (id === '' || deadRef.current || line === '') return
    history.current = [...history.current, line]
    historyAt.current = history.current.length
    setValue('')
    setBusy(true)
    pinned.current = true
    setText((previous) => appendText(previous, `${line}\n`).state)
    void sendTerminalText(id, line, false).then((ok) => {
      if (!mounted.current) return
      setBusy(false)
      if (!ok) setStatusText(TERM_WRITE_FAILED_TEXT)
    })
  }, [setValue])

  const onValueChange = useCallback(
    (next: string): void => {
      setValue(next)
    },
    [setValue],
  )

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>): void => {
      if (deadRef.current || termId.current === '') return
      if (pty.current) {
        // 组合中的按键一个字节都不发（那是输入法的）；提交的文本走 compositionend
        if (isComposingKey(event.nativeEvent, composingUntil.current, Date.now()) === true) return
        const bytes = terminalKeyBytes({
          key: event.key,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          applicationCursorKeys: modes.current !== null && modes.current.applicationCursorKeys,
        })
        if (bytes === null) return
        event.preventDefault()
        setValue('')
        sendKeys(bytes)
        return
      }
      // 管道档：↑↓ 用本页历史（没有 readline）；其余键不接管（回车走 form submit）
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      if (history.current.length === 0) return
      event.preventDefault()
      historyAt.current =
        event.key === 'ArrowUp'
          ? Math.max(0, historyAt.current - 1)
          : Math.min(history.current.length, historyAt.current + 1)
      setValue(historyAt.current >= history.current.length ? '' : (history.current[historyAt.current] ?? ''))
    },
    [sendKeys, setValue],
  )

  const onCompositionStart = useCallback((): void => {
    composingUntil.current = Date.now() + 10
  }, [])

  const onCompositionEnd = useCallback(
    (event: ReactCompositionEvent<HTMLInputElement>): void => {
      composingUntil.current = Date.now() + 10
      if (!pty.current || deadRef.current || termId.current === '') return
      const text = event.data === '' ? inputValueRef.current : event.data
      if (text === '') return
      setValue('')
      sendKeys(text)
      flushKeys()
    },
    [flushKeys, sendKeys, setValue],
  )

  const onPaste = useCallback(
    (event: ReactClipboardEvent<HTMLInputElement>): void => {
      if (!pty.current || deadRef.current || termId.current === '') return
      const text = event.clipboardData.getData('text')
      if (text === '') return
      event.preventDefault()
      sendKeys(terminalPasteBytes(text, modes.current !== null && modes.current.bracketedPaste))
      flushKeys()
    },
    [flushKeys, sendKeys],
  )

  const sendMouse = useCallback(
    (
      kind: 'down' | 'up' | 'move' | 'wheelUp' | 'wheelDown',
      event: ReactMouseEvent<HTMLDivElement> | ReactWheelEvent<HTMLDivElement>,
    ): boolean => {
      if (!pty.current || deadRef.current || termId.current === '') return false
      const current = modes.current
      const out = outRef.current
      if (current === null || out === null) return false
      const rect = out.getBoundingClientRect()
      const metrics = measureTerminal(out)
      const cell = terminalCell({
        clientX: event.clientX,
        clientY: event.clientY,
        left: rect.left,
        top: rect.top,
        scrollTop: metrics.scrollTop,
        fontSize: metrics.fontSize,
        lineHeight: metrics.lineHeight,
        scale: metrics.scale,
      })
      const bytes = terminalMouseBytes({
        mode: current.mouseTracking,
        kind,
        button: event.button,
        col: cell.col,
        row: cell.row,
        pressed: pressed.current,
        shift: event.shiftKey,
        alt: event.altKey,
        ctrl: event.ctrlKey || event.metaKey,
      })
      if (bytes === null) return false
      event.preventDefault()
      sendKeys(bytes)
      return true
    },
    [sendKeys],
  )

  const onMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      pressed.current = true
      sendMouse('down', event)
    },
    [sendMouse],
  )

  const onMouseUp = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      sendMouse('up', event)
      pressed.current = false
    },
    [sendMouse],
  )

  const onMouseMove = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      sendMouse('move', event)
    },
    [sendMouse],
  )

  const onWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>): void => {
      sendMouse(event.deltaY < 0 ? 'wheelUp' : 'wheelDown', event)
    },
    [sendMouse],
  )

  const ptyMode = info !== null && info.pty
  const state: TerminalViewState = {
    phase,
    statusText,
    title: terminalTitle(session),
    screen,
    text,
    inputValue,
    inputPlaceholder: ptyMode ? TERM_PTY_PLACEHOLDER : TERM_PIPE_PLACEHOLDER,
    disabled: phase !== 'live' || dead,
    busy,
    pty: ptyMode,
    restartVisible: phase === 'failed' || dead,
  }
  const actions: TerminalViewActions = {
    onClear,
    onSignal,
    onRestart,
    onLineSubmit,
    onValueChange,
    onKeyDown,
    onCompositionStart,
    onCompositionEnd,
    onPaste,
    onScroll,
    onMouseDown,
    onMouseUp,
    onMouseMove,
    onWheel,
    outRef,
    inputRef,
  }
  return <TerminalView state={state} actions={actions} />
}
