/**
 * 一个回合的渲染（`spec/web-ui.md` 决策 9 的折叠）：用户消息 → 过程项（assistant 消息 / 元数据行 /
 * 斜杠命令）→ 可折叠的工具组。
 *
 * 折叠口径与旧页 `sealTurn()`（`packages/server/src/ui/page.js:2793`）一致：
 *   · 折起来的只是**过程**（工具卡 + 思维链 + 纯过程的空壳气泡），正文/动作行照旧可见；
 *   · 摘要行插在**第一张工具卡所在气泡之前**，`data-open` 驱动开合；
 *   · 内容一直留在 DOM 里（`hidden` 而不是移除）——展开后与折叠前**是同一份内容**，不丢事件。
 */
import { Fragment, useState, type ReactNode } from 'react'

import type { TurnData } from './stream-model.ts'
import { turnBadge } from './stream-model.ts'
import { AssistantMessage, CommandRow, MetaRow, SysLine, UnknownRow, UserMessage } from './blocks.tsx'

/** 回合折叠头：一行摘要 + 开合按钮（旧页 `.tgroup` / `.tgroup-head`）。 */
export function TurnGroupHead({
  summary,
  open,
  onToggle,
}: {
  summary: string
  open: boolean
  onToggle: () => void
}): ReactNode {
  return (
    <div className="tgroup" data-open={open ? '1' : '0'}>
      <button className="tgroup-head" type="button" aria-expanded={open} onClick={onToggle}>
        <span className="caret">{open ? '▾' : '▸'}</span>
        <span className="tglabel">{summary}</span>
      </button>
    </div>
  )
}

export interface TurnViewProps {
  turn: TurnData
  /** 这一回合折不折（由 `foldOfTurn` 决定：工具数/失败/展开档/是否最后一回合/是否刚跳过）。 */
  folded: boolean
  /** 折起来时的摘要行文案（`foldOfTurn` 给的 `summary`）。 */
  summary: string
  /**
   * 折叠态是否初始展开。默认收起（同一份 UI 状态由用户点开）；判据用它渲染「展开后」的 DOM，
   * 与默认渲染逐字对比内容是否一致（不丢事件）。
   */
  initialOpen?: boolean
}

/** 回合 → 元素。 */
export function TurnView({ turn, folded, summary, initialOpen = false }: TurnViewProps): ReactNode {
  const [open, setOpen] = useState(initialOpen)
  const dimProcess = folded && !open
  const badge = turnBadge(turn)
  const lastAssistant = turn.assistants[turn.assistants.length - 1]
  const firstToolIndex = turn.items.findIndex(
    (item) => item.kind === 'assistant' && item.data.blocks.some((block) => block.kind === 'tool'),
  )

  return (
    <>
      {turn.items.map((item, index) => {
        const group = folded && index === firstToolIndex ? (
          <TurnGroupHead summary={summary} open={open} onToggle={() => setOpen(!open)} />
        ) : null
        switch (item.kind) {
          case 'user': {
            const text = typeof item.event.content === 'string' ? item.event.content : ''
            return (
              <Fragment key={item.event.seq}>
                {group}
                {item.systemInjected ? <SysLine event={item.event} text={text} /> : <UserMessage event={item.event} />}
              </Fragment>
            )
          }
          case 'assistant':
            return (
              <Fragment key={item.data.event.seq}>
                {group}
                <AssistantMessage
                  data={item.data}
                  dimProcess={dimProcess}
                  showActions={item.data === lastAssistant}
                  badge={badge}
                />
              </Fragment>
            )
          case 'atom':
            return (
              <Fragment key={item.event.seq}>
                {group}
                <MetaRow event={item.event} text={item.text} />
              </Fragment>
            )
          case 'command':
            return (
              <Fragment key={item.event.seq}>
                {group}
                <CommandRow event={item.event} name={item.name} args={item.args} outcome={item.outcome} />
              </Fragment>
            )
          case 'unknown':
            return (
              <Fragment key={item.event.seq}>
                {group}
                <UnknownRow event={item.event} />
              </Fragment>
            )
        }
      })}
    </>
  )
}
