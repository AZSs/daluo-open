/**
 * **鼠标拖选 + 复制**（2026-11-25，对齐 claudecode 的 TUI 内选中；spec/tui.md 刀94）。
 *
 * 为什么要它：TUI 自己开了鼠标上报（`mouse.ts`）换滚轮，代价是终端原生拖选被程序接管——
 * 用户原话「tui 里的文字不支持选中呀」。claudecode 的做法不是关上报，而是**自己实现选中**
 * （`src/ink/selection.ts`：拖选、双击选词、再写剪贴板）。这一刀补本仓的同一格。
 *
 * **坐标系**（两套，别混）：
 * - `点.row` = **绝对正文行号**（`bodyLines(model)` 的下标，不含滚动窗口、不含钉底补的空行）；
 * - `点.col` = **显示列**（0 基；CJK 宽 2，与鼠标 x 同一把尺子）。
 *
 * 纯函数（选区换算 / 反色 / 取文本 / 词边界）可单测；`use鼠标选中` 只做状态与副作用
 * （剪贴板 + 回执）。渲染侧由 `chrome.bodyRows` 调 `反色列区间` 上反色——与 `Ctrl+F` 的搜索高亮
 * （`highlight-match.ts`）同一套「在可见字符坐标上插 SGR」的手法，理由也相同（见那个文件头）。
 */
import { useState } from 'react'

import { 写剪贴板文本 } from './clipboard.ts'
import { bodyLines, type TuiModel } from './screen.ts'
import { 去Sgr, displayWidth } from './text-width.ts'
import type { Theme } from './theme.ts'

const 反色开 = '\u001b[7m'
const 反色关 = '\u001b[27m'

export interface 点 {
  /** 绝对正文行号（0 基）。 */
  row: number
  /** 显示列（0 基；CJK 宽 2）。 */
  col: number
}

export interface 选区 {
  锚: 点
  焦: 点
}

/** 按阅读顺序给两端（锚/焦谁在前都行）。 */
export function 正规化(sel: 选区): { 起: 点; 止: 点 } {
  const { 锚, 焦 } = sel
  const 反 = 锚.row > 焦.row || (锚.row === 焦.row && 锚.col > 焦.col)
  return 反 ? { 起: 焦, 止: 锚 } : { 起: 锚, 止: 焦 }
}

/**
 * 某一行被选中的**显示列区间** `[from, to)`；不在选区里返回 undefined。
 *
 * `行宽` 用于「中间整行」：中间行从 0 选到行尾，而行尾是**渲染后的显示宽**（不是字符数）。
 */
export function 选中区间(sel: 选区, row: number, 行宽: number): { from: number; to: number } | undefined {
  const { 起, 止 } = 正规化(sel)
  if (row < 起.row || row > 止.row) return undefined
  const from = row === 起.row ? 起.col : 0
  const to = row === 止.row ? 止.col : 行宽
  return to > from ? { from, to } : undefined
}

/** 一行里的一个可见字符：码点 + 显示宽。SGR 整段跳过（原样透出）。 */
function 走一行(line: string, f: (字: string, 起列: number, 宽: number) => void): void {
  let 列 = 0
  for (let i = 0; i < line.length;) {
    if (line[i] === '\u001b') {
      const m = /^\u001b\[[0-9;]*m/u.exec(line.slice(i))
      if (m !== null) {
        f(m[0], -1, 0) // 负列 = SGR（调用方原样输出、不动列号）
        i += m[0].length
        continue
      }
    }
    const 字 = String.fromCodePoint(line.codePointAt(i)!)
    const 宽 = Math.max(0, displayWidth(字))
    f(字, 列, 宽)
    列 += 宽
    i += 字.length
  }
}

/**
 * 给一行上「选中反色」：列区间 `[from, to)`。
 *
 * 与 `highlightMatch` 同款取舍：**在可见字符坐标上插两个序列**，不改文本；区间内遇到 `\u001b[0m`
 * 要把反色补回来（重置是全清）。
 */
export function 反色列区间(line: string, from: number, to: number): string {
  if (to <= from || line === '') return line
  let out = ''
  let 开 = false
  走一行(line, (字, 起列, 宽) => {
    if (起列 < 0) {
      // SGR：原样透出；落在区间内的全重置要补回反色
      out += 字
      if (开 && 字 === '\u001b[0m') out += 反色开
      return
    }
    const 止列 = 起列 + 宽
    if (!开 && 止列 > from && 起列 < to) {
      out += 反色开
      开 = true
    }
    out += 字
    if (开 && 止列 >= to) {
      out += 反色关
      开 = false
    }
  })
  return 开 ? `${out}${反色关}` : out
}

/** 取一行里 `[from, to)` 的**净文本**（去 SGR；越过行宽的部分自然截断）。 */
export function 切片列(line: string, from: number, to: number): string {
  let out = ''
  走一行(去Sgr(line), (字, 起列, 宽) => {
    if (起列 >= 0 && 起列 + 宽 > from && 起列 < to) out += 字
  })
  return out
}

/** 选区对应的可复制文本：逐行切片、去行尾空白、丢掉首尾空行（与终端拖选的手感一致）。 */
export function 选中文本(sel: 选区, lines: readonly string[]): string {
  const { 起, 止 } = 正规化(sel)
  const 行s: string[] = []
  for (let row = 起.row; row <= 止.row; row++) {
    const line = lines[row]
    if (line === undefined) continue
    const r = 选中区间(sel, row, displayWidth(去Sgr(line)))
    if (r === undefined) continue
    const 文本 = 切片列(line, r.from, r.to).replace(/\s+$/u, '')
    行s.push(文本)
  }
  while (行s.length > 0 && 行s[0]!.trim() === '') 行s.shift()
  while (行s.length > 0 && 行s[行s.length - 1]!.trim() === '') 行s.pop()
  return 行s.join('\n')
}

/**
 * 双击选词：给列，返回整词（**非空白连续段**）的列区间——CJK 与拉丁同一口径（中文没有空格分词，
 * 按空白划段是唯一不会选错的机械规则）。
 */
export function 词边界(净行: string, col: number): { from: number; to: number } {
  const 字s: { 字: string; 起: number; 宽: number }[] = []
  let 列 = 0
  for (const 字 of 净行) {
    const 宽 = Math.max(0, displayWidth(字))
    字s.push({ 字, 起: 列, 宽 })
    列 += 宽
  }
  if (字s.length === 0) return { from: col, to: col }
  const 中 = 字s.find((c) => col >= c.起 && col < c.起 + Math.max(1, c.宽)) ?? 字s[字s.length - 1]!
  if (中.字.trim() === '') return { from: 中.起, to: 中.起 + 1 }
  let i = 字s.indexOf(中)
  let j = i
  while (i > 0 && 字s[i - 1]!.字.trim() !== '') i -= 1
  while (j < 字s.length - 1 && 字s[j + 1]!.字.trim() !== '') j += 1
  return { from: 字s[i]!.起, to: 字s[j]!.起 + 字s[j]!.宽 }
}

/** SGR 鼠标事件（`\u001b[<b;x;yM` 按下/移动、`m` 松开）；x/y 是**终端坐标（1 基）**。 */
export interface 鼠标事件 {
  按钮: number
  x: number
  y: number
  松开: boolean
}

export function 解析鼠标(input: string): 鼠标事件 | undefined {
  // `\u001b` 可选：ink 的 `use-input.js` 会把开头的 ESC 切掉（把孤立 ESC 当「按了 Esc」），
  // 到手是 `[<0;6;6M`（与 `mouse.ts` 的 `滚轮行数` 同一条实测口径，见那里的注释）。
  const m = /(?:\u001b)?\[<(\d+);(\d+);(\d+)([Mm])/u.exec(input)
  if (m === null) return undefined
  return { 按钮: Number(m[1]), x: Number(m[2]), y: Number(m[3]), 松开: m[4] === 'm' }
}

/**
 * 复制结果 → **要不要在消息区说一句**（用户口径 2026-11-26：「这种不该有的文字不需要有」）。
 *
 * 成功 ⇒ `undefined`（**静默**：屏上不多一行，用户要的是看得见的选中，不是通知）；
 * 失败 ⇒ 一句可读的原因（「以为复制了其实没有」比噪声更糟，这一句值得留）。
 */
export function 复制回执(结果: { ok: boolean; error?: string }): string | undefined {
  if (结果.ok) return undefined
  return `复制失败：${结果.error ?? '未知原因'}`
}

/** 拖选的状态（纯数据：判据可以直接喂它，不必起 React）。 */
export interface 选态 {
  选区: 选区 | null
  拖动: boolean
  上次点击: { t: number; 点: 点 } | null
}

export function 初始选态(): 选态 {
  return { 选区: null, 拖动: false, 上次点击: null }
}

/**
 * 一次鼠标事件的处置结果。
 *
 * **`复制` 只表示「该把这段写进剪贴板」，与「屏上要不要说一句」无关**——用户口径（2026-11-26）：
 * 「这种不该有的文字不需要有……我想的是选中，而不是复制」。所以成功复制**一律静默**，
 * 只有失败才值得说一句（那不是噪声，是「你以为复制了其实没有」）。
 */
export interface 鼠标处置 {
  态: 选态
  /** 要写剪贴板的选区（松开 / 双击选词）。 */
  复制?: 选区
}

/**
 * **纯状态机**：鼠标事件 → 新状态（+ 该复制什么）。
 *
 * 与上一版的三处不同（都是用户实机反馈）：
 * 1. **松开之后选区留着**——上一版松开即 `null`，于是拖选在屏上**从没出现过高亮**（只有一条回执）；
 * 2. **不再产生回执**（成功复制是静默的）；
 * 3. **点一下（零宽）不算选区**：`单击` 只把旧选区清掉，不会覆盖剪贴板。
 *
 * `取行(row)` 给双击选词用（`bodyLines` 的同一份文本）；`现在` 注入时钟便于判据。
 */
export function 处置鼠标(input: {
  前: 选态
  鼠: 鼠标事件
  /** 已换算好的正文坐标；`undefined` = 点在消息区之外。 */
  点: 点 | undefined
  取行: (row: number) => string
  现在: number
}): 鼠标处置 {
  const { 前, 鼠, 点, 取行, 现在 } = input
  if (鼠.松开) {
    const 选区 = 前.选区
    /**
     * 零宽（点一下没拖）：锚与焦**同一格**。刻意不用「取文本是不是空」来判断——
     * 那需要把整块正文喂进来，而且「选中一行空白」在终端里也是合法选区。
     */
    const 空 = 选区 === null || (选区.锚.row === 选区.焦.row && 选区.锚.col === 选区.焦.col)
    // 拖完**保留高亮**（这正是「选中」）；只有零宽（点一下没拖）才清掉
    return { 态: { ...前, 选区: 空 ? null : 选区, 拖动: false }, ...(空 ? {} : { 复制: 选区 }) }
  }
  if ((鼠.按钮 & 32) !== 0) {
    // 拖动：锚不动、焦跟着走
    if (点 === undefined || 前.选区 === null) return { 态: { ...前, 拖动: true } }
    return { 态: { ...前, 选区: { ...前.选区, 焦: 点 }, 拖动: true } }
  }
  if (点 === undefined) {
    // 点在消息区之外：清掉选区（点空白处取消选中，与终端一致）
    return { 态: { ...前, 选区: null, 拖动: false } }
  }
  const 上次 = 前.上次点击
  const 双击 = 上次 !== null && 现在 - 上次.t < 400 && 上次.点.row === 点.row && 上次.点.col === 点.col
  const 记下 = { 态: { ...前, 上次点击: { t: 现在, 点 } } }
  if (双击) {
    const 界 = 词边界(去Sgr(取行(点.row)), 点.col)
    const 选区 = { 锚: { row: 点.row, col: 界.from }, 焦: { row: 点.row, col: 界.to } }
    return { 态: { ...记下.态, 选区, 拖动: false }, 复制: 选区 }
  }
  // 新的一次按下：起新选区（此时还没拖，零宽；松开时若仍零宽会被清掉）
  return { 态: { ...记下.态, 选区: { 锚: 点, 焦: 点 }, 拖动: false } }
}

/**
 * **鼠标左键 → 选区 → 写剪贴板**的 hook：只持状态与副作用，判定全在 `处置鼠标` 里。
 *
 * `内容顶`/`内容左` 是消息区在终端里的**1 基**起点（表头 1 行 + 分隔线 1 行 ⇒ 顶 = 3、
 * `PAGE_MARGIN` = 2 ⇒ 左 = 3）；`高` = 消息区行数（`bodyHeight` 的产物）。
 * 滚动位置由 `model.follow`/`model.scrollTop` 现算——**每次事件都现算**，不在 hook 里缓存
 * （缓存会在「拖选中途滚一下」时把行号对错）。
 */
export function use鼠标选中(o: {
  model: TuiModel
  height: number
  宽: number
  主题: Theme
  内容顶: number
  内容左: number
  /** **只在失败时**用（成功复制静默；用户口径：屏上不该有「已复制 N 字」这种行）。 */
  回执: (line: string) => void
  /** 写剪贴板（测试注入：判据不该动用户手上的剪贴板）。缺省 `写剪贴板文本`。 */
  写文本?: typeof 写剪贴板文本
}): {
  选区: 选区 | null
  处理: (input: string) => boolean
  /** Esc / 点空白处之外显式取消（`app.ts` 的 Esc 分支调它）。 */
  清除: () => void
} {
  const [态, 设置态] = useState<选态>(初始选态)

  const 全行 = (): string[] => bodyLines(o.model, o.主题, o.宽)
  const 可见起 = (总行: number): number => {
    const maxTop = Math.max(0, 总行 - o.height)
    return o.model.follow ? maxTop : Math.min(Math.max(0, o.model.scrollTop), maxTop)
  }
  const 取点 = (x: number, y: number): 点 | undefined => {
    const 总 = 全行().length
    const row = 可见起(总) + (y - o.内容顶)
    const col = x - o.内容左
    if (row < 0 || row >= 总 || col < 0 || col >= o.宽) return undefined
    return { row, col }
  }

  const 处理 = (input: string): boolean => {
    const 鼠 = 解析鼠标(input)
    if (鼠 === undefined) return false
    if ((鼠.按钮 & 64) !== 0) return false // 滚轮归上层（`mouse.ts`）
    if ((鼠.按钮 & 3) !== 0) return true // 中键/右键：吞掉，不引入语义
    const 结 = 处置鼠标({
      前: 态,
      鼠,
      点: 取点(鼠.x, 鼠.y),
      取行: (row) => 全行()[row] ?? '',
      现在: Date.now(),
    })
    设置态(结.态)
    if (结.复制 !== undefined) {
      const 文本 = 选中文本(结.复制, 全行())
      if (文本.trim() !== '') {
        // **成功静默**（用户口径）；失败才回执——「以为复制了其实没有」比噪声更糟
        void (o.写文本 ?? 写剪贴板文本)(文本).then((r) => {
          const 说 = 复制回执(r)
          if (说 !== undefined) o.回执(说) // **成功时什么也不说**
        })
      }
    }
    return true
  }

  const 清除 = (): void => 设置态(初始选态())

  return { 选区: 态.选区, 处理, 清除 }
}
