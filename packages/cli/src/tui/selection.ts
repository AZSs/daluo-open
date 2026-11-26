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
import { bodyLines, bodyLinesWithWrap, 空对话, 顶部补行, type TuiModel } from './screen.ts'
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

/**
 * 选区对应的可复制文本：逐行切片、去行尾空白、丢掉首尾空行（与终端拖选的手感一致）。
 *
 * **软换行合并**（`U-02` ⑤）：`宽` 给定时，**显示宽正好等于 `宽`** 的行视为「被自动折出来的续行」，
 * 与下一行**直接拼起来**（不插 `\n`）——否则复制一段长段落会得到一堆人肉换行，粘到别处全断在半句。
 *
 * **如实记（这是近似，不是位图）**：CC 在渲染时存了一张 softWrap 位图，能精确区分「折出来的」
 * 与「作者写了个正好满宽的硬换行」。我们这层是「React 树 → ANSI 字符串行」，没有那张位图，
 * 所以用「满宽」当判据——**一行的内容恰好撑满宽度且是硬换行时会被误合并**。这个近似写进
 * `spec/tui.md`，不假装精确；要精确就得先有折行位图（那是阶段 2 渲染层的事）。
 *
 * `不可选` 给定时按行过滤（`U-02` ⑥ `NoSelect` 的等价物）：命中的行**不进复制文本**
 * （工具 spinner、纯装饰块这类「屏上有、但不属于对话内容」的东西）。
 */
export function 选中文本(
  sel: 选区,
  lines: readonly string[],
  宽?: number,
  不可选?: (line: string, row: number) => boolean,
  /**
   * **折行位图**（`U-02` 阶段 2，`spec/tui-render-layer.md`）：`折行图[i] === true` ⇒ 第 i+1 行是
   * 第 i 行折出来的续行。给了就**以它为准**（精确：满宽硬换行不再误合并、英文按词折行的短行也能合并）；
   * 不给才回落到「上一行满宽」的近似（老调用方零回归）。
   */
  折行图?: readonly boolean[],
): string {
  /**
   * **位图长度必须等于行数**（spec 的接线契约）：不等就当作没给、回落满宽近似——
   * 错位的位图会静默拼错（比不合并更坏），而回落只是退化成阶段 1 的行为。
   */
  const 图 = 折行图 !== undefined && 折行图.length === lines.length ? 折行图 : undefined
  const { 起, 止 } = 正规化(sel)
  /** 每段是「这一逻辑行」的若干物理行（软换行合并时多行拼一段）。 */
  const 段s: string[] = []
  /** **上一物理行**是不是「满宽 + 选到行尾」——是的话，当前行是它的续行。 */
  let 上一行续 = false
  for (let row = 起.row; row <= 止.row; row++) {
    const line = lines[row]
    /**
     * **续行链必须按物理相邻重置**（第一轮审查 P1）：跳过的一行（不存在 / 不可选 / 空行 / 零宽）
     * 都意味着「链在这里断了」——否则「满宽行 + 空行 + 下一行」会把空行后面那行拼到前面去。
     */
    if (line === undefined) { 上一行续 = false; continue }
    if (不可选?.(line, row) === true) { 上一行续 = false; continue }
    const 净 = 去Sgr(line)
    const 行宽s = displayWidth(净)
    if (行宽s === 0) { 上一行续 = false; continue }
    const r = 选中区间(sel, row, 行宽s)
    if (r === undefined) { 上一行续 = false; continue }
    /**
     * **合并时剥掉续行的 gutter**（第一轮审查 P1-2）：真实 `bodyLines` 的续行以
     * `CONTINUATION`（两个空格）或卡片续行（`  │ `）开头，直接拼会把它们塞进句子中间。
     * 只在「这一行是续行」时剥，且只剥**行首空白的显示宽**，不动正文。
     */
    const 原文本 = 切片列(line, r.from, r.to).replace(/\s+$/u, '')
    const 文本 = 上一行续 && r.from === 0
      // 续行的 gutter 有两种：纯空白（`CONTINUATION`）与卡片竖线（`  │ `）——都剥掉
      ? 原文本.replace(/^\s+(?:│\s*)?/u, '')
      : 原文本
    /**
     * 续行判据看的是**上一行**：它满宽、且被选到了行尾 ⇒ 当前这一行就是它折出来的续行，直接拼接。
     * （CC 用渲染期存的 softWrap 位图；我们没有那张位图，用「满宽」当近似——见函数头注。）
     *
     * 为什么**不**要求当前行也整行选中：软换行的物理行在语义上是同一行的片段，从段落中间拖到后一行时
     * 也应该是连续的句子（终端原生拖选就是这样）。第一版要求当前行 `from === 0`，凭空多出换行。
     */
    if (上一行续 && 段s.length > 0) 段s[段s.length - 1] += 文本
    else 段s.push(文本)
    上一行续 = 图 === undefined
      ? 宽 !== undefined && 宽 > 0 && 行宽s >= 宽 && r.to >= 行宽s
      : 图[row] === true
  }
  while (段s.length > 0 && 段s[0]!.trim() === '') 段s.shift()
  while (段s.length > 0 && 段s[段s.length - 1]!.trim() === '') 段s.pop()
  return 段s.join('\n')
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


/**
 * **拖到边缘时该不该滚**（`U-02` 纯函数，判据直测）。
 *
 * 方向口径与滚轮一致：**正 = 往上看更早的内容**（`scrollByLines` 的 delta 语义，
 * 见 `mouse.ts` 的 `滚轮行数`：滚轮上 = `+滚轮步长`）。所以「拖到上沿之外」要 `+1`、「下沿之外」要 `-1`。
 *
 * 只认**纵向**越界：鼠标横向跑出消息区（点到了侧栏）不该让内容滚动——第一版用「取不到点」当条件，
 * 把横向越界也算进来了（第一轮审查 P0）。
 *
 * 返回 `undefined` = 不滚。
 */
export function 边缘滚动判定(input: {
  /** 鼠标的终端行号（1 基）。 */
  y: number
  /** 消息区第一行的终端行号（1 基）。 */
  内容顶: number
  /** 消息区可见高度（行）。 */
  height: number
  /** 当前视口第一行对应的**绝对正文行号**。 */
  可见起: number
  /** 正文总行数。 */
  总行数: number
}): { delta: 1 | -1; 边缘行: number } | undefined {
  const 底 = input.内容顶 + Math.max(1, input.height) - 1
  const 末行 = Math.max(0, input.总行数 - 1)
  if (input.y < input.内容顶) {
    // 上沿之外：已经到顶就别再滚（否则一直 +1 只会重置 follow，白忙）
    if (input.可见起 <= 0) return undefined
    /**
     * 焦点行 = **滚完之后**的可见首行（`可见起 - 1`），不是滚之前那一行。
     * 第一版用的是旧值 ⇒ 顶行永远选不上、每滚一次少一行（第一轮审查 P1 的 off-by-one）。
     */
    return { delta: 1, 边缘行: Math.max(0, input.可见起 - 1) }
  }
  if (input.y > 底) {
    // 已到底：可见窗口的最后一行就是正文末行时不再滚
    if (input.可见起 + input.height - 1 >= 末行) return undefined
    // 同理：滚完之后的可见末行 = `可见起 + height`
    return { delta: -1, 边缘行: Math.min(末行, input.可见起 + input.height) }
  }
  return undefined
}

/**
 * **终端行号 → 正文行号**（`U-02` 修：真机试出来的 bug）。
 *
 * 现场：刚开一个会话、回复只有十几行时，拖选**整块可见区域都选不中**——上面的行选到的是别处的字
 * （差一整个「顶部补行数」），下面的行直接落到正文之外（`undefined` ⇒ 什么都不选）。
 * 根因是这里**没减顶部补行**：`chrome.ts` 渲染时减了（`row = 起 + (i - 上补)`），
 * 而取点这条反方向的路没减 —— 两张尺子不一致，短内容会话（最常见的那种）整个错位。
 *
 * 返回 `undefined` = 这个终端行不在正文里（顶部补行区 / 内容之外）。
 */
export function 屏幕行到正文行(input: {
  /** 鼠标的终端行号（1 基）。 */
  y: number
  /** 消息区第一行的终端行号（1 基）。 */
  内容顶: number
  /** 视口第一行对应的**绝对正文行号**。 */
  可见起: number
  /** 顶部补行数（内容比屏幕短时，`bodyRows` 在顶上补的空行——它**不是**正文）。 */
  上补: number
  总行数: number
  /**
   * 消息区高度（行）。**必须给**：不给就分不清「消息区外面」（比如状态栏那一行）。
   *
   * 为什么要有这条下界（第一轮审查 P1-2）：非吸底的长会话里，屏面下方那几行属于**消息区之外**，
   * 但 `可见起 + 视口行` 仍可能落在正文范围内 ⇒ 拖一下就把**看不见的行**复制走了。
   */
  height: number
}): number | undefined {
  const 视口行 = input.y - input.内容顶 - input.上补
  if (视口行 < 0 || 视口行 >= input.height) return undefined
  const row = input.可见起 + 视口行
  if (row < 0 || row >= input.总行数) return undefined
  return row
}

/**
 * **视口取点**（`U-02` 真机 bug 的结构性修复之二）：终端坐标 → 正文坐标，**顶部补行在这里内部算**。
 *
 * 为什么把补行收进来而不是当参数传：这个 bug 的成因正是「调用方少传了一项」（取点没减补行）。
 * 参数一旦可选/可省，下一个人照样会漏；放进函数内部、用与渲染同一个 `顶部补行()`，就漏不掉了。
 *
 * 返回 `undefined` = 这一点不在正文里（顶部补行区 / 消息区之外 / 列越界）。
 */
export function 视口取点(input: {
  x: number
  y: number
  /** 消息区第一行的终端行号（1 基）与左边第一列的终端列号（1 基）。 */
  内容顶: number
  内容左: number
  /** 版心宽（列）。 */
  宽: number
  /** 消息区高度（行）。 */
  height: number
  总行数: number
  /** 视口第一行对应的**绝对正文行号**。 */
  可见起: number
  /** 空对话时顶部只留一口气（见 `顶部补行` 的三支）。 */
  空对话: boolean
}): 点 | undefined {
  const col = input.x - input.内容左
  if (col < 0 || col >= input.宽) return undefined
  const row = 屏幕行到正文行({
    y: input.y,
    内容顶: input.内容顶,
    可见起: input.可见起,
    上补: 顶部补行({ 空对话: input.空对话, height: input.height, 可见行数: Math.min(input.总行数, input.height) }),
    总行数: input.总行数,
    height: input.height,
  })
  return row === undefined ? undefined : { row, col }
}

/** 拖选的状态（纯数据：判据可以直接喂它，不必起 React）。 */
export interface 选态 {
  选区: 选区 | null
  拖动: boolean
  上次点击: { t: number; 点: 点 } | null
  /** 连击计数（1 = 单击，2 = 双击选词，3 = **三击选行**；`U-02` 对齐 CC 的 line 模式）。 */
  连击?: number
  /** 处在**行模式**（三击进来）：拖动时按整行扩，而不是按字符缩回。 */
  行模式?: boolean
  /**
   * **词模式**（双击进来，`U-02` 余项）：拖动时按**词边界**扩/缩，而不是逐字符。
   *
   * 为什么要有：双击选了一个词之后继续拖，用户的意图是「再多选几个词」——
   * 逐字符跟随会让选区在词的中间断开（粘出来半个词），而终端原生与 CC 都是按词扩。
   */
  词模式?: boolean
  /**
   * **锚词区间**（词模式专用）：双击选中的那个词在它那一行上的 `[from, to)`。
   *
   * 为什么不能只用 `选区.锚`：反向拖（往左/往上）时锚必须留在**词的另一端**，
   * 否则选区会从锚词的开头往左算——**把锚词本身切出去**（第一轮审查 P1 实测：
   * 双击 `beta` 往左拖，复制出来是 `alpha ` 而不是 `alpha beta`）。
   */
  词锚?: { row: number; from: number; to: number }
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
  /** 某行的显示宽（三击选行要用；缺省「取行」的净文本宽）。 */
  行宽?: (row: number) => number
  现在: number
}): 鼠标处置 {
  const { 前, 鼠, 点, 取行, 现在 } = input
  const 行宽 = input.行宽 ?? ((row: number): number => displayWidth(去Sgr(取行(row))))
  if (鼠.松开) {
    const 选区 = 前.选区
    /**
     * 零宽（点一下没拖）：锚与焦**同一格**。刻意不用「取文本是不是空」来判断——
     * 那需要把整块正文喂进来，而且「选中一行空白」在终端里也是合法选区。
     */
    const 空 = 选区 === null || (选区.锚.row === 选区.焦.row && 选区.锚.col === 选区.焦.col)
    // 拖完**保留高亮**（这正是「选中」）；只有零宽（点一下没拖）才清掉
    return {
      态: { ...前, 选区: 空 ? null : 选区, 拖动: false, ...(空 ? { 词模式: false, 词锚: undefined, 行模式: false } : {}) },
      ...(空 ? {} : { 复制: 选区 }),
    }
  }
  if ((鼠.按钮 & 32) !== 0) {
    // 拖动：锚不动、焦跟着走
    if (点 === undefined || 前.选区 === null) return { 态: { ...前, 拖动: true } }
    /**
     * **行模式**（三击进入）：拖动按**整行**扩/缩，不回退成字符模式——否则三击后手一抖
     * 就把整行选区缩成一个词（第一轮审查 P1）。
     */
    if (前.行模式 === true) {
      // 锚行固定（三击那一行），焦行跟着鼠标；**方向由焦在锚的上/下决定**，都是整行
      const 锚行 = 前.选区.锚.row
      const 焦行 = 点.row
      return {
        态: {
          ...前,
          选区: 焦行 >= 锚行
            ? { 锚: { row: 锚行, col: 0 }, 焦: { row: 焦行, col: 行宽(焦行) } }
            : { 锚: { row: 锚行, col: 行宽(锚行) }, 焦: { row: 焦行, col: 0 } },
          拖动: true,
        },
      }
    }
    /**
     * **词模式**（双击进入）：拖动按**词边界**扩/缩。规则与双击选词同一个 `词边界`
     * （非空白连续段），所以「双击选中的那个词」与「拖出来的一端」永远对齐。
     */
    if (前.词模式 === true) {
      const 净 = 去Sgr(取行(点.row))
      const 界 = 词边界(净, 点.col)
      /**
       * 拖向**锚词**的哪一侧决定两件事：焦用词的哪一端、**锚留在词的哪一端**。
       * 只动焦会把锚词切出去（P1）——所以锚也跟着换端，保证锚词**始终完整在选区里**。
       */
      const 锚词 = 前.词锚
      const 锚行 = 锚词?.row ?? 前.选区.锚.row
      const 锚前 = 点.row > 锚行 || (点.row === 锚行 && 点.col >= (锚词?.from ?? 前.选区.锚.col))
      const 选区 = 锚前
        ? { 锚: { row: 锚行, col: 锚词?.from ?? 前.选区.锚.col }, 焦: { row: 点.row, col: 界.to } }
        : { 锚: { row: 锚行, col: 锚词?.to ?? 前.选区.锚.col }, 焦: { row: 点.row, col: 界.from } }
      return { 态: { ...前, 选区, 拖动: true } }
    }
    return { 态: { ...前, 选区: { ...前.选区, 焦: 点 }, 拖动: true } }
  }
  if (点 === undefined) {
    // 点在消息区之外：清掉选区（点空白处取消选中，与终端一致）；**模式也一起清**（P2-b）
    return { 态: { ...前, 选区: null, 拖动: false, 词模式: false, 词锚: undefined, 行模式: false } }
  }
  const 上次 = 前.上次点击
  const 同格 = 上次 !== null && 现在 - 上次.t < 400 && 上次.点.row === 点.row && 上次.点.col === 点.col
  // 封顶 3：第四次点击仍是「选行」，不会变成「四击」这种没有意义的语义
  const 连击 = 同格 ? Math.min(3, (前.连击 ?? 1) + 1) : 1
  const 记下 = { 态: { ...前, 上次点击: { t: 现在, 点 }, 连击 } }
  /**
   * **三击选行**（`U-02`，对齐 CC 的 line 模式）：第三次落在同一格 ⇒ 整行（`col 0 → 行宽`）。
   * 双击选词照旧；**连击计数封顶在 3**（再快也不会有「四击选段落」这种语义）。
   */
  if (连击 === 3) {
    const 选区 = { 锚: { row: 点.row, col: 0 }, 焦: { row: 点.row, col: 行宽(点.row) } }
    return { 态: { ...记下.态, 选区, 拖动: false, 行模式: true, 词模式: false, 词锚: undefined }, 复制: 选区 }
  }
  if (连击 === 2) {
    const 界 = 词边界(去Sgr(取行(点.row)), 点.col)
    const 选区 = { 锚: { row: 点.row, col: 界.from }, 焦: { row: 点.row, col: 界.to } }
    return {
      态: { ...记下.态, 选区, 拖动: false, 行模式: false, 词模式: true, 词锚: { row: 点.row, from: 界.from, to: 界.to } },
      复制: 选区,
    }
  }
  // 新的一次按下：起新选区（此时还没拖，零宽；松开时若仍零宽会被清掉）
  return { 态: { ...记下.态, 选区: { 锚: 点, 焦: 点 }, 拖动: false, 行模式: false, 词模式: false, 词锚: undefined } }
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
  /** 「这一行不可选」的谓词（`U-02` ⑥ `NoSelect` 等价物；缺省 = 全都可选）。 */
  不可选行?: (line: string, row: number) => boolean
  /** 写剪贴板（测试注入：判据不该动用户手上的剪贴板）。缺省 `写剪贴板文本`。 */
  写文本?: typeof 写剪贴板文本
,
  滚动?: (delta: number) => void
}): {
  选区: 选区 | null
  处理: (input: string) => boolean
  /** Esc / 点空白处之外显式取消（`app.ts` 的 Esc 分支调它）。 */
  清除: () => void
  /** 键盘扩展（`shift+方向键`）：没有选区就从**当前可见首行行首**起选（`U-02`）。 */
  键盘移动: (移动: 选区移动, 步长?: number) => boolean
} {
  const [态, 设置态] = useState<选态>(初始选态)

  const 全行 = (): string[] => bodyLines(o.model, o.主题, o.宽)
  const 可见起 = (总行: number): number => {
    const maxTop = Math.max(0, 总行 - o.height)
    return o.model.follow ? maxTop : Math.min(Math.max(0, o.model.scrollTop), maxTop)
  }
  const 取点 = (x: number, y: number): 点 | undefined => {
    const 总 = 全行().length
    return 视口取点({
      x, y,
      内容顶: o.内容顶, 内容左: o.内容左, 宽: o.宽, height: o.height,
      总行数: 总, 可见起: 可见起(总), 空对话: 空对话(o.model),
    })
  }

  /** 键盘扩展：锚不动、焦跟着走；没有选区时先起一个（起点 = 可见首行行首）。 */
  const 键盘移动 = (移动: 选区移动, 步长 = 1): boolean => {
    const 行s = 全行()
    if (行s.length === 0) return false
    const 行宽 = (row: number): number => displayWidth(去Sgr(行s[row] ?? ''))
    const 总行数 = 行s.length
    if (态.选区 === null) {
      /**
       * 起选锚点 = **当前可见窗口的首行**（不是正文第 0 行）：用户看到哪就从哪开始选，
       * 从第 0 行起会在长会话里选出一大段他根本没看的字（第一轮审查 P2）。
       */
      设置态({ ...态, 选区: 键盘起选({ 起点: { row: 可见起(总行数), col: 0 }, 移动, 总行数, 行宽 }), 拖动: false })
      return true
    }
    /**
     * **行模式**下键盘扩展同样按整行：三击选了一行，再按 `shift+↓` 应该是两行，
     * 而不是「从行尾往下一个字符」（第一轮审查 P1）。
     */
    if (态.行模式 === true) {
      const 焦行 = Math.min(Math.max(0, 态.选区.焦.row + (移动 === 'up' ? -步长 : 移动 === 'down' ? 步长 : 0)), 总行数 - 1)
      设置态({
        ...态,
        选区: 焦行 >= 态.选区.锚.row
          ? { 锚: { row: 态.选区.锚.row, col: 0 }, 焦: { row: 焦行, col: 行宽(焦行) } }
          : { 锚: { row: 态.选区.锚.row, col: 行宽(态.选区.锚.row) }, 焦: { row: 焦行, col: 0 } },
      })
      return true
    }
    设置态({ ...态, 选区: 移动焦点({ 选区: 态.选区, 移动, 总行数, 行宽 }), 拖动: false })
    return true
  }

  const 处理 = (input: string): boolean => {
    const 鼠 = 解析鼠标(input)
    if (鼠 === undefined) return false
    if ((鼠.按钮 & 64) !== 0) return false // 滚轮归上层（`mouse.ts`）
    if ((鼠.按钮 & 3) !== 0) return true // 中键/右键：吞掉，不引入语义
    const 点 = 取点(鼠.x, 鼠.y)
    /**
     * **拖到边缘自动滚**（`U-02`，对齐 CC 的 drag-to-scroll）：鼠标跑到消息区上/下沿之外、且正在拖动 ⇒
     * 让壳滚一格，并把焦点夹到**边缘那一行**（选区照样在长）。
     *
     * 我们不需要 CC 的「滚出行缓存」：它们的选区存**视口坐标**，滚出去的内容会丢；我们的 `row` 是
     * **绝对正文行号**，滚动只改窗口不改行号 ⇒ 拖过屏底不会丢头（这是本仓模型的一个便宜）。
     */
    if (态.拖动 && 态.选区 !== null && (鼠.按钮 & 32) !== 0 && o.滚动 !== undefined) {
      const 行s = 全行()
      const 判定 = 边缘滚动判定({
        y: 鼠.y, 内容顶: o.内容顶, height: o.height,
        可见起: 可见起(行s.length), 总行数: 行s.length,
      })
      if (判定 !== undefined) {
        o.滚动(判定.delta)
        /**
         * **词模式下贴边滚动也要落词界**（第二轮审查 P2-c）：否则贴边松手时焦停在鼠标列，
         * 与词模式的承诺不符。
         */
        const 新行 = 行s[判定.边缘行] ?? ''
        const 列 = 态.词模式 === true ? (态.选区.焦.col <= 态.选区.锚.col
          ? 词边界(去Sgr(新行), 态.选区.焦.col).from
          : 词边界(去Sgr(新行), 态.选区.焦.col).to) : 态.选区.焦.col
        设置态({ ...态, 选区: { ...态.选区, 焦: { row: 判定.边缘行, col: 列 } } })
        return true
      }
    }
    const 结 = 处置鼠标({
      前: 态,
      鼠,
      点,
      取行: (row) => 全行()[row] ?? '',
      现在: Date.now(),
    })
    设置态(结.态)
    if (结.复制 !== undefined) {
      const 文本 = 选中文本(结.复制, 全行(), o.宽, o.不可选行, bodyLinesWithWrap(o.model, o.主题, o.宽).折了)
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

  return { 选区: 态.选区, 处理, 清除, 键盘移动 }
}

/**
 * **键盘扩展选区**（`U-02`，对齐 CC 的 `moveSelectionFocus`）：`shift+←→↑↓` 与 `PgUp/PgDn` 动**焦**、锚不动。
 *
 * 与鼠标版同一套坐标（`row` = 绝对正文行号、`col` = 显示列），所以两种输入可以混着用：
 * 拖一半再按 shift+→ 继续选，是同一个选区。
 *
 * 边界（如实记）：
 * - `←/→` **跨行折返**（行首再往左 = 上一行行尾），与 CC 一致；
 * - `↑/↓` 在视口边缘**夹住**（不自动滚——自动滚是壳的事，壳拿到「想往下但到底了」再决定滚不滚）。
 */
export type 选区移动 = 'left' | 'right' | 'up' | 'down'

/** 某一行在**正文**里的显示宽度（折行后的一行；缺省 0）。 */
export type 行宽探针 = (row: number) => number

export function 移动焦点(input: {
  选区: 选区
  移动: 选区移动
  总行数: number
  行宽: 行宽探针
}): 选区 {
  const { 选区: sel, 移动, 总行数, 行宽 } = input
  const 焦 = sel.焦
  const 夹行 = (r: number): number => Math.min(Math.max(0, r), Math.max(0, 总行数 - 1))
  if (移动 === 'up') return { ...sel, 焦: { row: 夹行(焦.row - 1), col: 焦.col } }
  if (移动 === 'down') return { ...sel, 焦: { row: 夹行(焦.row + 1), col: 焦.col } }
  const 本行宽 = Math.max(0, 行宽(焦.row))
  if (移动 === 'right') {
    if (焦.col + 1 <= 本行宽) return { ...sel, 焦: { row: 焦.row, col: 焦.col + 1 } }
    // 行尾 ⇒ 下一行行首（下一行不存在就留在原地）
    if (焦.row + 1 >= 总行数) return sel
    return { ...sel, 焦: { row: 焦.row + 1, col: 0 } }
  }
  // left
  if (焦.col - 1 >= 0) return { ...sel, 焦: { row: 焦.row, col: 焦.col - 1 } }
  if (焦.row - 1 < 0) return sel
  return { ...sel, 焦: { row: 焦.row - 1, col: Math.max(0, 行宽(焦.row - 1)) } }
}

/** 键盘起选：没有选区时按 `shift+方向键`，从**当前（0 宽）位置**起一个锚（缺省第一行行首）。 */
export function 键盘起选(input: { 起点: 点; 移动: 选区移动; 总行数: number; 行宽: 行宽探针 }): 选区 {
  const 起: 选区 = { 锚: input.起点, 焦: input.起点 }
  return 移动焦点({ 选区: 起, 移动: input.移动, 总行数: input.总行数, 行宽: input.行宽 })
}
