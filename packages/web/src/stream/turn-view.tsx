/**
 * 一个回合的渲染，结构对齐 dsh 的会话流：
 *
 *   [user flow item]  →  [turn-process 行]  →  [过程/答复内容]  →  [turn-tail 动作行]
 *
 * 与 dsh 的对应关系：
 *   · user：`MessageItem` 的 `.userRow`（气泡 + 动作行），见 `blocks.tsx`；
 *   · turn-process：`TurnProcessNodeView` 的复刻（「已完成，用时 …」可折叠行），见
 *     `dsh-ui/TurnProcessRow.tsx`；
 *   · 过程内容 = 思维链 + 工具卡（收起时 `hidden`，与 dsh 的 turn-process 收起来同一效果；
 *     答复正文始终可见——折的是过程，不是答案）；
 *   · turn-tail：`TurnTailNodeView` 的 `.root` + `MessageIconActions[data-clock=end]`（复制 + 收尾时间）。
 *
 * **与旧实现的差别**：旧版在「第一张工具卡前」插一行大罗自己的摘要（`N 个工具调用` / `失败 N 个`），
 * 那是大罗的口径，不是 dsh 的。现在换成 dsh 的回合用时行；摘要口径与 `foldOfTurn` 仍保留（决定默认
 * 展开与否），但不再画成一行文字。
 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'

import { MessageActions } from '../dsh-ui/MessageActions.tsx'
import '../dsh-ui/styles/turn-tail.css'
import { TurnProcessRow } from '../dsh-ui/TurnProcessRow.tsx'
import { messageText } from '../core/copy.ts'
import { stampOf } from '../core/copy.ts'
import { runDurationParts } from '../core/duration.ts'
import type { TurnData } from './stream-model.ts'
import { AssistantMessage, CommandRow, MetaRow, SysLine, UnknownRow, UserMessage } from './blocks.tsx'

/** 时间戳口径与动作行一致（今天 HH:MM / 今年 M/D HH:MM / 跨年带年份）。 */
function stamp(iso: string): string {
  return String(stampOf(iso, new Date()))
}

export interface TurnViewProps {
  turn: TurnData
  /** 这一回合过程折不折（由 `foldOfTurn` 决定：工具数/失败/展开档/是否刚跳过）。 */
  folded: boolean
  /** 默认是否展开过程（dsh：运行中的最后一回合展开，已结束的回合收起）。缺省 = `!folded`。 */
  openByDefault?: boolean
  /** 判据用：强制初始展开态（与默认渲染对比，确认内容不丢）。 */
  initialOpen?: boolean
}

/** 回合 → 元素。 */
export function TurnView({ turn, folded, openByDefault, initialOpen }: TurnViewProps): ReactNode {
  const [open, setOpen] = useState(initialOpen ?? openByDefault ?? !folded)
  // dsh 在回合**封口**时收起过程（运行中展开 → 结束后收起）：这里只在「运行中→已封口」那一次
  // 自动收起，用户自己点过之后不再抢状态（判据只在交互后验）。
  const sealed = turn.endedMs !== null
  const wasSealed = useRef(sealed)
  useEffect(() => {
    if (!wasSealed.current && sealed && initialOpen === undefined) setOpen(false)
    wasSealed.current = sealed
  }, [sealed, initialOpen])
  const dimProcess = !open
  const lastAssistant = turn.assistants[turn.assistants.length - 1]
  const hasProcess =
    turn.toolCount > 0 ||
    turn.items.some(
      (item) => item.kind === 'assistant' && item.data.blocks.some((block) => block.kind === 'reasoning' || block.kind === 'tool'),
    )
  const failed = turn.failedCount > 0
  const durationMs =
    turn.startedMs !== null && turn.endedMs !== null ? Math.max(1000, turn.endedMs - turn.startedMs) : undefined
  const label = failed ? 'failed' : durationMs === undefined ? 'worked' : 'took'
  // dsh 的 turn-process 行在回合内容之前（user 之后、任何 assistant 内容之前）——用户消息可能有
  // 多条（重放的 preamble），取第一条非 user 项的位置。
  const processIndex = turn.items.findIndex((item) => item.kind !== 'user')

  return (
    <>
      {turn.items.map((item, index) => {
        // dsh 的 turn-process 节点只在回合**closed** 时出现（运行中的回合没有「已完成」行）。
        const processRow =
          index === processIndex && processIndex >= 0 && turn.endedMs !== null ? (
            <TurnProcessRow
              key={`process-${turn.key}`}
              open={open}
              canCollapse={hasProcess}
              label={label}
              duration={label === 'took' && durationMs !== undefined ? runDurationParts(durationMs) : undefined}
              messageCount={turn.messageCount}
              toolCallCount={turn.toolCount}
              turnKey={turn.key}
              onToggle={() => setOpen((prev) => !prev)}
            />
          ) : null
        switch (item.kind) {
          case 'user': {
            const text = typeof item.event.content === 'string' ? item.event.content : ''
            return (
              <Fragment key={item.event.seq}>
                {processRow}
                {item.systemInjected ? <SysLine event={item.event} text={text} /> : <UserMessage event={item.event} />}
              </Fragment>
            )
          }
          case 'assistant':
            return (
              <Fragment key={item.data.event.seq}>
                {processRow}
                <AssistantMessage data={item.data} dimProcess={dimProcess} />
              </Fragment>
            )
          case 'atom':
            return (
              <Fragment key={item.event.seq}>
                {processRow}
                <MetaRow event={item.event} text={item.text} />
              </Fragment>
            )
          case 'command':
            return (
              <Fragment key={item.event.seq}>
                {processRow}
                <CommandRow event={item.event} name={item.name} args={item.args} outcome={item.outcome} />
              </Fragment>
            )
          case 'unknown':
            return (
              <Fragment key={item.event.seq}>
                {processRow}
                <UnknownRow event={item.event} />
              </Fragment>
            )
        }
      })}
      {lastAssistant !== undefined ? (
        <div className="flowitem" data-chat-flow-kind="turn-tail" data-turn-tail={turn.key} key={`tail-${turn.key}`}>
          <div className="dsh-tt-root" data-actions-reveal="always">
            <MessageActions
              clock="end"
              time={stamp(lastAssistant.event.ts)}
              copyText={String(messageText(lastAssistant.event))}
              className="dsh-tt-actions"
            />
          </div>
        </div>
      ) : null}
    </>
  )
}
