/**
 * 会话流的**块渲染层**：用户气泡 / 系统行 / 助手正文 / 思维链 / 工具卡 / 过程行。
 *
 * class/data-* 逐条沿用旧页面（`packages/server/src/ui/page.js` 的 `render(ev)` 分支），
 * 这样 `styles/page.css` 里那 1828 行样式原样套得上——迁移的判据是「同一份样式、换渲染层」。
 * 纯函数口径全部 import 自 `core/`（`cardTitle`/`cardKind`/`shortTail`/`outputText`/`compactTokens`/
 * `stampOf`/`diffLineRole`/`ansiLines`），本文件只决定「元素怎么摆」。
 */
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'

import { DisclosureRow } from '../dsh-ui/DisclosureRow.tsx'
import { EditIcon, FileIcon, SearchIcon } from '../dsh-ui/icons.tsx'
import '../dsh-ui/styles/tool-row.css'
import '../dsh-ui/styles/exit-code-badge.css'
import { Markdown } from '../components/Markdown.tsx'
import { MessageActions } from '../dsh-ui/MessageActions.tsx'
import { ReasoningRow } from '../dsh-ui/ReasoningRow.tsx'
import { stampOf } from '../core/copy.ts'
import { cardKind, cardTitle } from '../core/present.ts'
import { short, outputText } from '../core/tool.ts'
import { termPinned } from '../core/term.ts'
import { currentLiveSession, useLiveCommands } from '../live/registry.ts'
import { stopLiveCommand } from '../live/stop.ts'
import type { Ev } from '../lib/types.ts'
import { UNKNOWN_EVENT_TEXT } from './event-render.ts'
import type { AssistantBlock, AssistantData, ToolCallBlock } from './stream-model.ts'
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
 * 思维链块：**直接复刻 dsh `ReasoningRow`**（见 `dsh-ui/ReasoningRow.tsx`）——
 * 收起态 24px 高、顿号图标（悬停换 chevron）、「思考」+ 分隔点 + 一行摘要；展开态正文缩进。
 * 回合折起来时跟着一起收（旧页 `turnThink` 同款），所以 `hidden` 由回合层传下来。
 * 摘要口径换成 dsh 的：非流式取第一行、流式取「最近完成段落」的第一行（旧页是尾部截断）。
 */
export function ThinkBlock({ text, hidden = false }: { text: string; hidden?: boolean }): ReactNode {
  const [open, setOpen] = useState(false)
  // 回合折起来时用 hidden 包一层（内容留在 DOM 里，展开/折叠是同一份节点，旧页同款）；
  // dsh 的 ReasoningRow 自身只在「推理文本被清空」时才不渲染，这里不复用那个语义。
  return (
    <div className="thinkwrap" hidden={hidden}>
      <ReasoningRow text={text} running={false} expanded={open} onToggle={() => setOpen(!open)}>
        <div className="thinkraw">{text}</div>
      </ReasoningRow>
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
 * 工具卡：**直接复刻 dsh `ui-tool` 的 `ToolRow`**（见 `dsh-ui/styles/tool-row.css`）——
 * 24px 单行摘要（前置工具族图标 → 标题 → 分隔点 → 摘要截断）+ 展开后的通用 ioCard 详情
 * （输入/输出两段，各带滚动，中间一条 0.5px l2 分隔线）。dsh 的终端/文件/图片专属视图是
 * 各工具插件自带的呈现（`TerminalBlock`/`ReadBlock`/`DiffBlock`…），大罗的工具结果没有那份
 * 结构，因此按 dsh 的 **generic 变体**（`formatToolBody` 的 IN/OUT 卡）复刻，不伪造终端皮肤。
 *
 * 保留的大罗能力：命令实时区（`/live` 帧）、停止按钮、失败默认展开、ansi/diff 输出渲染。
 */
export function ToolCard({ block, hidden = false }: { block: ToolCallBlock; hidden?: boolean }): ReactNode {
  const result = block.result
  const failed = result !== null && result.failed
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const open = userOpen ?? failed
  // dsh 行是「短标题 + 摘要」两段：大罗工具的 `present.title` 自带「动作：对象」的合体标题
  // （`写文件：/path`、`读文件：/path`），按首个冒号拆成标题/摘要；没有冒号时标题听工具的、
  // 没有冒号（纯标题，如 `toolSummary` 的 `$ ls -la`）就只画标题、摘要留空——不把同一句写两遍。
  const presented = String(cardTitle(result?.present, block.input))
  const colon = presented.indexOf('：')
  const title = colon > 0 ? presented.slice(0, colon) : presented
  const summary = colon > 0 ? presented.slice(colon + 1) : ''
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
  const exit = result !== null && result.exitSemantics !== undefined ? result.exitSemantics : null
  const status = state === 'running' ? '运行中' : failed ? '失败' : '已完成'
  return (
    <div
      className="dsh-tool-root"
      data-variant={kind === '' ? 'generic' : kind}
      data-tool={block.toolName}
      data-state={state}
      hidden={hidden}
    >
      <span className="dsh-tool-visuallyHidden">{status}</span>
      <DisclosureRow
        icon={<ToolGlyph name={block.toolName} kind={kind} />}
        title={title}
        open={open}
        expandable
        expandOnRowClick
        previewChevron
        keepContentWhenOpen
        running={state === 'running'}
        onToggle={() => setUserOpen(!open)}
        rowClassName="dsh-tool-row"
        leadingClassName="dsh-tool-leading"
        titleClassName="dsh-tool-title"
        collapsedContent={
          <>
            <span className="dsh-tool-sep" aria-hidden />
            <span className={failed ? 'dsh-tool-summary dsh-tool-errorSummary' : 'dsh-tool-summary'}>{summary}</span>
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
            {exit === null ? null : (
              <span className="dsh-exit-badge dsh-tool-summarySuffix" title={`退出码 ${exit.code}：${exit.label}`}>
                <span className="dsh-exit-dot" aria-hidden />
                {exit.label}
              </span>
            )}
          </>
        }
      >
        <div className="dsh-tool-bodyWrap">
          <div className="dsh-tool-ioCard">
            <div className="dsh-tool-ioSection">
              <span className="dsh-tool-ioLabel">输入</span>
              <span className="dsh-tool-ioText dsh-tool-ioTextInput">{inputText}</span>
            </div>
            <span className="dsh-tool-ioDivider" aria-hidden />
            <div className="dsh-tool-ioSection">
              <span className="dsh-tool-ioLabel">输出</span>
              <span className="dsh-tool-ioText" data-error={failed || undefined}>
                {result === null ? '' : <ToolOutput text={result.text} />}
              </span>
            </div>
          </div>
        </div>
      </DisclosureRow>
      {/* 命令实时区在折叠体**之外**（daluo 既有能力；dsh 无对应物）：没展开也看得见 */}
      {showLive ? (
        <pre className="tcmdlive" ref={liveRef}>
          {liveTail}
        </pre>
      ) : null}
      {showLive && stopError !== '' ? <div className="meta">{stopError}</div> : null}
    </div>
  )
}

/**
 * 工具行前置图标：按工具族挑 dsh 的最近图标（文件 / 搜索 / 编辑）。dsh 的图标是各工具插件
 * 自报的 20+ 专属图标，大罗没有那份数据 ⇒ 只映射三族，不假装逐工具一致（spec 边界）。
 */
function ToolGlyph({ name, kind }: { name: string; kind: string }): ReactNode {
  const both = `${name} ${kind}`.toLowerCase()
  if (/search|grep|glob|find|web_search|web_fetch/.test(both)) return <SearchIcon />
  if (/write|edit|patch|replace|apply|insert|delete|rm|mv|cp|move|copy/.test(both)) return <EditIcon />
  return <FileIcon />
}

// ── 消息 ─────────────────────────────────────────────────────────────────

/**
 * 用户气泡（dsh `MessageItem` 的 `.userRow` / `.userStack` / `.bubble` + `MessageIconActions`）。
 * dsh 的结构是「行（gap 6）→ 气泡栈（gap 8）→ 气泡」+ 动作行（时间 + 复制）；本仓此前把时间
 * 直接放在 `.actions` 里、没有复制入口——动作行现在走 dsh 的 vendored 组件。
 */
export function UserMessage({ event }: { event: Ev }): ReactNode {
  const content = typeof event.content === 'string' ? event.content : ''
  return (
    <div className="msg user" data-seq={event.seq} data-chat-flow-kind="user">
      <div className="ububble">{content}</div>
      <MessageActions clock="start" time={stamp(event.ts)} copyText={content} />
    </div>
  )
}

export function SysLine({ event, text }: { event: Ev; text: string }): ReactNode {
  return (
    <div className="sysline" data-seq={event.seq}>
      <span className="syslabel">系统注入</span>
      <span className="systext">{text}</span>
      <MessageActions clock="start" time={stamp(event.ts)} />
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
}: {
  data: AssistantData
  /** 本回合过程收起：思维链/工具卡 `hidden`（dsh 的 turn-process 收起来时同样只留答复）。 */
  dimProcess: boolean
}): ReactNode {
  const hasVisibleText = data.blocks.some((block) => block.kind === 'text' && block.text.trim() !== '')
  const shell = dimProcess && !hasVisibleText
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
