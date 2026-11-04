import { useEffect, useLayoutEffect, useRef } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import type { ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'

import { resizeTerminal, sendTerminalRaw, terminalEventsUrl, type TerminalEvent, type TerminalStatus } from '../../api.ts'

interface TerminalViewProps {
  readonly id: string
  readonly active: boolean
  readonly onStatus: (status: TerminalStatus) => void
  readonly onProblem?: (message: string | null) => void
}

/** 键位字节合并窗口（spec/web-terminal.md 决策 4：12ms 一批，避免连接池并行导致字符交错）。 */
const 合批毫秒 = 12
const 尺寸协商毫秒 = 250

const 亮色主题: ITheme = {
  background: '#ffffff',
  foreground: '#1f2328',
  cursor: '#1f2328',
  selectionBackground: '#dbe4ff',
  black: '#24292f',
  red: '#cf222e',
  green: '#116329',
  yellow: '#9a6700',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#1a7f37',
  brightYellow: '#bf8700',
  brightBlue: '#218bff',
  brightMagenta: '#a475f9',
  brightCyan: '#3192aa',
  brightWhite: '#8c959f',
}

const 深色主题: ITheme = {
  background: '#16181d',
  foreground: '#e6e8eb',
  cursor: '#e6e8eb',
  selectionBackground: '#33406b',
  black: '#252a31',
  red: '#f47174',
  green: '#6cc98a',
  yellow: '#e5c07b',
  blue: '#7aa2f7',
  magenta: '#bb9af7',
  cyan: '#7dcfff',
  white: '#cfd3da',
  brightBlack: '#6b7280',
  brightRed: '#ff8b8e',
  brightGreen: '#93e3ab',
  brightYellow: '#f2d38a',
  brightBlue: '#9ab8ff',
  brightMagenta: '#d0b4ff',
  brightCyan: '#a4e2ff',
  brightWhite: '#ffffff',
}

const 读主题 = (): ITheme => (document.documentElement.dataset.theme === 'dark' ? 深色主题 : 亮色主题)

/**
 * 一个终端 = 一个 xterm.js 实例 + 一条 `/terminal/events?raw=1` 流。
 *
 * 为什么是「原始流」：服务端给回滚/模型的那条是净化后的行式文本（spec/web-terminal.md），
 * 面板要自己解释清屏/光标寻址/备用屏才对得上真终端——所以单独走 raw 面，两条消费互不污染。
 * 快照帧到来时 `reset()` 再写：重连幂等，不会把启动输出叠两遍。
 */
export function TerminalView({ id, active, onStatus, onProblem }: TerminalViewProps) {
  const host = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const statusRef = useRef(onStatus)
  const problemRef = useRef(onProblem)
  statusRef.current = onStatus
  problemRef.current = onProblem

  useLayoutEffect(() => {
    const element = host.current
    if (element === null) return
    const term = new Terminal({
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 12,
      lineHeight: 1.35,
      cursorBlink: true,
      scrollback: 5000,
      theme: 读主题(),
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(element)
    termRef.current = term
    fitRef.current = fit

    let pending = ''
    let batch: ReturnType<typeof setTimeout> | null = null
    let sizing: ReturnType<typeof setTimeout> | null = null
    const flushInput = (): void => {
      batch = null
      if (pending === '') return
      const text = pending
      pending = ''
      void sendTerminalRaw(id, text).catch((cause: unknown) => {
        problemRef.current?.(cause instanceof Error ? cause.message : String(cause))
      })
    }
    const offData = term.onData((data) => {
      pending += data
      if (batch === null) batch = setTimeout(flushInput, 合批毫秒)
    })

    const 协商尺寸 = (): void => {
      if (sizing !== null) clearTimeout(sizing)
      sizing = setTimeout(() => {
        if (term.cols <= 0 || term.rows <= 0) return
        void resizeTerminal(id, term.cols, term.rows).catch(() => {
          /* 尺寸协商失败不致命（下次 fit 再报） */
        })
      }, 尺寸协商毫秒)
    }

    const source = new EventSource(terminalEventsUrl(id, true))
    source.onmessage = (event: MessageEvent<string>) => {
      let payload: TerminalEvent
      try {
        payload = JSON.parse(event.data) as TerminalEvent
      } catch {
        return
      }
      if (payload.kind === 'snapshot') {
        term.reset()
        term.write(payload.text)
        statusRef.current(payload.status)
        problemRef.current?.(null)
        return
      }
      if (payload.kind === 'chunk') {
        term.write(payload.text)
        return
      }
      statusRef.current(payload.status)
    }
    source.onerror = () => {
      // EventSource 自带重连；这里只如实说「连接断了」，不假装终端还活着
      problemRef.current?.('终端流断开，正在重连…')
    }

    const observer = new ResizeObserver(() => {
      if (element.offsetWidth === 0 || element.offsetHeight === 0) return
      try {
        fit.fit()
        协商尺寸()
      } catch {
        /* 容器瞬时为 0（切 tab 的中间态）：下一次 resize 再试 */
      }
    })
    observer.observe(element)

    const themeObserver = new MutationObserver(() => {
      term.options.theme = 读主题()
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

    fit.fit()
    协商尺寸()

    return () => {
      offData.dispose()
      source.close()
      observer.disconnect()
      themeObserver.disconnect()
      if (batch !== null) clearTimeout(batch)
      if (sizing !== null) clearTimeout(sizing)
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [id])

  useEffect(() => {
    if (!active) return
    const term = termRef.current
    if (term === null) return
    // 切回来时重新 fit（隐藏期间容器尺寸是 0，fit 不出来）并聚焦
    const timer = setTimeout(() => {
      try {
        fitRef.current?.fit()
        term.focus()
        void resizeTerminal(id, term.cols, term.rows)
      } catch {
        /* 容器还没挂上 */
      }
    }, 0)
    return () => { clearTimeout(timer) }
  }, [active])

  return <div className={active ? 'term-host active' : 'term-host'} ref={host} />
}
