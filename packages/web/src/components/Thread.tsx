import { useCallback, useEffect, useRef, useState } from 'react'

import { 摘要文案 } from '../toolDigest.ts'
import { fetchForkAnchors, fetchTurnChanges, type AnswerBody, type AskData, type ThreadData, type ThreadImageData, type ThreadToolCallData, type ThreadTurnData, type TurnChangesData, type TurnChangeTurnData } from '../api.ts'
import { splitMentions } from '../composerMentions.ts'
import { 复制文本 } from '../clipboard.ts'
import { renderMarkdown } from '../markdown.tsx'
import { assistantAnchor, canFork } from '../sessionAdmin.ts'
import { 分块, 回合收尾 } from '../threadGroups.ts'
import { pathOfInput } from '../openFile.ts'
import { ExpiredAskCard, QuestionCard, type ExpiredAsk } from './AskCards.tsx'
import { TurnChangesCard } from './TurnChangesCard.tsx'
import { 交付物们 } from '../deliverables.ts'
import { 纠正正文, 是系统纠正 } from '../systemNudge.ts'
import { 汇总工具调用 } from '../toolSummary.ts'
import { 折叠可见, 变化量文案 } from '../toolFold.ts'
import { 这一条在跑, 是否收尾中, 显示态, 状态文案, type 运行快照 } from '../toolState.ts'
import { 交付物行 } from './DeliverablesRow.tsx'
import { FindingsCard, 发现们Of } from './FindingsCard.tsx'

interface ThreadProps {
  readonly view: ThreadData | null
  readonly loading: boolean
  readonly error: string | null
  readonly liveText: string
  /** 本轮被丢弃的增量帧数（issue #69：>0 时提示「以最终消息为准」）。 */
  readonly liveDropped?: number
  /** 已展示的回合数（历史分页 = 往前多露几条，见 spec 的边界）。 */
  readonly visible: number
  readonly onLoadEarlier: () => void
  readonly onRetry: () => void
  readonly onBack: () => void
  /** 结构化提问：内联在消息流（审批卡在输入卡旁，见 `PermissionBar`）。 */
  readonly questions: readonly AskData[]
  /** 过期/失效的确认：留在流里可追溯。 */
  readonly expired: readonly ExpiredAsk[]
  readonly onAnswer: (body: AnswerBody) => Promise<void>
  /** 会话正在跑（等第一段文本时显示「思考中，用时 N 秒」的进度行）。 */
  readonly busy: boolean
  /**
   * **每调用**的运行快照（`D-29` 修正 / `U-33` P1-1）：服务端 `/running` 下发「此刻在跑的
   * toolCallId 集合 + 日志水位」，工具行据此逐条判「进行中 / 中断」。缺省 = 只认集合（不乐观放行）。
   */
  readonly 运行快照?: 运行快照
  /** 回合改动卡「查看变更」→ 打开右栏「改动」tab（App 打开 dock 并切 tab 的信号）。 */
  readonly onViewChanges?: () => void
  /** 工具卡「看文件」→ 打开右栏文件预览并定位行（issue #89；App 打开 dock 并切 tab）。 */
  readonly onOpenFile?: (path: string, line: number) => void
  /**
   * 消息级分叉（模块 14）：`at` = 前缀最后一事件的 seq；`quote` = 被分叉的那条消息
   * （弹窗里引用）、`round` = 第几轮。抛错 ⇒ 本组件把服务端原话挂在被点的那条消息下面。
   */
  readonly onFork?: (target: { readonly at: number; readonly quote: string; readonly round: number; readonly ts?: string; readonly kind: 'user' | 'assistant' }) => Promise<void>
  /** 模块 20：从这条用户消息**之前**分叉 + 自动重发同一 prompt（新会话重跑，不原地改写）。 */
  readonly onReanswer?: (target: { readonly seq: number; readonly text: string; readonly ts?: string; readonly images?: readonly ThreadImageData[] }) => Promise<void>
  /** 模块 22：搜索命中 seq——滚到这条消息并闪一下。 */
  readonly focusSeq?: number
}

/**
 * **正文内的一行进度**（`D-24` 第七刀，`U-33` 的观感问题）：运行中是「思考中」，收尾**原位**换成
 * 「已完成 · 用时 N 秒」。
 *
 * 旧实现是 `{busy ? <思考中/> : null}`，另画一个自己的块（`display:inline-flex` + 上下 margin），
 * 运行时出现、结束消失 ⇒ 用户看到"分成几块，结束突然合并"。现在两种态**同一个 class、同一行高、
 * 无边框/无背景/无独立外边距**，位置与高度都不跳。
 *
 * 两种「不是卡住，但看起来像卡住」的状态保留：
 * - 有挂起的提问/审批 ⇒ 「等待你确认」（别让它看起来像模型在发呆）；
 * - 长时间没有新事件 ⇒ 「已 N 秒无新输出（仍在跑，可停止）」——真挂住的证据在这里。
 */
type 进度参数 =
  | { readonly 模式: '思考'; readonly 等确认: number; readonly 静默秒: number }
  | { readonly 模式: '收尾' }
  | { readonly 模式: '完成'; readonly 毫秒?: number }
  | { readonly 模式: '终止' }

function 进度行(参数: 进度参数) {
  const 起点 = useRef(Date.now())
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (参数.模式 !== '思考') return
    const timer = setInterval(() => { setNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [参数.模式])
  const 秒 = Math.max(0, Math.round((now - 起点.current) / 1000))
  return (
    <div
      className="progress-line"
      data-progress={参数.模式 === '思考' ? 'running' : 参数.模式 === '收尾' ? 'settling' : 参数.模式 === '完成' ? 'done' : 'aborted'}
      aria-live="polite"
    >
      <span className={参数.模式 === '思考' ? 'pl-mark g' : 'pl-mark g g-dim'} aria-hidden="true">
        {参数.模式 === '思考' ? '✦' : 参数.模式 === '收尾' ? '◌' : 参数.模式 === '完成' ? '✓' : '⊘'}
      </span>
      {参数.模式 === '思考'
        ? 参数.等确认 > 0
          ? <span>等待你确认（{参数.等确认} 条待回答）· 已 {秒} 秒</span>
          : 参数.静默秒 >= 15
            ? <span>已 {参数.静默秒} 秒无新输出（仍在跑，可停止）· 已 {秒} 秒</span>
            : <span>思考中，用时 {秒} 秒…</span>
        : 参数.模式 === '收尾'
          ? <span>收尾中…（整理上下文与记忆）</span>
          : 参数.模式 === '完成'
            ? <span>{参数.毫秒 === undefined ? '已完成' : `已完成 · 用时 ${耗时(参数.毫秒)}`}</span>
            : <span>已终止 · 应用退出</span>}
    </div>
  )
}

/** 只发图时正文是 Composer 的占位（`[图片 #1] …`）；图已经画在下面，不再把这行占位当正文显示。 */
const 纯图片占位 = (text: string): boolean => /^(?:\[图片 #\d+\]\s*)+$/u.test(text.trim())

const 耗时 = (ms: number): string => {
  if (ms < 1000) return '不到 1 秒'
  if (ms < 60_000) return `${String(Math.round(ms / 1000))} 秒`
  return `${String(Math.floor(ms / 60_000))} 分 ${String(Math.round((ms % 60_000) / 1000))} 秒`
}

const 无输出 = (output: unknown): string => {
  if (typeof output === 'string') return output
  if (typeof output === 'object' && output !== null) {
    const record = output as Record<string, unknown>
    if (typeof record.output === 'string') return record.output
    if (typeof record.error === 'string') return record.error
    if (typeof record.content === 'string') return record.content
    const text = JSON.stringify(output)
    return text === undefined ? '' : text
  }
  return output === undefined ? '' : String(output)
}

const 工具标题 = (call: ThreadToolCallData): string => {
  const input = typeof call.input === 'object' && call.input !== null ? (call.input as Record<string, unknown>) : {}
  for (const key of ['command', 'path', 'pattern', 'url', 'query', 'file_path']) {
    const value = input[key]
    if (typeof value === 'string' && value !== '') return value
  }
  return call.toolName
}

const 工具名 = (name: string): string => {
  const table: Record<string, string> = {
    bash: '运行', run_command: '运行', shell: '运行', read: '读取', read_file: '读取',
    write: '写入', write_file: '写入', edit: '编辑', str_replace: '编辑',
    grep: '搜索', search: '搜索', glob: '查找', list: '列目录', ls: '列目录',
    task: '子任务', subagent: '子任务', todo: '计划', web_fetch: '抓取', web_search: '搜索',
  }
  return table[name] ?? name
}

const 时间是终端 = (name: string): boolean => ['bash', 'run_command', 'shell'].includes(name)

/**
 * `report_findings` 的发现（`spec/code-review.md` §3）：卡片是这条工具结果的**唯一呈现**，
 * 不再铺终端块——同一份事实画两遍只会让人以为有两条结果。
 */
const 发现们OfCall = (call: { readonly toolName: string; readonly data?: unknown }) =>
  call.toolName === 'report_findings' ? 发现们Of(call.data) : undefined

export function 工具行({ call, onOpenFile, 在跑 }: { readonly call: ThreadToolCallData; readonly onOpenFile?: (path: string, line: number) => void; readonly 在跑: boolean }) {
  /**
   * **中断 ≠ 进行中**（`D-29` / `U-33` P1-1）：重启后最后一条 `tool/intent` 没有 `result`，
   * 照 `state === 'running'` 渲染会永远显示「进行中」。判定是**每调用**的（`在跑` 由
   * `toolCallId` + 日志水位算出），不是"这个会话有没有活在跑"。
   */
  const 态 = 显示态(call.state, 在跑)
  const outputText = 无输出(call.output)
  // 结构化入参里带路径就能「看文件」（不从正文猜；issue #89）。有输出的行本身是 button，
  // 不能把可交互元素塞进去（HTML 内容模型）——那种行不放胶囊。
  const 摘要 = 摘要文案(call)
  const 目标 = pathOfInput(call.input)
  const 发现 = 发现们OfCall(call)
  /**
   * 能展开的正文：终端类工具（stdout）**或**卡片回落（`report_findings` 校验失败时没有 data，
   * 错误原文只在 output 里——不展示就等于静默失败）。
   */
  const 有输出 =
    call.state !== 'running' &&
    ((时间是终端(call.toolName) && outputText.trim() !== '') || (发现 === undefined && outputText.trim() !== ''))
  // 原始输出默认收起（用户定稿：不该铺一面 stdout 在消息流里）；失败时默认展开——错误信息不看会误判。
  const [open, setOpen] = useState(() => call.state === 'error')
  useEffect(() => {
    if (call.state === 'error') setOpen(true)
  }, [call.state])
  const 行 = (
    <>
      <span className={态 === 'running' ? 'ic g g-run' : 态 === 'err' ? 'ic g g-err' : 态 === 'interrupted' ? 'ic g g-dim' : 'ic g g-ok'}>
        {态 === 'running' ? '◌' : 态 === 'err' ? '✕' : 态 === 'interrupted' ? '⊘' : '✓'}
      </span>
      <span className="name">{工具名(call.toolName)}</span>
      <span className="target" title={工具标题(call)}>{工具标题(call)}</span>
      {摘要 === undefined ? null : (
        <span className="tool-digest" title={摘要}>{摘要}</span>
      )}
      {目标 === null || 有输出 ? null : (
        <span
          className="tool-inspect"
          role="button"
          tabIndex={0}
          title={`打开 ${目标.path}${目标.line > 0 ? `:${String(目标.line)}` : ''}`}
          // 鼠标点击不抢焦点：用户可能正在输入框里打字（issue #89 的「打开不抢焦点」）；键盘仍可 Tab+Enter。
          onMouseDown={(event) => { event.preventDefault() }}
          onClick={(event) => {
            event.stopPropagation()
            onOpenFile?.(目标.path, 目标.line)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            event.stopPropagation()
            onOpenFile?.(目标.path, 目标.line)
          }}
        >
          看文件
        </span>
      )}
      {有输出 ? <span className="out-hint">{open ? '收起输出' : '展开输出'}</span> : null}
      <span className={态 === 'running' ? 'state' : 态 === 'interrupted' ? 'state dim' : 'state ok'} title={态 === 'interrupted' ? '进程已退出：这条调用没有结果' : undefined}>
        {状态文案(态)}
      </span>
    </>
  )
  return (
    <>
      {有输出 ? (
        <button type="button" className="tool-row clickable" aria-expanded={open} onClick={() => { setOpen((value) => !value) }}>
          {行}
        </button>
      ) : (
        <div className="tool-row">{行}</div>
      )}
      {发现 === undefined ? null : <FindingsCard findings={发现} {...(onOpenFile === undefined ? {} : { onOpenFile })} />}
      {有输出 && open ? (
        <div className="terminal">
          <div className="bar">
            <span className="dot" />
            <span className="t">$ {工具标题(call)}</span>
          </div>
          <pre className="out">{outputText.length > 1200 ? `${outputText.slice(0, 1200)}\n…（已截断）` : outputText}</pre>
        </div>
      ) : null}
    </>
  )
}

function 思考块({ text }: { readonly text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="disclosure" aria-expanded={open} onClick={() => { setOpen((value) => !value) }}>
        <span className="g g-accent">✻</span>
        <span>思考</span>
        <span className="chev">▾</span>
      </button>
      <div className={open ? 'disclosure-body open' : 'disclosure-body'}>
        <p>{text}</p>
      </div>
    </>
  )
}

/** 工具摘要 + 折叠后的行（`D-24` 第十三刀）。导出仅为渲染判据能直接喂它。 */
export function 工具组({ calls, seq, 运行快照, 改动, onOpenFile }: {
  readonly calls: readonly ThreadToolCallData[]
  readonly seq: number
  readonly 运行快照: 运行快照
  readonly 改动?: { readonly added: number; readonly removed: number }
  readonly onOpenFile?: (path: string, line: number) => void
}) {
  const [展开, set展开] = useState(false)
  const { 可见, 折叠数 } = 折叠可见(calls, 展开)
  const 摘要 = 汇总工具调用(calls, (call) => 这一条在跑(call.toolCallId, seq, 运行快照)).文案
  const 变化 = 变化量文案(改动)
  const 可折叠 = 折叠数 > 0
  const 文案 = `${摘要}${变化 === '' ? '' : ` · ${变化}`}${可折叠 && !展开 ? `（${String(折叠数)} 条已折叠）` : ''}`
  const 内容 = <span>{文案}</span>
  return (
    <>
      {可折叠 ? (
        <button
          type="button"
          className="tool-summary toggle"
          aria-expanded={展开}
          title={展开 ? '收起已完成的调用（进行中/失败/中断始终可见）' : '展开已完成的调用（进行中/失败/中断始终可见）'}
          onClick={() => { set展开((值) => !值) }}
        >
          {内容}
          <span className="chev" aria-hidden="true">{展开 ? '▾' : '▸'}</span>
        </button>
      ) : (
        <div className="tool-summary" title="本轮工具调用汇总">{内容}</div>
      )}
      {可见.map((call) => (
        <工具行
          call={call}
          key={call.toolCallId}
          在跑={这一条在跑(call.toolCallId, seq, 运行快照)}
          onOpenFile={onOpenFile}
        />
      ))}
    </>
  )
}

/** 一个助手块 = 同一轮的多条助手消息（思考 / 工具调用 / 正文），只画一次头像与名字。 */
function 助手块({ parts, model, 收尾, 改动, session, liveText, 进度, onViewChanges, onOpenFile, 分叉, onFork, forkError, 运行快照 }: {
  readonly parts: readonly ThreadTurnData[]
  readonly model?: string
  /** 本轮已经结束（后面没有更多助手消息）：回合末尾画改动卡、允许分叉。 */
  readonly 收尾?: boolean
  /**
   * **流式正文**（`D-28` 的真正落点）：并进这个助手块，而不是另起一个 `.turn`——
   * 另起一块会在收尾时消失、内容合并 ⇒ 用户看到"分成几块，结束突然合并"，进度行也会被操作行推着跳。
   */
  readonly liveText?: string
  /** 进度行（思考中 / 已完成 / 已终止）：放在**正文之后、操作行之前**，收尾时原位换文案。 */
  readonly 进度?: 进度参数
  /** 这一轮的文件改动（服务端真快照 diff）；只有回合收尾才画卡。 */
  readonly 改动?: TurnChangeTurnData
  readonly session?: string
  readonly onViewChanges?: () => void
  /** 工具卡「看文件」→ 打开右栏文件预览并定位行（issue #89）。 */
  readonly onOpenFile?: (path: string, line: number) => void
  /** 「从这条回答分叉」：收尾块才有；`null` = 这条消息不是合法锚点（不画按钮）。 */
  readonly 分叉?: { readonly at: number; readonly quote: string; readonly round: number; readonly ts?: string; readonly kind: 'user' | 'assistant' } | null
  readonly onFork?: (target: { readonly at: number; readonly quote: string; readonly round: number; readonly ts?: string; readonly kind: 'user' | 'assistant' }) => void
  /** 分叉失败的服务端原话（挂在这条消息下面）。 */
  readonly forkError?: string | null
  /** 每调用的运行快照（`D-29` 修正：按 `toolCallId` 逐条判「进行中 / 中断」）。 */
  readonly 运行快照: 运行快照
}) {
  const 首条 = parts[0]
  const [复制态, set复制态] = useState<'ok' | 'err' | null>(null)
  const 复制回答 = async (): Promise<void> => {
    const 原文 = parts.map((part) => part.text).join('')
    set复制态((await 复制文本(原文)) ? 'ok' : 'err')
    window.setTimeout(() => { set复制态(null) }, 2000)
  }
  return (
    <div className="turn" data-dsh-part="message-row" data-seq={首条?.seq} data-seq-list={parts.map((part) => String(part.seq)).join(' ')}>
      <div className="ai">
        <div className="ai-avatar g">●</div>
        <div className="ai-body" data-dsh-part="message-body">
          <div className="ai-head">
            <span className="ai-name">大罗</span>
            {model === undefined ? null : <span className="ai-model">{model}</span>}
            {首条?.ts === undefined ? null : <span className="ai-time">{new Date(首条.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>}
          </div>
          {parts.map((part, index) => {
            const reasoning = part.reasoning.trim()
            return (
              <div className="assistant-part" key={`${String(part.seq)}-${String(index)}`}>
                {reasoning === '' ? null : <思考块 text={reasoning} />}
                {part.text.trim() === '' ? null : renderMarkdown(part.text)}
                {/*
                  **工具行合并摘要**（`D-23`，参照 Claude Desktop 的会话视图）：
                  一轮里十几个调用会把回答挤出屏幕，而用户此刻要的是「它动了什么」。
                  **只加一行、不替代行本身** —— 折叠掉信息是另一种骗人。
                */}
                {part.toolCalls.length === 0 ? null : (
                  <工具组
                    calls={part.toolCalls}
                    seq={part.seq}
                    运行快照={运行快照}
                    {...(index === parts.length - 1 && 改动 !== undefined ? { 改动 } : {})}
                    {...(onOpenFile === undefined ? {} : { onOpenFile })}
                  />
                )}
              </div>
            )
          })}
          {liveText === undefined || liveText === '' ? null : (
            // 不画独立光标：markdown 是块级元素，光标会被挤到下一行 ⇒ 收尾后消失、进度行上跳。
            <div className="assistant-part">{renderMarkdown(liveText)}</div>
          )}
          {进度 === undefined ? null : <进度行 {...进度} />}
          {/*
            **本轮交付物行**（`D-14`）：只列 `send_file` 交付的文件。
            「改了哪些文件」由下面的 `TurnChangesCard` 负责（服务端真快照 diff），这里**不重复统计**
            `write_file`/`edit` —— 同一屏两份口径必然漂。交付一个**未修改**的文件时改动卡里根本没有它
            （没有 diff），而它恰恰是「这次活儿的产物」，所以需要这一行。
          */}
          <交付物行 交付={交付物们(parts.flatMap((part) => part.toolCalls))} onOpenFile={onOpenFile} />
          {收尾 === true && 改动 !== undefined && session !== undefined && session !== '' ? (
            <TurnChangesCard
              data={改动}
              session={session}
              onViewChanges={onViewChanges}
              onUndone={() => undefined}
            />
          ) : null}
          <div className="ai-actions">
            <button className="msg-tool icon-only" title="复制回答（markdown 原文）" aria-label="复制回答" onClick={() => { void 复制回答() }}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2.5" /><path d="M5 15V5.5A2.5 2.5 0 0 1 7.5 3H17" /></svg>
            </button>
            {分叉 === null || 分叉 === undefined || onFork === undefined ? null : (
              <button
                className="msg-tool fork"
                title="新会话保留到这条回答为止，源会话只读"
                onClick={() => {
                  onFork(分叉)
                }}
              >
                <span className="g">⑂</span> 从这条回答分叉
              </button>
            )}
            {复制态 === null ? null : <span className={复制态 === 'ok' ? 'copy-hint ok' : 'copy-hint err'}>{复制态 === 'ok' ? '已复制' : '复制失败'}</span>}
          </div>
          {forkError === null || forkError === undefined ? null : <div className="msg-error">{forkError}</div>}
        </div>
      </div>
    </div>
  )
}

/** 会话流：真 thread（`/thread` 投影）+ 流式文本 + 历史分页 + 载入/失败/空态。 */
export function Thread({ view, loading, error, liveText, liveDropped = 0, visible, onLoadEarlier, onRetry, onBack, questions, expired, onAnswer, busy, 运行快照, onViewChanges, onOpenFile, onFork, onReanswer, focusSeq }: ThreadProps) {
  /**
   * 没给快照时退回「会话没在跑 + 空集合」：所有 `state==='running'` 的调用显示「中断」。
   * **绝不**退回会话级 `busy`——那正是 `U-33` P1-1 修掉的错（旧悬挂调用会被新的一轮复活）。
   */
  const 快照: 运行快照 = 运行快照 ?? { 会话在跑: false, 在跑调用: new Set() }
  /** 最近一次「有变化」的时刻（view / 流式正文 / 待答数变化）——静默提示用它，不用挂载时间。 */
  const 最后活动 = useRef(Date.now())
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { 最后活动.current = Date.now() }, [view, liveText, questions.length])
  const [活动时钟, set活动时钟] = useState(() => Date.now())
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => { set活动时钟(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [busy])
  const 静默秒 = Math.max(0, Math.round((活动时钟 - 最后活动.current) / 1000))
  // 每一轮的文件改动（服务端真快照 diff）：只在**不忙**时取——跑着取到的是半截数字，
  // 且每落一条助手消息都重取会把服务端 git 打爆。收尾后 busy 翻 false 再取，正好是整轮的终值。
  const 会话名 = view?.session
  const [改动, set改动] = useState<TurnChangesData | null>(null)
  const 载入改动 = useCallback(async (): Promise<void> => {
    if (会话名 === undefined || 会话名 === '') {
      set改动(null)
      return
    }
    try {
      const data = await fetchTurnChanges(会话名)
      set改动(data.ok ? data : null) // 快照不可用 ⇒ 不画卡（不编数字）
    } catch {
      set改动(null)
    }
  }, [会话名])
  useEffect(() => {
    if (busy) return
    void 载入改动()
  }, [载入改动, busy])

  // 合法分叉锚点（模块 14）：打开会话时抓一次，决定消息上的分叉按钮显不显。
  // 取失败/还没回来 ⇒ `null`，按钮不隐藏（服务端仍兜底校验并回原话——不拿「不知道」当「不行」）；
  // 跑完一轮后重抓：新落的消息可能带新锚点，旧集合不更新会把新回答的分叉按钮误藏。
  const [锚点, set锚点] = useState<ReadonlySet<number> | null>(null)
  const [分叉中, set分叉中] = useState<number | null>(null)
  const [分叉错误, set分叉错误] = useState<{ readonly seq: number; readonly message: string } | null>(null)
  const [重答错误, set重答错误] = useState<{ readonly seq: number; readonly message: string } | null>(null)
  useEffect(() => {
    if (会话名 === undefined || 会话名 === '') {
      set锚点(null)
      return
    }
    if (busy) return
    let alive = true
    void (async () => {
      try {
        const data = await fetchForkAnchors(会话名)
        if (!alive) return
        set锚点(new Set(data.anchors))
      } catch {
        if (alive) set锚点(null)
      }
    })()
    return () => {
      alive = false
    }
  }, [会话名, busy])

  const 发起分叉 = async (target: { readonly at: number; readonly quote: string; readonly round: number; readonly ts?: string; readonly kind: 'user' | 'assistant' }): Promise<void> => {
    if (onFork === undefined || 分叉中 !== null) return
    set分叉错误(null)
    set分叉中(target.at)
    try {
      await onFork(target)
    } catch (error) {
      set分叉错误({ seq: target.at, message: error instanceof Error ? error.message : String(error) })
    } finally {
      set分叉中(null)
    }
  }

  // 模块 22：搜索命中跳转——滚到那条消息并闪一下（seq 来自 URL；找不到就安静不报错）。
  useEffect(() => {
    if (focusSeq === undefined) return
    const 目标 = String(focusSeq)
    const 元素 = [...document.querySelectorAll('[data-seq]')].find((item) =>
      item.getAttribute('data-seq') === 目标 || (item.getAttribute('data-seq-list') ?? '').split(' ').includes(目标),
    )
    if (!(元素 instanceof HTMLElement)) return
    元素.scrollIntoView({ block: 'center' })
    元素.classList.add('msg-flash')
    const id = window.setTimeout(() => { 元素.classList.remove('msg-flash') }, 2200)
    return () => { window.clearTimeout(id) }
  }, [focusSeq, view, visible])

  if (loading && view === null) {
    return (
      <div className="thread-skeleton" aria-label="载入会话">
        <div className="sk sk-user" />
        <div className="sk sk-head" />
        <div className="sk sk-line" />
        <div className="sk sk-line" />
        <div className="sk sk-line short" />
        <div className="sk sk-head" />
        <div className="sk sk-line" />
      </div>
    )
  }

  if (error !== null) {
    return (
      <div className="thread-error-page">
        <div className="warn">⚠</div>
        <h2>会话读取失败</h2>
        <p>事件日志读不出来（可能是文件被删/权限变化/服务重连中）。这一页不会假装是空会话。</p>
        <p className="detail">{error}</p>
        <div className="actions">
          <button className="btn" onClick={onBack}>返回列表</button>
          <button className="btn primary" onClick={onRetry}>重试</button>
        </div>
      </div>
    )
  }

  if (view === null) return null
  // 上下文注入块**不展示**（用户 2026-11-03 定稿）：它在会话流里只是噪音；
  // 原始注入内容仍可由日志/轨迹追溯，投影里也不丢（`source==='context'` 的回合仍保留在 `/thread`）。
  const turns = view.turns.filter((turn) => turn.source !== 'context')
  const hidden = Math.max(0, turns.length - visible)
  const shown = hidden === 0 ? turns : turns.slice(hidden)
  /** 最后一个可见块是助手吗（决定流式尾巴要不要重复画头像/名字）——`D-28`。 */
  const 末块是助手 = 分块(shown).at(-1)?.kind === 'assistant'
  /** 末尾助手块的耗时（日志时间戳算出来）；进度行「已完成 · 用时 N 秒」用它。 */
  const 毫秒值 = (ts: string | undefined): number | undefined => {
    if (ts === undefined) return undefined
    const value = Date.parse(ts)
    return Number.isNaN(value) ? undefined : value
  }
  const 全部块 = 分块(shown)
  const 末块 = 全部块.at(-1)
  let 末尾耗时: number | undefined
  {
    let 上次用户 = 0
    for (const b of 全部块) {
      if (b.kind === 'user') { 上次用户 = 毫秒值(b.turn.ts) ?? 上次用户; continue }
      if (b !== 末块) continue
      const 末 = 毫秒值(b.parts.at(-1)?.ts)
      if (上次用户 > 0 && 末 !== undefined && 末 > 上次用户) 末尾耗时 = 末 - 上次用户
    }
  }
  /**
   * **收尾中**（渲染层判定，不动服务端语义）：正文已经落进最后一条助手消息、没有流式尾巴、
   * 这一块也没有还在跑的工具 ⇒ 这一轮剩下的只可能是收尾步骤（`context/report` / `memory/extract`），
   * 这时再写「思考中」是在骗人（用户实测：正文已出还显示思考中 10–20 秒）。
   * 最后一条助手消息**带工具调用**时不算（那是多步循环的中间态，下一步还要请求模型）⇒ 仍是思考中。
   */
  const 末块尾条 = 末块?.kind === 'assistant' ? 末块.parts.at(-1) : undefined
  // `会话在跑` 用 UI 的 busy（服务端轮询可能晚 2s；busy=true 而快照还是上一拍时，启发式仍要能判）
  const 正文已落 = 是否收尾中({ ...快照, 会话在跑: busy }, {
    末块是助手,
    liveText,
    末条正文: 末块尾条?.text ?? '',
    末条工具数: 末块尾条?.toolCalls.length ?? 0,
    块内工具在跑: 末块?.kind === 'assistant'
      ? 末块.parts.some((part) => part.toolCalls.some((call) => 这一条在跑(call.toolCallId, part.seq, 快照)))
      : false,
  })
  /** 末尾那一块的进度行（思考中 / 收尾中 / 已完成 / 已终止）——只在最后一块是助手时给。 */
  const 末块进度: 进度参数 | undefined =
    !末块是助手
      ? undefined
      : busy
        ? questions.length > 0
          ? { 模式: '思考', 等确认: questions.length, 静默秒 }
          : 正文已落
            ? { 模式: '收尾' }
            : { 模式: '思考', 等确认: 0, 静默秒 }
        : view.aborted !== undefined
          ? { 模式: '终止' }
          : 末尾耗时 === undefined ? { 模式: '完成' } : { 模式: '完成', 毫秒: 末尾耗时 }
  const done = view.todos.filter((todo) => todo.status === 'completed').length

  if (turns.length === 0 && liveText === '') {
    return <div className="thread-empty">这个会话还没有消息——在下面输入一句话开始。</div>
  }

  return (
    <>
      {view.goal === undefined ? null : (
        <div className="goal-strip">
          <span className="tag g">◆ 目标</span>
          <span className="txt">{view.goal.objective}</span>
          {view.todos.length === 0 ? null : (
            <span className="right">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M20 6 9 17l-5-5" />
              </svg>
              {done} / {view.todos.length} 步
            </span>
          )}
        </div>
      )}

      {hidden > 0 ? (
        <div className="load-earlier">
          <button className="btn" onClick={onLoadEarlier}>载入更早的 {hidden} 条</button>
          <span className="muted">更早的记录已折叠（{hidden} 条）</span>
        </div>
      ) : null}

      {view.planMode ? <div className="thread-note">计划模式：只读分析中，不会改文件</div> : null}

      {view.todos.length === 0 ? null : (
        <div className="plan">
          <div className="plan-head">
            <span className="g">◆</span>
            <span>执行计划</span>
            <span className="badge chip">{done} / {view.todos.length}</span>
          </div>
          <ul className="plan-list">
            {view.todos.map((todo) => (
              <li key={todo.id} className={todo.status === 'completed' ? 'done' : todo.status === 'in_progress' ? 'doing' : undefined}>
                <span className={todo.status === 'in_progress' ? 'tick g g-accent' : 'tick g'}>
                  {todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '◌' : ''}
                </span>
                {todo.content}
              </li>
            ))}
          </ul>
        </div>
      )}

      {(() => {
        const 毫秒 = (ts: string | undefined): number | undefined => {
          if (ts === undefined) return undefined
          const value = Date.parse(ts)
          return Number.isNaN(value) ? undefined : value
        }
        let 上次用户 = 0
        let 用户seq = 0
        let 轮 = 0
        const 块 = 分块(shown)
        return 块.map((block, index) => {
          if (block.kind === 'user') {
            上次用户 = 毫秒(block.turn.ts) ?? 上次用户
            用户seq = block.turn.seq
            轮 += 1
            const 本轮 = 轮
            const 锚 = block.turn.seq
            return (
              <div className="turn user-turn" data-seq={block.turn.seq} key={`${String(block.turn.seq)}-${String(index)}`}>
                {(() => {
                  const 可分叉 = onFork !== undefined && canFork(锚点, 锚)
                  const 可重答 = onReanswer !== undefined && block.turn.source !== 'context' && block.turn.text.trim() !== ''
                  if (!可分叉 && !可重答) return null
                  return (
                    <div className="msg-tools">
                      {可分叉 ? (
                        <button
                          className="msg-tool fork"
                          title="新会话保留到这句为止，让它重新答；源会话只读"
                          disabled={分叉中 !== null}
                          onClick={() => {
                            void 发起分叉({ at: 锚, quote: block.turn.text, round: 本轮, ts: block.turn.ts, kind: 'user' })
                          }}
                        >
                          <span className="g">⑂</span> 从这句分叉
                        </button>
                      ) : null}
                      {可重答 ? (
                        <button
                          className="msg-tool primary"
                          title="从这句问题之前分叉，自动重发同一句话（新会话重跑，源会话保留）"
                          onClick={() => {
                            set重答错误(null)
                            void onReanswer!({
                              seq: block.turn.seq,
                              text: block.turn.text,
                              ...(block.turn.ts === undefined ? {} : { ts: block.turn.ts }),
                              ...(block.turn.images === undefined ? {} : { images: block.turn.images }),
                            }).catch((cause: unknown) => {
                              set重答错误({ seq: 锚, message: cause instanceof Error ? cause.message : String(cause) })
                            })
                          }}
                        >
                          <span className="g">↻</span> 重答
                        </button>
                      ) : null}
                    </div>
                  )
                })()}
                <div>
                  {block.turn.images === undefined || block.turn.images.length === 0 ? null : (
                    <div className="user-images">
                      {block.turn.images.map((image) => {
                        const src = `/file/raw?path=${encodeURIComponent(image.path)}`
                        return (
                          <a className="user-image" key={image.path} href={src} target="_blank" rel="noreferrer">
                            <img src={src} alt="" loading="lazy" />
                          </a>
                        )
                      })}
                    </div>
                  )}
                  {纯图片占位(block.turn.text) ? null : 是系统纠正(block.turn.text) ? (
                    /*
                     * **系统纠正条**（`D-25`，用户口径 A）：计划/完成/拒绝守卫以
                     * `message/user` + `[system 纠正]` 前缀注入纠正（模型需要"用户口吻"才收尾）。
                     * 照用户气泡渲染会让用户以为是自己打的字 —— 改成居中灰条：
                     * **保留可见**（解释"它为什么突然收尾"），但**不冒充用户**。
                     */
                    <div className="sys-nudge" role="note">
                      <span className="sn-tag">系统</span>
                      <span className="sn-body">{纠正正文(block.turn.text)}</span>
                    </div>
                  ) : (
                    <div className="user-bubble">
                      {splitMentions(block.turn.text).map((segment, segmentIndex) =>
                        segment.mention ? (
                          <span className="mention" key={`m-${String(segmentIndex)}`}>{segment.text}</span>
                        ) : (
                          <span key={`t-${String(segmentIndex)}`}>{segment.text}</span>
                        ),
                      )}
                    </div>
                  )}
                  <div className="user-meta">
                    {block.turn.ts === undefined ? null : <span>{new Date(block.turn.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>}
                  </div>
                  {分叉错误 !== null && 分叉错误.seq === 锚 ? <div className="msg-error">{分叉错误.message}</div> : null}
                  {重答错误 !== null && 重答错误.seq === 锚 ? <div className="msg-error">{重答错误.message}</div> : null}
                </div>
              </div>
            )
          }
          const 末条 = block.parts.at(-1)
          const 末 = 毫秒(末条?.ts)
          const 耗时值 = 上次用户 > 0 && 末 !== undefined && 末 > 上次用户 ? 末 - 上次用户 : undefined

          const 下一条 = 块[index + 1]
          const 改动项 = 改动?.turns.find((item) => item.key === 用户seq)
          const 收尾 = 回合收尾(busy, 下一条)
          const 锚 = assistantAnchor(block.parts)
          const 可 = onFork !== undefined && 收尾 && canFork(锚点, 锚)
          const 引用文本 = [...block.parts].reverse().find((part) => part.text.trim() !== '')?.text.trim() ?? '（这条回答没有正文）'
          return (
            <助手块
              key={`a-${String(末条?.seq ?? index)}-${String(index)}`}
              parts={block.parts}
              model={view?.model}
              收尾={收尾}
              改动={改动项}
              liveText={index === 块.length - 1 ? liveText : ''}
              进度={index === 块.length - 1 ? 末块进度 : undefined}
              运行快照={快照}
              session={view?.session}
              onViewChanges={onViewChanges}
              onOpenFile={onOpenFile}
              分叉={可 && 锚 !== null ? { at: 锚, quote: 引用文本, round: 轮, ts: 末条?.ts, kind: 'assistant' } : null}
              onFork={(target) => {
                void 发起分叉(target)
              }}
              forkError={分叉错误 !== null && 分叉错误.seq === 锚 ? 分叉错误.message : null}
            />
          )
        })
      })()}

      {/*
        **流式尾巴**（`D-28`）：上一块是助手时，流式正文已经**并进那个助手块**（见 `助手块` 的
        `liveText`），这里只在"还没有助手块"（第一轮正文）时画独立的一块——
        否则收尾时这一块消失、内容合并，用户会看到"分成几块，结束突然合并"。
      */}
      {末块是助手 || (!busy && liveText === '') ? null : (
        <div className="turn">
          <div className="ai">
            <div className="ai-avatar g">●</div>
            <div className="ai-body">
              <div className="ai-head">
                <span className="ai-name">大罗</span>
                {view?.model === undefined ? null : <span className="ai-model">{view.model}</span>}
              </div>
              {liveText === '' ? null : (
                // 与收尾后的助手块同一层壳（`.assistant-part`）：少这层会差出段落外边距，进度行跟着跳
                <div className="assistant-part">
                  {/* 不画独立光标：markdown 是块级元素，光标会被挤到下一行 ⇒ 收尾后消失、进度行上跳。
                      活动指示由下面的进度行负责（同一行、位置稳定）。 */}
                  {renderMarkdown(liveText)}
                </div>
              )}
              {busy ? <进度行 模式="思考" 等确认={questions.length} 静默秒={静默秒} /> : null}
              {liveDropped > 0 ? (
                <div className="muted">（有 {liveDropped} 帧增量丢失——以最终消息为准）</div>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {questions.map((ask) => <QuestionCard ask={ask} key={ask.id} onAnswer={onAnswer} />)}
      {expired.map((record) => <ExpiredAskCard record={record} key={`${record.id}-${String(record.atMs)}`} />)}

    </>
  )
}
