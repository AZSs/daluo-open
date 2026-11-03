/**
 * dsh `TurnProcessNodeView`（dsh @ dsh-v0.2.1-rc.5，MIT）的**结构与皮肤复刻**：回合结束后，
 * 在过程内容上方一行「已完成，用时 19分58秒 ⌄」的可折叠行（845 宽、33 高、底部 0.5px 分隔线，
 * 13/14px 三级色，数字等宽 tabular）。样式在 `styles/turn-process.css`（逐字搬运）。
 *
 * 与 dsh 的差异（只在这些地方）：
 *  · dsh 的 `turnProcess` owner state 来自它自己的 slot 运行时，本仓由调用方传 `open/onToggle`；
 *  · 文案取 dsh locale 同值（`message.turnProcess.took/worked/failed`、`message.stopped`），
 *    大罗的回合没有 `aborted` 语义，`stopped` 分支只在调用方明确传入时出现；
 *  · dsh 的隐藏 aria-live 播报保留（`dsh-ma-visuallyHidden` 同一份样式类）。
 */
import { type ReactNode } from 'react'

import './styles/turn-process.css'
import { type RunDurationPart } from '../core/duration.ts'
import { ChevronDownIcon } from './icons.tsx'

export interface TurnProcessRowProps {
  open: boolean
  /** 过程内容非空才可折叠（dsh `canCollapse`）；否则按钮 disabled。 */
  canCollapse: boolean
  /** 已完成 → 「已完成，用时 …」；失败 → 「处理失败」；未封口 → 「已完成」。 */
  label: 'took' | 'worked' | 'failed' | 'stopped'
  /** `label=took` 时的用时片段（`runDurationParts`）；其余分支忽略。 */
  duration?: readonly RunDurationPart[]
  onToggle: () => void
  /** dsh 的 data-* 计数（探针/对账用；无值时省略）。 */
  messageCount?: number
  toolCallCount?: number
  turnKey?: number
}

const ANNOUNCE: Record<TurnProcessRowProps['label'], string> = {
  took: '已完成',
  worked: '已完成',
  failed: '处理失败',
  stopped: '已停止',
}

export function TurnProcessRow({ open, canCollapse, label, duration, onToggle, messageCount, toolCallCount, turnKey }: TurnProcessRowProps): ReactNode {
  return (
    <>
      <span className="dsh-ma-visuallyHidden" role="status" aria-live="polite" aria-atomic="true">
        {ANNOUNCE[label]}
      </span>
      <button
        type="button"
        className="dsh-tp-root"
        data-open={open || undefined}
        data-turn-process={turnKey}
        data-turn-process-messages={messageCount}
        data-turn-process-tool-calls={toolCallCount}
        disabled={!canCollapse}
        aria-expanded={canCollapse ? open : undefined}
        onClick={(event) => {
          event.currentTarget.focus()
          onToggle()
        }}
      >
        <span className="dsh-tp-label">
          {label === 'took' ? '已完成，用时 ' : label === 'failed' ? '处理失败' : label === 'stopped' ? '已停止' : '已完成'}
          {label === 'took' && duration !== undefined
            ? duration.map((part, index) => (
                <span key={index} className={part.numeric ? 'dsh-tp-durationNumber' : undefined}>
                  {part.text}
                </span>
              ))
            : null}
        </span>
        {canCollapse ? <ChevronDownIcon className="dsh-tp-chevron" /> : null}
      </button>
    </>
  )
}
