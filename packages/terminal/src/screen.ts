/**
 * **屏幕模型**（spec/web-terminal.md「真 PTY」那一片的第二层）：把 PTY 的字节流喂进
 * `@xterm/headless`，读回**一屏格子**（每格带样式 + 光标位置）。
 *
 * 为什么行式渲染不够（活体实测）：交互式行编辑器（zsh 的 zle、bash 的 readline）**局部重画**——
 * 光标回退、只重画改动的那几个字符。按「行」重放这些字节只能看到最后那一小段（实测敲
 * `git status --short` 显示成 `-short`），更别说 TUI（vim/htop：光标寻址 + 备用屏 + 全屏重画）。
 * 真终端从来不是「一屏文本」，而是「一屏格子」——所以这一层就是**屏幕仿真**，与 dsh 用
 * `@xterm/headless` 同一路子（它是纯 JS，不是原生依赖）。
 *
 * 分工：`ansi.ts` 管**一行之内的样式**（给对话里的工具输出用），这一层管**整屏**（给终端面板用）。
 */
import { colorValue, xterm256 } from './ansi.ts'

/**
 * **惰性加载 `@xterm/headless`**（不是顶部 import）：实测只 import 它就会在本进程留下活动句柄
 * （`PipeWrap`/`Timeout`）——而服务端有一条**子进程判据**要求「SSE 取消后事件循环必须清空」
 * （`sse-parked-abort.test.ts`）。装了终端功能不该让不开终端的进程背这个。所以：真开 PTY 会话时才 import。
 */
export type XtermTerminalCtor = new (options: {
  cols: number
  rows: number
  scrollback: number
  allowProposedApi: boolean
}) => XtermTerminalLike

/** xterm Terminal 的最小面（只声明我们真用的）。 */
export interface XtermTerminalLike {
  write(data: string): void
  /** 模式位（xterm 的 `IModes`：只声明我们真用的三件）。 */
  modes?: {
    mouseTrackingMode?: string
    applicationCursorKeysMode?: boolean
    bracketedPasteMode?: boolean
  }
  resize(cols: number, rows: number): void
  dispose(): void
  buffer: {
    active: {
      readonly baseY: number
      /** scrollback + 可视区的总行数（`allLines()` 读整段历史用）。 */
      readonly length: number
      readonly cursorX: number
      readonly cursorY: number
      getLine(y: number): XtermLineLike | undefined
    }
  }
}

interface XtermLineLike {
  getCell(x: number): XtermCellLike | undefined
  /** 整行转文本（`trimRight=true` 去行尾空白；`allLines()` / `text()` 共用）。 */
  translateToString(trimRight?: boolean): string
}

interface XtermCellLike {
  getChars(): string
  getWidth(): number
  getFgColor(): number
  getFgColorMode(): number
  getBgColor(): number
  getBgColorMode(): number
  isBold(): number
  isDim(): number
  isItalic(): number
  isUnderline(): number
  isInverse(): number
}

let cachedCtor: XtermTerminalCtor | null | undefined

/** 取（并缓存）xterm 的 Terminal 构造器；装不上就 null（调用方退回行式渲染）。 */
export async function loadXterm(): Promise<XtermTerminalCtor | null> {
  if (cachedCtor !== undefined) return cachedCtor
  try {
    // `@xterm/headless` 是 **CJS**：`await import()` 只保证给 `default`（命名导出要看打包器的静态分析，
    // 实测服务端那侧拿到的是 `{ default: { Terminal } }`）。两条都试——不然会「静默返回 null」，
    // 表现成面板一直说「管道档」（活体就是这么发现的）。
    const mod = (await import('@xterm/headless')) as unknown as {
      Terminal?: XtermTerminalCtor
      default?: { Terminal?: XtermTerminalCtor }
    }
    const ctor = typeof mod.Terminal === 'function' ? mod.Terminal : mod.default?.Terminal
    cachedCtor = typeof ctor === 'function' ? ctor : null
  } catch {
    cachedCtor = null
  }
  return cachedCtor
}

/** 测试用：清缓存。 */
export function resetXtermCache(): void {
  cachedCtor = undefined
}

/** 一格里的一段文本（同态连续格合并后）。 */
export interface ScreenSpan {
  text: string
  /** 前景：token 或 `rgb(r, g, b)`（与 ansi.ts 同一套映射）。 */
  fg?: string
  bg?: string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
  /** 反显（xterm 已把 fg/bg 交换好时这里不会出现）。 */
  inverse?: boolean
}

/** 一行（按段）。 */
export type ScreenLineView = ScreenSpan[]

/** 终端**输入模式**（页面据此编码按键/粘贴/鼠标——真终端就是这么协商的）。 */
export interface ScreenModes {
  /** 鼠标上报档（`none` = 应用没要，交给浏览器做选区/滚动）。 */
  mouseTracking: 'none' | 'x10' | 'vt200' | 'drag' | 'any'
  /** 应用光标键模式（DECCKM：方向键发 `ESC O A` 而不是 `ESC [ A`——vim/htop 靠它）。 */
  applicationCursorKeys: boolean
  /** 括号粘贴（`ESC[?2004`：粘贴要用 `ESC[200~ … ESC[201~` 包起来，否则应用会把换行当「提交」）。 */
  bracketedPaste: boolean
}

/** 一屏：行列、光标、每行的段。 */
export interface ScreenView {
  cols: number
  rows: number
  cursorX: number
  cursorY: number
  lines: ScreenLineView[]
  /** 输入模式（与格子一起给：页面一次轮询就拿到「画什么」与「怎么发键」）。 */
  modes: ScreenModes
}

/** xterm 的取色模式常量（它没导出，值来自其 API 文档：位掩码 0x1000000/0x2000000）。 */
const FG_MODE_PALETTE = 0x1000000
const FG_MODE_RGB = 0x2000000

/** 一格的样式 → 我们的表示（palette 走 xterm256 表，RGB 直接字面量，默认色不写）。 */
function styleOfCell(cell: XtermCellLike): Omit<ScreenSpan, 'text'> {
  const style: Omit<ScreenSpan, 'text'> = {}
  const fgMode = cell.getFgColorMode()
  if (fgMode === FG_MODE_PALETTE) style.fg = colorValue(xterm256(cell.getFgColor()))
  else if (fgMode === FG_MODE_RGB) {
    const rgb = cell.getFgColor()
    style.fg = colorValue(`${(rgb >> 16) & 0xff},${(rgb >> 8) & 0xff},${rgb & 0xff}`)
  }
  const bgMode = cell.getBgColorMode()
  if (bgMode === FG_MODE_PALETTE) style.bg = colorValue(xterm256(cell.getBgColor()))
  else if (bgMode === FG_MODE_RGB) {
    const rgb = cell.getBgColor()
    style.bg = colorValue(`${(rgb >> 16) & 0xff},${(rgb >> 8) & 0xff},${rgb & 0xff}`)
  }
  if (cell.isBold() !== 0) style.bold = true
  if (cell.isDim() !== 0) style.dim = true
  if (cell.isItalic() !== 0) style.italic = true
  if (cell.isUnderline() !== 0) style.underline = true
  if (cell.isInverse() !== 0) style.inverse = true
  return style
}

/**
 * 一块屏幕。`write()` 是**异步处理**的（xterm 内部排队），所以 `view()` 读的是「此刻已处理到的那一屏」
 * ——面板轮询快照就够（不必等 callback），要确定性的话用 `write(data, cb)` 的形式等回调。
 */
export class TerminalScreen {
  private readonly term: XtermTerminalLike
  private cols: number
  private rows: number

  /** 直接用构造器（判据注入）；产品路径走 {@link TerminalScreen.create}（惰性 import）。 */
  constructor(ctor: XtermTerminalCtor, options: { cols: number; rows: number; scrollback?: number }) {
    this.cols = options.cols
    this.rows = options.rows
    this.term = new ctor({
      cols: options.cols,
      rows: options.rows,
      scrollback: options.scrollback ?? 1000,
      allowProposedApi: true,
    })
  }

  /** 建一块屏幕；装不上 `@xterm/headless` 就返回 null（面板退回行式渲染）。 */
  static async create(options: { cols: number; rows: number; scrollback?: number }): Promise<TerminalScreen | null> {
    const ctor = await loadXterm()
    if (ctor === null) return null
    return new TerminalScreen(ctor, options)
  }

  /** 喂一块 PTY 数据（原样：屏幕模型自己解光标寻址/擦除/备用屏）。 */
  write(data: string): void {
    this.term.write(data)
  }

  /** 改尺寸（PTY 的 SIGWINCH 语义：TUI 程序据此重排）。 */
  resize(cols: number, rows: number): void {
    this.cols = Math.max(20, Math.floor(cols))
    this.rows = Math.max(5, Math.floor(rows))
    this.term.resize(this.cols, this.rows)
  }

  /** 读一屏（每行按段；**末行不留空**由调用方决定——TUI 里空白也是内容，所以这里不裁）。 */
  view(): ScreenView {
    const buffer = this.term.buffer.active
    const lines: ScreenLineView[] = []
    for (let y = 0; y < this.rows; y += 1) {
      const line = buffer.getLine(buffer.baseY + y)
      const spans: ScreenLineView = []
      if (line !== undefined) {
        let current: ScreenSpan | null = null
        for (let x = 0; x < this.cols; x += 1) {
          const cell = line.getCell(x)
          if (cell === undefined) break
          const text = cell.getChars()
          const style = styleOfCell(cell)
          // 宽字符的第二格是空串（xterm 如此）：跳过，别把它当成空格
          if (text === '') {
            if (cell.getWidth() === 0) continue
          }
          if (current !== null && sameStyle(current, style)) current.text += text === '' ? ' ' : text
          else {
            current = { text: text === '' ? ' ' : text, ...style }
            spans.push(current)
          }
        }
      }
      lines.push(spans)
    }
    return {
      cols: this.cols,
      rows: this.rows,
      cursorX: buffer.cursorX,
      cursorY: buffer.cursorY,
      lines,
      modes: this.modes(),
    }
  }

  /** 此刻的输入模式（应用开的那些 DEC 私有模式）。 */
  modes(): ScreenModes {
    const raw = this.term.modes ?? {}
    const tracking = String(raw.mouseTrackingMode ?? 'none')
    const 合法 = tracking === 'x10' || tracking === 'vt200' || tracking === 'drag' || tracking === 'any' ? tracking : 'none'
    return {
      mouseTracking: 合法,
      applicationCursorKeys: raw.applicationCursorKeysMode === true,
      bracketedPaste: raw.bracketedPasteMode === true,
    }
  }

  /** 整屏纯文本（模型那一侧的 `read()` 用它：与行为无关，只要「看得到什么」）。 */
  text(): string {
    return this.view()
      .lines.map((line) => line.map((span) => span.text).join('').replace(/\s+$/, ''))
      .join('\n')
  }

  /**
   * **整段历史**（含 scrollback）的纯文本行：内联 TUI 的历史写在可视区**之上**，
   * `view()` 只看得到最后 `rows` 行，判「启动前的内容还在不在」「长回复有没有重复」都得读这里。
   *
   * 行数与 `buffer.active.length` 同口径（scrollback + 可视区）；行尾空白与 `text()` 一样裁掉。
   * 只读、不移动光标——调用它不会影响屏幕模型自己的状态。
   */
  allLines(): string[] {
    const buffer = this.term.buffer.active
    const lines: string[] = []
    for (let y = 0; y < buffer.length; y += 1) {
      lines.push((buffer.getLine(y)?.translateToString(true) ?? '').replace(/\s+$/, ''))
    }
    return lines
  }

  dispose(): void {
    this.term.dispose()
  }
}

function sameStyle(a: ScreenSpan, b: Omit<ScreenSpan, 'text'>): boolean {
  return (
    a.fg === b.fg &&
    a.bg === b.bg &&
    a.bold === b.bold &&
    a.dim === b.dim &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.inverse === b.inverse
  )
}
