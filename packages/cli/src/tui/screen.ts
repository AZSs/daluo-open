/**
 * daluo TUI 屏幕模型与纯渲染（B2，自研零依赖）。
 * claudecode/dsh 语义对齐的精简形态：固定 header + 单列消息流 + 流式 assistant 尾 + 底部输入行 + footer。
 * 纯数据 + 纯函数（renderToString 可单测）；渲染层不碰真实 tty。
 */
export interface TuiEntry {
  role: 'user' | 'assistant' | 'tool' | 'system'
  text: string
  running?: boolean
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
  message?: string
}

export function emptyTui(header = ''): TuiModel {
  return { header, footer: '', entries: [], streamTail: '', input: '', busy: false }
}

/** 用户提交：记录 user 条目、清输入、进入 busy。 */
export function submitUser(model: TuiModel, text: string): TuiModel {
  const next: TuiModel = { ...model, input: '', busy: true }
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

/** tool 状态行（v1：整条结果落地后一行小结）。 */
export function pushTool(model: TuiModel, line: string): TuiModel {
  const next: TuiModel = { ...model }
  next.entries.push({ role: 'tool', text: line })
  return next
}

/** 文本 → 行（简单 wrap：整行不折行，交由外层截断；这里按 \n 切）。 */
function textLines(text: string): string[] {
  return text.split('\n')
}

/** 渲染成字符串（含头部清屏/归位 ANSI 由 draw 层负责；此处纯行内容）。 */
export function renderLines(model: TuiModel, maxLines = 1000): string[] {
  const lines: string[] = []
  if (model.header) lines.push(model.header, '')
  for (const e of model.entries) {
    if (e.role === 'tool') {
      for (const l of textLines(e.text)) lines.push(`  ⚙ ${l}`)
      continue
    }
    const marker = e.role === 'user' ? '你> ' : e.role === 'system' ? '[系统] ' : 'assistant> '
    for (const l of textLines(e.text)) lines.push(marker + l)
    if (e.role === 'assistant' && e.running) lines.push('  …（生成中）')
  }
  if (model.streamTail) lines.push('assistant> ' + model.streamTail + (model.busy ? ' ▊' : ''))
  if (model.busy) lines.push('  ⏳ 运行中…')
  lines.push('', `${model.busy ? '' : '> '}${model.input}`)
  if (model.footer) lines.push(model.footer)
  return lines.slice(0, maxLines)
}

/** 渲染为可直接 draw 的整屏字符串（home + 行 + 清剩余）。 */
export function renderScreen(model: TuiModel): string {
  const lines = renderLines(model)
  return `\x1b[H${lines.join('\n')}\x1b[J`
}
