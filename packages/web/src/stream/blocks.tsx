/**
 * 会话流的**块渲染层**：用户气泡 / 系统行 / 助手正文 / 思维链 / 工具卡 / 过程行。
 *
 * class/data-* 逐条沿用旧页面（`packages/server/src/ui/page.js` 的 `render(ev)` 分支），
 * 这样 `styles/page.css` 里那 1828 行样式原样套得上——迁移的判据是「同一份样式、换渲染层」。
 * 纯函数口径全部 import 自 `core/`（`cardTitle`/`cardKind`/`shortTail`/`outputText`/`compactTokens`/
 * `stampOf`/`diffLineRole`/`ansiLines`），本文件只决定「元素怎么摆」。
 */
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'

import { Markdown } from '../components/Markdown.tsx'
import { stampOf } from '../core/copy.ts'
import { fmtDuration } from '../core/fold.ts'
import { cardKind, cardTitle } from '../core/present.ts'
import { short, outputText } from '../core/tool.ts'
import { termPinned } from '../core/term.ts'
import { shortTail } from '../core/think.ts'
import { compactTokens } from '../core/usage.ts'
import { currentLiveSession, useLiveCommands } from '../live/registry.ts'
import { stopLiveCommand } from '../live/stop.ts'
import type { Ev } from '../lib/types.ts'
import { UNKNOWN_EVENT_TEXT } from './event-render.ts'
import type { AssistantBlock, AssistantData, ToolCallBlock, TurnBadge } from './stream-model.ts'
import { RESULT_TEXT_MAX, outputView, type AnsiSpan, type DiffLine } from './tool-output.ts'

/** 本机时钟（纯函数不读 Date；渲染时只在这里取一次，判据喂固定 ts 也只会读到"今天/往年"两档）。 */
function now(): Date {
  return new Date()
}

/** 动作行的时间戳：与旧页同一个 `stampOf(iso, now)`（今天只给 HH:MM，跨年才带年份）。 */
function stamp(iso: string): string {
  return String(stampOf(iso, now()))
}

// ── ANSI / diff 输出（判定与上色都在 core；这里只摆元素）──────────────────────

function spanStyle(span: AnsiSpan): CSSProperties {
  const style: CSSProperties = {}
  const raw = span.style
  if (raw.fg !== undefined) style.color = raw.fg
  if (raw.bg !== undefined) style.backgroundColor = raw.bg
  if (raw.bold === true) style.fontWeight = 700
  if (raw.dim === true) style.opacity = 0.7
  if (raw.italic === true) style.fontStyle = 'italic'
  if (raw.underline === true) style.textDecoration = 'underline'
  if (raw.strike === true) style.textDecoration = 'line-through'
  if (raw.hidden === true) style.visibility = 'hidden'
  return style
}

/** 终端文本：一行一个 `.trow`（`core/ansi.ts` 已把 `\r`/`\b`/`ESC[K` 重放掉）。 */
function AnsiOutput({ lines }: { lines: AnsiSpan[][] }): ReactNode {
  return (
    <div className="tout tscreen" aria-label="终端输出">
      {lines.map((line, lineIndex) => (
        <span className="trow" key={lineIndex}>
          {line.length === 0
            ? ' '
            : line.map((span, spanIndex) => (
                <span key={spanIndex} style={spanStyle(span)}>
                  {span.text}
                </span>
              ))}
        </span>
      ))}
    </div>
  )
}

/** unified diff：按 `core/git.ts` 的 `diffLineRole` 角色上色（add/del/hunk/meta/context）。 */
function DiffOutput({ lines }: { lines: DiffLine[] }): ReactNode {
  return (
    <div className="dbody" aria-label="改动">
      {lines.map((line, index) => (
        <span className="dline" data-role={line.role} key={index}>
          {line.text === '' ? ' ' : line.text}
        </span>
      ))}
    </div>
  )
}

/** 工具结果正文：ANSI（终端）→ diff → 纯文本，三条路都不另造格式化。 */
export function ToolOutput({ text }: { text: string }): ReactNode {
  const capped = short(text, RESULT_TEXT_MAX) as string
  const view = outputView(capped)
  if (view.kind === 'ansi') return <AnsiOutput lines={view.lines} />
  if (view.kind === 'diff') return <DiffOutput lines={view.lines} />
  return <pre>{view.text}</pre>
}

// ── 思维链 ─────────────────────────────────────────────────────────────────

/**
 * 思维链块（`core/think.ts` 的 `shortTail` 只用于折叠摘要）：默认收起、与正文分离；
 * 回合折起来时**跟着一起收**（旧页 `turnThink` 同款），所以 `hidden` 由回合层传下来。
 */
export function ThinkBlock({ text, hidden = false }: { text: string; hidden?: boolean }): ReactNode {
  const [open, setOpen] = useState(false)
  return (
    <div className="think" hidden={hidden}>
      <button
        className="think-head"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="think-title">思考了一会儿</span>
        <span className="think-summary">{String(shortTail(text, 60))}</span>
        <span className="chevron">{open ? '⌄' : '›'}</span>
      </button>
      <div className="think-body" hidden={!open}>
        {text}
      </div>
    </div>
  )
}

// ── 工具卡 ────────────────────────────────────────────────────────────────

function toggleKey(event: KeyboardEvent<HTMLDivElement>, run: () => void): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    run()
  }
}

/**
 * 工具卡：一行摘要 + 可展开详情（参数 / 结果）。
 * `cardTitle`/`cardKind` 是唯一口径（工具给了 `present.title` 就听工具的，否则从参数猜）；
 * 结果失败（`isErrOutput`）**默认展开**——错误就该吵（旧页同款）。
 */
export function ToolCard({ block, hidden = false }: { block: ToolCallBlock; hidden?: boolean }): ReactNode {
  const result = block.result
  const failed = result !== null && result.failed
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const open = userOpen ?? failed
  const title = String(cardTitle(result?.present, block.input))
  const kind = String(cardKind(result?.present))
  const state = result === null ? 'running' : failed ? 'err' : 'ok'
  const inputText = short(outputText(block.input) as string, 4000) as string
  // 命令实时区（`G2-44` 呈现侧）：帧从 `/live` 来，经 `live/registry.ts` 送到这张卡上。
  // 结果一到就不再画（结果才是权威那份；旧页 `page.js:3205` 同款），所以这里按 `result === null` 收。
  const liveView = useLiveCommands().get(block.toolCallId) ?? null
  const liveTail = liveView === null ? '' : liveView.tail
  const showLive = result === null && liveView !== null
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState('')
  const liveRef = useRef<HTMLPreElement | null>(null)
  // 实时区只留尾巴 4000 字（`core/command.ts` 的 `命令尾部`，在 `live/state.ts` 里截）；
  // 这里只管"跟不跟到底"：用户往上翻了就别抢他的滚动（终端页同一条判据 `termPinned`，8px 内算在底部）。
  useEffect(() => {
    const node = liveRef.current
    if (node === null) return
    if (termPinned(node.scrollTop, node.clientHeight, node.scrollHeight) === true) {
      node.scrollTop = node.scrollHeight
    }
  }, [liveTail])
  return (
    <div className="tool" data-state={state} data-kind={kind === '' ? undefined : kind} hidden={hidden}>
      <div
        className="tool-head"
        tabIndex={0}
        role="button"
        aria-expanded={open}
        onClick={() => setUserOpen(!open)}
        onKeyDown={(event) => toggleKey(event, () => setUserOpen(!open))}
      >
        <span className="caret">{open ? '▾' : '▸'}</span>
        <span className="tname">{block.toolName}</span>
        <span className="tsum">{title}</span>
        {result !== null && result.exitSemantics !== undefined ? (
          <span className="tstat" title={`退出码 ${result.exitSemantics.code}：${result.exitSemantics.label}`}>
            {result.exitSemantics.label}
          </span>
        ) : null}
        <span className="tstat">{state === 'running' ? '…' : failed ? '✗' : '✓'}</span>
        {showLive && liveView.running ? (
          <button
            className="tool-stop"
            type="button"
            disabled={stopping}
            onClick={(event) => {
              event.stopPropagation()
              setStopping(true)
              void stopLiveCommand(block.toolCallId, currentLiveSession()).then((message) => {
                if (message === '') return
                setStopping(false)
                setStopError(message)
              })
            }}
          >
            停止这条
          </button>
        ) : null}
      </div>
      {showLive ? (
        <pre className="tcmdlive" ref={liveRef}>
          {liveTail}
        </pre>
      ) : null}
      {showLive && stopError !== '' ? <div className="meta">{stopError}</div> : null}
      <div className="tool-body" hidden={!open}>
        <div className="lbl">参数</div>
        <pre>{inputText}</pre>
        <div className="lbl">结果</div>
        {result === null ? <pre>{''}</pre> : <ToolOutput text={result.text} />}
      </div>
    </div>
  )
}

// ── 动作行（回合尾的 token / 用时徽章 + 时间戳）──────────────────────────────

/** 用户消息的动作行：只有时间戳（旧页用户行不挂 token 徽章）。 */
function UserActions({ ts }: { ts: string }): ReactNode {
  return (
    <div className="actions">
      <span className="tstart">{stamp(ts)}</span>
    </div>
  )
}

/** 助手动作行：本轮 token / 用时两枚 pill + 收尾时间（旧页 `actionsRow` 的可见部分）。 */
function AssistantActions({ event, badge }: { event: Ev; badge: TurnBadge }): ReactNode {
  const duration = String(fmtDuration(badge.durationMs))
  return (
    <div className="actions">
      {badge.tokens > 0 ? (
        <span className="pill" title={`本轮用量：${badge.tokens} tokens`}>
          <span className="plabel">{String(compactTokens(badge.tokens))} tok</span>
        </span>
      ) : null}
      {duration !== '' ? (
        <span className="pill" title="本轮用时">
          <span className="plabel">用时 {duration}</span>
        </span>
      ) : null}
      <span className="tend">{stamp(event.ts)}</span>
    </div>
  )
}

// ── 消息 ─────────────────────────────────────────────────────────────────

/** 用户气泡；harness 自己追加的 `[system ` 消息画成系统行（与"人说的话"分开）。 */
export function UserMessage({ event }: { event: Ev }): ReactNode {
  const content = typeof event.content === 'string' ? event.content : ''
  return (
    <div className="msg user" data-seq={event.seq}>
      <div className="ububble">{content}</div>
      <UserActions ts={event.ts} />
    </div>
  )
}

export function SysLine({ event, text }: { event: Ev; text: string }): ReactNode {
  return (
    <div className="sysline" data-seq={event.seq}>
      <span className="syslabel">系统注入</span>
      <span className="systext">{text}</span>
      <UserActions ts={event.ts} />
    </div>
  )
}

/**
 * 一条 assistant 消息：**先想后答**（reasoning 一律在正文/工具卡之前——历史日志里 reasoning 曾
 * 追加在末尾，旧页用两趟渲染把既有会话也纠正过来），空正文不留空气泡。
 * 回合折叠时：思维链与工具卡 `hidden`，只剩纯过程的空壳气泡整体 `hidden`（与旧页 `shellBubbles` 同款）。
 */
export function AssistantMessage({
  data,
  dimProcess,
  showActions,
  badge,
}: {
  data: AssistantData
  /** 本回合处于折叠态且未展开：过程（思维链/工具卡）收起。 */
  dimProcess: boolean
  /** 本回合最后一条 assistant 才挂动作行（旧页动作行跟着回合尾走）。 */
  showActions: boolean
  badge: TurnBadge
}): ReactNode {
  const hasVisibleText = data.blocks.some((block) => block.kind === 'text' && block.text.trim() !== '')
  const shell = dimProcess && !hasVisibleText && !showActions
  return (
    <div className="msg assistant" data-seq={data.event.seq} hidden={shell}>
      {data.blocks
        .filter((block): block is Extract<AssistantBlock, { kind: 'reasoning' }> => block.kind === 'reasoning')
        .map((block, index) => (
          <ThinkBlock key={`think-${index}`} text={block.text} hidden={dimProcess} />
        ))}
      {data.blocks
        .filter((block) => block.kind !== 'reasoning')
        .map((block, index) => {
          if (block.kind === 'text') {
            if (block.text.trim() === '') return null
            return <Markdown key={`text-${index}`} text={block.text} />
          }
          if (block.kind === 'tool') {
            return <ToolCard key={`tool-${index}`} block={block} hidden={dimProcess} />
          }
          return null
        })}
      {showActions ? <AssistantActions event={data.event} badge={badge} /> : null}
    </div>
  )
}

// ── 过程行 ───────────────────────────────────────────────────────────────

/** 元数据过程行（目标 / 压缩 / 团队 / 子代理 …；文案在 `event-render.ts` 的映射表里）。 */
export function MetaRow({ event, text }: { event: Ev; text: string }): ReactNode {
  return (
    <div className="meta" data-seq={event.seq}>
      {text}
    </div>
  )
}

/** 未识别事件：**不露原始 type**，只如实说页面版本可能落后。 */
export function UnknownRow({ event }: { event: Ev }): ReactNode {
  return (
    <div className="meta" data-seq={event.seq}>
      {UNKNOWN_EVENT_TEXT}
    </div>
  )
}

/** 斜杠命令：起一行，`command/done` 按 commandId 接在行尾。 */
export function CommandRow({
  event,
  name,
  args,
  outcome,
}: {
  event: Ev
  name: string
  args: string
  outcome: { kind: string; message: string } | null
}): ReactNode {
  const head = `/${name}${args === '' ? '' : ` ${args}`}`
  const line = outcome === null ? '' : outcome.message === '' ? (outcome.kind === 'error' ? '执行失败' : '完成') : outcome.message
  return (
    <div className="sysline" data-seq={event.seq}>
      <span className="syslabel">斜杠命令</span>
      <span className="systext">{line === '' ? head : `${head} → ${line}`}</span>
    </div>
  )
}
