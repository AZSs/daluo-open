/**
 * dsh `MessageIconActions`（dsh @ dsh-v0.2.1-rc.5，MIT）的**结构与皮肤复刻**：用户消息下方
 * 一行「时间戳 + 图标按钮」（`data-clock=start`），assistant 回合尾一行「图标按钮 + 时间戳」
 * （`data-clock=end`）。类名/尺寸逐条对 dsh，样式在 `styles/message-actions.css`（逐字搬运）。
 *
 * 与 dsh 的差异（只在这些地方）：
 *  · dsh 的图标动作由 slot 注入（复制/点赞/点踩/更多），本仓只实现**复制**——点赞/点踩需要
 *    反馈后端，大罗还没有，不做假按钮；
 *  · dsh 复制成功用 toast，本仓原地换成对勾（`CheckIcon`）1.4s 后复原——同一件事的可见反馈。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'

import './styles/message-actions.css'
import { CheckIcon, CopyIcon } from './icons.tsx'

export interface MessageActionsProps {
  /** dsh `data-clock`：start = 用户消息（时间在前），end = 回合尾（时间在后）。 */
  clock: 'start' | 'end'
  /** 已经格式化好的时间戳文案（`stampOf`）。null 表示这条事件没有时间。 */
  time: string | null
  /** 可复制的正文；空串表示没有可复制内容（不画复制按钮）。 */
  copyText?: string
  /** dsh 在回合尾还放用量/时间等其它动作（本批没有，留口给第五批的用量弹窗）。 */
  children?: ReactNode
  /** 组合类（dsh 用 CSS module 组合：回合尾的 `.actions` 还带 TurnTail 的 margin 偏移）。 */
  className?: string
}

/** 复制按钮（dsh `.action`：28×28、padding 6、radius 8、15px 图标）。 */
function CopyAction({ text }: { text: string }): ReactNode {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )
  return (
    <button
      type="button"
      className="dsh-ma-action"
      title={copied ? '已复制' : '复制这条消息'}
      aria-label={copied ? '已复制' : '复制这条消息'}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          if (timer.current !== null) window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => setCopied(false), 1400)
        })
      }}
    >
      {copied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
    </button>
  )
}

export function MessageActions({ clock, time, copyText, children, className }: MessageActionsProps): ReactNode {
  const timeNode =
    time === null ? null : (
      <span className={clock === 'start' ? 'dsh-ma-timeStart' : 'dsh-ma-timeEnd'}>{time}</span>
    )
  return (
    <div className={className === undefined ? 'dsh-ma-actions' : `dsh-ma-actions ${className}`} data-clock={clock}>
      {clock === 'start' ? timeNode : null}
      {copyText !== undefined && copyText !== '' ? <CopyAction text={copyText} /> : null}
      {children}
      {clock === 'end' ? <span className="dsh-ma-endInfo">{timeNode}</span> : null}
    </div>
  )
}
