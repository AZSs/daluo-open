/**
 * daluo TUI 屏幕模型与纯渲染（B2，自研零依赖）。
 * claudecode/dsh 语义对齐的精简形态：固定 header + 可滚动消息流 + 流式 assistant 尾 + 底部输入行 + footer。
 * 纯数据 + 纯函数（renderLines / visibleBodyLines 可单测）；渲染层不碰真实 tty。
 *
 * 滚动（spec/tui.md 刀1）：消息区（bodyLines）与底部输入/footer 分离——只滚动消息区。
 * 吸底用 `follow`：true = 跟随最新；用户上滚 → false 并锚定 `scrollTop`（绝对位置），
 * 新内容不推动视口（claudecode `stickyScroll` 语义）；滚回底部自动恢复 follow。
 *
 * markdown（spec/tui.md 刀2）：assistant 完成后整块走 markdown→ANSI（tui/markdown.ts）；
 * 流式中保持纯文本（逐 delta 重渲染太贵，完成时一次性美化）。
 */
import chalk from 'chalk'
import { renderMarkdownToAnsi, splitStableBlocks } from './markdown.ts'
import { toolCardRows, type ToolCardRow, type ToolLineKind } from './tool-card.ts'

/** markdown 渲染缓存：已完成的 assistant 文本固定，按文本 LRU memo（容量上限、逐条淘汰；借 dsh-TUI「不整体 clear() 防长会话卡顿」）。 */
const MD_CACHE_MAX = 200
const mdCache = new Map<string, string>()
function renderMd(text: string): string {
  const hit = mdCache.get(text)
  if (hit !== undefined) {
    mdCache.delete(text); mdCache.set(text, hit) // LRU：命中移到末尾
    return hit
  }
  const out = renderMarkdownToAnsi(text)
  if (mdCache.size >= MD_CACHE_MAX) {
    const oldest = mdCache.keys().next().value
    if (oldest !== undefined) mdCache.delete(oldest)
  }
  mdCache.set(text, out)
  return out
}

/** 把渲染后的 markdown ANSI 拆成带 2 空格缩进的消息区行（空行保留）。 */
function pushMdLines(out: string[], ansi: string): void {
  for (const l of ansi.split('\n')) out.push(l ? '  ' + l : l)
}

/** 工具执行状态（spec/tui.md 刀3）：running 进行中，ok/fail 终态。 */
export type ToolStatus = 'running' | 'ok' | 'fail'

export interface TuiEntry {
  role: 'user' | 'assistant' | 'tool' | 'system'
  text: string
  running?: boolean
  /** tool 行结构化字段（刀3）：`toolId` 用于 call/result 配对就地更新状态。 */
  toolId?: string
  toolName?: string
  toolSummary?: string
  toolStatus?: ToolStatus
  /** 工具结果正文预览（刀13）：core 侧 `previewOf` 已裁过（头+省略标记+尾），壳只折叠与着色。 */
  toolPreview?: string
  /** 该卡片正文是否展开（刀13，`Ctrl+O` 切换）；缺省 = 折叠。 */
  toolExpanded?: boolean
}

export interface TuiModel {
  header: string
  footer: string
  entries: TuiEntry[]
  /** 进行中 assistant 流式增量（未落地，逐 delta 累积，仅整段显示由渲染端处理）。 */
  streamTail: string
  /** 底部输入行内容。 */
  input: string
  /** 忙碌（运行中，输入锁定）。 */
  busy: boolean
  /** 吸底（默认 true）：新内容自动跟随。用户上滚即 false——锁定当前阅读位置。 */
  follow: boolean
  /** 距顶滚动行数（仅 follow=false 时生效）：绝对锚定，故新内容不推动视口。 */
  scrollTop: number
  message?: string
}

export function emptyTui(header = ''): TuiModel {
  return { header, footer: '', entries: [], streamTail: '', input: '', busy: false, follow: true, scrollTop: 0 }
}

/** 用户提交：记录 user 条目、清输入、进入 busy，并回吸底。 */
export function submitUser(model: TuiModel, text: string): TuiModel {
  const next: TuiModel = { ...model, input: '', busy: true, follow: true, scrollTop: 0 }
  next.entries.push({ role: 'user', text })
  return next
}

/** 流式增量：累积 streamTail；收到完整行即固化进当前 assistant 草稿（整行显示，claudecode 同语义）。 */
export function applyStreamDelta(model: TuiModel, delta: string): TuiModel {
  const tail = model.streamTail + delta
  const nl = tail.lastIndexOf('\n')
  const next: TuiModel = { ...model }
  if (nl >= 0) {
    const complete = tail.slice(0, nl + 1)
    next.streamTail = tail.slice(nl + 1)
    const last = next.entries[next.entries.length - 1]
    if (last && last.role === 'assistant' && last.running) last.text += complete
    else next.entries.push({ role: 'assistant', text: complete, running: true })
  } else {
    next.streamTail = tail
  }
  return next
}

/** assistant 完成：把残留半行并入草稿（若有）、清尾、标完成；reply 兜底。 */
export function finishAssistant(model: TuiModel, reply: string): TuiModel {
  const tail = model.streamTail
  const next: TuiModel = { ...model, streamTail: '', busy: false }
  const last = next.entries[next.entries.length - 1]
  if (last && last.role === 'assistant' && last.running) {
    last.text += tail // 残留半行并入（先前 applyStreamDelta 未固化部分）
    last.running = false
    if (!last.text.trim()) last.text = reply
  } else {
    next.entries.push({ role: 'assistant', text: reply })
  }
  return next
}

/** 系统条目（刀9：命令输出/提示）。独立 role ⇒ 不走 markdown，也不会被当成 assistant 草稿。 */
export function pushSystem(model: TuiModel, text: string): TuiModel {
  const next: TuiModel = { ...model }
  next.entries.push({ role: 'system', text })
  return next
}

/** 清空消息区（刀9 `/clear`）：**只清屏上条目**，会话日志（事件流）不动——真相在日志里，不在屏上。 */
export function clearMessages(model: TuiModel): TuiModel {
  return { ...model, entries: [], streamTail: '', follow: true, scrollTop: 0 }
}

/** 工具调用开始（spec/tui.md 刀3）：追加一条 running 工具行，按 `toolId` 待结果配对。 */
export function pushToolCall(
  model: TuiModel,
  e: { toolCallId: string; toolName: string; summary: string },
): TuiModel {
  const next: TuiModel = { ...model }
  next.entries.push({
    role: 'tool', text: '', toolId: e.toolCallId, toolName: e.toolName, toolSummary: e.summary, toolStatus: 'running',
  })
  return next
}

/**
 * 工具结果：按 `toolId` 就地把最近的同名 running 行改为 ok/fail（找不到则忽略），并挂上**正文预览**（刀13）。
 * `preview` 缺省空串 = 只有状态没有正文（不解正文的宿主）；新结果一律**从折叠起**（展开状态是人的当下意图，不跨卡复用）。
 */
export function resolveTool(model: TuiModel, toolCallId: string, ok: boolean, preview = ''): TuiModel {
  const next: TuiModel = { ...model }
  for (let i = next.entries.length - 1; i >= 0; i--) {
    const e = next.entries[i]
    if (e && e.role === 'tool' && e.toolId === toolCallId && e.toolStatus === 'running') {
      e.toolStatus = ok ? 'ok' : 'fail'
      e.toolPreview = preview
      e.toolExpanded = false
      break
    }
  }
  return next
}

/** 折叠/展开**所有**有正文的工具卡（刀13，`Ctrl+O`）：全展开 → 全折叠，否则全展开。
 *  逐卡单独记忆要一套「当前光标在哪张卡」的模型（刀16 的选择器才有），现在不做半套。 */
export function toggleToolExpand(model: TuiModel): TuiModel {
  const 有正文 = model.entries.filter((e) => e.role === 'tool' && (e.toolPreview ?? '') !== '')
  if (有正文.length === 0) return model
  const 展开 = !有正文.every((e) => e.toolExpanded === true)
  const next: TuiModel = { ...model, entries: model.entries.map((e) => (e.role === 'tool' && (e.toolPreview ?? '') !== '' ? { ...e, toolExpanded: 展开 } : e)) }
  return next
}

/** 行类别 → 着色（刀13）：`plain` 不染（**非 diff 一律走这里**，见 `tool-card.ts` 的判据）。 */
const TOOL_LINE_PAINT: Record<ToolLineKind, (s: string) => string> = {
  add: chalk.green, del: chalk.red, hunk: chalk.cyan, more: chalk.gray, plain: (s) => s,
}

/** 预览正文行（刀13）：`  │ ` 前缀 + 按类别着色。空预览 ⇒ 零行（布局按行数算，多一行会挤歪消息区）。 */
function pushToolPreview(lines: string[], rows: ToolCardRow[]): void {
  for (const r of rows) lines.push(`  │ ${TOOL_LINE_PAINT[r.kind](r.text)}`)
}

/** 消息区行（header 与底部输入/footer 之外）——滚动的对象。
 *  assistant 完成 → markdown→ANSI 整块（缩进 2 空格成块）；流式中 → 纯文本（见刀2 注释）。 */
export function bodyLines(model: TuiModel): string[] {
  const lines: string[] = []
  for (const e of model.entries) {
    if (e.role === 'tool') {
      const dot = e.toolStatus === 'fail' ? '✗' : e.toolStatus === 'ok' ? '✓' : '●'
      lines.push(`  ${dot} ${e.toolName ?? ''}${e.toolSummary ? ` ${e.toolSummary}` : ''}`)
      pushToolPreview(lines, toolCardRows(e.toolPreview ?? '', e.toolExpanded === true))
      continue
    }
    if (e.role === 'assistant') {
      if (e.running) {
        // 流式增量渲染（借 dsh-TUI）：已闭合块走缓存，只对未稳定尾部每帧渲染。
        const { blocks, tail } = splitStableBlocks(e.text)
        for (const b of blocks) { pushMdLines(lines, renderMd(b)); lines.push('') }
        if (tail.trim()) pushMdLines(lines, renderMarkdownToAnsi(tail))
        lines.push('  …（生成中）')
      } else {
        pushMdLines(lines, renderMd(e.text))
      }
      continue
    }
    // 多行系统块（`/help` 那种）只在首行挂标记，续行缩进——否则每行都顶一个 `[系统] `，读不成块。
    const marker = e.role === 'user' ? '你> ' : '[系统] '
    e.text.split('\n').forEach((l, i) => lines.push(i === 0 ? marker + l : '  ' + l))
  }
  if (model.streamTail) lines.push(model.streamTail + (model.busy ? ' ▊' : ''))
  if (model.busy) lines.push('  ⏳ 运行中…')
  return lines
}

/** 视口窗口：吸底时取最后 height 行；否则从 scrollTop 起的 height 行（绝对锚定）。 */
export function visibleBodyLines(model: TuiModel, height: number): string[] {
  const all = bodyLines(model)
  if (height <= 0 || all.length <= height) return all
  if (model.follow) return all.slice(all.length - height)
  const maxTop = all.length - height
  const top = Math.min(Math.max(0, model.scrollTop), maxTop)
  return all.slice(top, top + height)
}

/** 用户滚动：delta>0 向上看更早（朝顶），<0 向下。滚到底部即恢复吸底。clamp 到 [0, total-height]。 */
export function scrollByLines(model: TuiModel, delta: number, total: number, height: number): TuiModel {
  const maxTop = Math.max(0, total - height)
  const cur = model.follow ? maxTop : Math.min(Math.max(0, model.scrollTop), maxTop)
  const scrollTop = Math.min(Math.max(0, cur - delta), maxTop)
  return { ...model, scrollTop, follow: scrollTop >= maxTop }
}

/** 直接吸底（发消息、跳到底）。 */
export function scrollToBottom(model: TuiModel): TuiModel {
  return model.follow && model.scrollTop === 0 ? model : { ...model, follow: true, scrollTop: 0 }
}

/** 输入历史（spec/tui.md 刀5）：↑ → 上一条（`idx<0` 表示在底部“当前输入”）。返回新 idx 与文本。 */
export function historyPrev(history: string[], idx: number): { idx: number; text: string } {
  if (history.length === 0) return { idx, text: '' }
  const i = idx < 0 ? history.length - 1 : Math.max(0, idx - 1)
  return { idx: i, text: history[i] ?? '' }
}

/** 输入历史：↓ → 下一条；越过末条回到底部“当前输入”（空）。 */
export function historyNext(history: string[], idx: number): { idx: number; text: string } {
  if (idx < 0) return { idx: -1, text: '' }
  const i = idx + 1
  return i >= history.length ? { idx: -1, text: '' } : { idx: i, text: history[i] ?? '' }
}

/** 渲染成字符串（含头部清屏/归位 ANSI 由 draw 层负责；此处纯行内容）。headless 用全量。 */
export function renderLines(model: TuiModel): string[] {
  const lines: string[] = []
  if (model.header) lines.push(model.header, '')
  lines.push(...bodyLines(model))
  lines.push('', `${model.busy ? '' : '> '}${model.input}`)
  if (model.footer) lines.push(model.footer)
  return lines
}

/** 渲染为可直接 draw 的整屏字符串（home + 行 + 清剩余）。 */
export function renderScreen(model: TuiModel): string {
  const lines = renderLines(model)
  return `\x1b[H${lines.join('\n')}\x1b[J`
}
