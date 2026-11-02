/**
 * 会话流（`spec/web-ui.md` 决策 5 / 6）：事件数组 → 消息与卡片。
 *
 * 与旧页面的差别只有渲染层：**同一份事件形状**、同一组纯函数（`core/tool.ts` 的
 * `toolSummary`/`outputText`/`isErrOutput`、`core/present.ts` 的标题规则、`core/md.ts` 的 Markdown）。
 * 这一版覆盖 P0 的主链路：用户消息 / 助手消息 / 工具卡（参数 + 结果）/ 审批条 / 系统行 / 待发乐观气泡。
 * 折叠、回合导航、统计等呈现按 spec 的 8 步顺序在后续批次平移（不是「不做」，是这一批不做）。
 */
import { useState, type ReactNode } from 'react'

import type { AssistantPart, Ev } from '../lib/types.ts'
import { store } from '../state/store.ts'
import { Markdown } from './Markdown.tsx'
import { cardTitle, cardKind } from '../core/present.ts'
import { isErrOutput, outputText, toolSummary } from '../core/tool.ts'

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** 一条 assistant 消息的正文：只画 text 分片（tool-call 由独立的 `tool-call` 事件画）。 */
function AssistantMessage({ parts, streaming }: { parts: AssistantPart[]; streaming: boolean }): ReactNode {
  const texts = parts.filter((part) => part.type === 'text').map((part) => part.text)
  if (texts.length === 0 && !streaming) return null
  return (
    <div className="md">
      {texts.map((text, index) => (
        <Markdown key={index} text={text} />
      ))}
      {streaming ? <div className="streaming">正在生成…</div> : null}
    </div>
  )
}

interface ToolCardProps {
  name: string
  input: unknown
  present: { title?: string; kind?: string } | undefined
  result: { output?: unknown; present?: { title?: string; kind?: string }; exitSemantics?: { label?: string } } | undefined
}

function ToolCard({ name, input, present, result }: ToolCardProps): ReactNode {
  const [open, setOpen] = useState(false)
  const title = cardTitle(result?.present ?? present, input) as string
  const kind = cardKind(result?.present ?? present) as string
  const failed = result !== undefined && result.output !== undefined && isErrOutput(result.output)
  const output = result === undefined || result.output === undefined ? '' : (outputText(result.output) as string)
  return (
    <div className={`toolcard${failed ? ' err' : ''}${result === undefined ? ' pending' : ''}`}>
      <button className="theader" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="tname">{name}</span>
        {kind !== '' ? <span className="tkind">{kind}</span> : null}
        <span className="ttitle">{title}</span>
        {result === undefined ? <span className="tstate">运行中…</span> : null}
        {failed ? <span className="tstate">失败</span> : null}
      </button>
      {open ? (
        <div className="tbody">
          {input !== undefined ? <pre className="tinput">{JSON.stringify(input, null, 2)}</pre> : null}
          {output !== '' ? <Markdown text={'```\n' + output + '\n```'} /> : null}
        </div>
      ) : null}
    </div>
  )
}

interface StreamProps {
  events: Ev[]
  pendingUser: string | null
  running: boolean
  /** 当前会话名（只用于「这个会话还没有消息」文案的判断上下文）。 */
  session: string | null
}

/** 事件流 → 元素。工具结果按 toolCallId 回挂到对应的 tool-call 卡。 */
export function Stream({ events, pendingUser, running, session }: StreamProps): ReactNode {
  // toolCallId → result（结果事件可能先于/后于卡片出现，都按同一张表回挂）
  const results = new Map<string, { output?: unknown; present?: { title?: string; kind?: string } }>()
  for (const event of events) {
    if (event.type === 'tool/result' && typeof event.toolCallId === 'string') {
      results.set(event.toolCallId, {
        output: event.output,
        present: event.present as { title?: string; kind?: string } | undefined,
      })
    }
  }

  const lastAssistant = [...events].reverse().find((event) => event.type === 'message/assistant')
  return (
    <div className="stream">
      {events.map((event) => {
        switch (event.type) {
          case 'message/user':
            return (
              <div className="msg user" key={event.seq}>
                <div className="ububble">{str(event.content)}</div>
              </div>
            )
          case 'message/assistant': {
            const parts = (Array.isArray(event.content) ? event.content : []) as AssistantPart[]
            const streaming = running && event.seq === lastAssistant?.seq && parts.every((part) => part.type === 'text' && part.text === '')
            return (
              <div className="msg assistant" key={event.seq}>
                <AssistantMessage parts={parts} streaming={streaming} />
              </div>
            )
          }
          case 'tool-call': {
            const toolCallId = str(event.toolCallId)
            const name = str(event.toolName)
            const result = results.get(toolCallId)
            return (
              <div className="msg assistant" key={event.seq}>
                <ToolCard name={name} input={event.input} present={undefined} result={result} />
              </div>
            )
          }
          case 'prompt/system':
          case 'context/injected':
            return (
              <div className="sysline" key={event.seq}>
                {str(event.text ?? event.content ?? event.prompt ?? event.type)}
              </div>
            )
          case 'todo/update': {
            const items = Array.isArray(event.items) ? event.items : []
            if (items.length === 0) return null
            return (
              <div className="todocard" key={event.seq}>
                {items.map((item, index) => {
                  const row = (item ?? {}) as { text?: unknown; status?: unknown }
                  return (
                    <div className={`todoitem todo-${str(row.status)}`} key={index}>
                      {str(row.text)}
                    </div>
                  )
                })}
              </div>
            )
          }
          case 'session/renamed':
            return null
          default:
            return null
        }
      })}
      {pendingUser !== null ? (
        <div className="msg user pending" key="pending-user">
          <div className="ububble">{pendingUser}</div>
        </div>
      ) : null}
      {events.length === 0 && pendingUser === null ? (
        <div className="stream-empty">这个会话还没有消息；在下面说一句话就开始。</div>
      ) : null}
    </div>
  )
}
