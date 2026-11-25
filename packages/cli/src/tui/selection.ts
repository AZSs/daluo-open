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
import { useRef, useState } from 'react'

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
 * 拼一份「鼠标左键 → 选区 → 复制」的状态机（hook 只持状态，判定全在纯函数里）。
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
  回执: (line: string) => void
  /** 写剪贴板（测试注入：判据不该动用户手上的剪贴板）。缺省 `写剪贴板文本`。 */
  写文本?: typeof 写剪贴板文本
}): { 选区: 选区 | null; 处理: (input: string) => boolean } {
  const [选区, 设置选区] = useState<选区 | null>(null)
  const 上次点击 = useRef<{ t: number; 点: 点 } | null>(null)
  const 拖动 = useRef(false)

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
  const 复制 = (sel: 选区): void => {
    const 文本 = 选中文本(sel, 全行())
    if (文本.trim() === '') return
    void (o.写文本 ?? 写剪贴板文本)(文本).then((r) => {
      o.回执(r.ok ? `已复制 ${String([...文本].length)} 字（${r.工具}）` : `复制失败：${r.error}`)
    })
  }

  const 处理 = (input: string): boolean => {
    const 鼠 = 解析鼠标(input)
    if (鼠 === undefined) return false
    if ((鼠.按钮 & 64) !== 0) return false // 滚轮归上层（`mouse.ts`）
    if ((鼠.按钮 & 3) !== 0) return true // 中键/右键：吞掉，不引入语义
    const 点 = 取点(鼠.x, 鼠.y)
    if (鼠.松开) {
      if (点 !== undefined && 选区 !== null && 拖动.current) 复制(选区)
      设置选区(null)
      拖动.current = false
      return true
    }
    if ((鼠.按钮 & 32) !== 0) {
      // 拖动：锚不动、焦跟着走
      if (点 !== undefined) {
        设置选区((s) => (s === null ? null : { ...s, 焦: 点 }))
        拖动.current = true
      }
      return true
    }
    // 按下：双击（同格、400ms 内）选整词并直接复制；否则起新选区
    const now = Date.now()
    const 上次 = 上次点击.current
    上次点击.current = { t: now, 点: 点 ?? { row: -1, col: -1 } }
    if (点 === undefined) return true
    const 双击 = 上次 !== null && now - 上次.t < 400 && 上次.点.row === 点.row && 上次.点.col === 点.col
    if (双击) {
      const line = 全行()[点.row] ?? ''
      const 界 = 词边界(去Sgr(line), 点.col)
      const sel = { 锚: { row: 点.row, col: 界.from }, 焦: { row: 点.row, col: 界.to } }
      设置选区(null)
      复制(sel)
      拖动.current = false
      return true
    }
    设置选区({ 锚: 点, 焦: 点 })
    拖动.current = false
    return true
  }

  return { 选区, 处理 }
}
