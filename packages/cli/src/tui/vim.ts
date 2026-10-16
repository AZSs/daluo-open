/**
 * vim 按键模式（spec/tui.md 刀24）：输入区的**普通/插入两态** + 一套命令状态机。
 *
 * 为什么单独一支：`app.ts` 是「接线 + 键位」那个文件（贴着源码预算红线），而这一段的形状只取决于
 * **自己那几样**（模式、挂起的命令、寄存器、光标）——与对话、面板、日志一概无关。键位归属也一样：
 * vim 只管**非 Ctrl 的普通字符**，其余（`Ctrl+C` / `Ctrl+U/K/W` / `Ctrl+R` 搜索 / `PgUp` / 换行）原样交回壳。
 *
 * **三条与同类对齐、也值得抄下来的东西**（`claudecode` `vim/{types,transitions,operators}.ts`、
 * `codex` `keymap.rs:186-262`、`dsh-TUI` `/vim`）：
 * ① **状态是一个显式的联合**（idle / count / operator / operatorCount / operatorTextObj / operatorFind /
 *    find / g / operatorG / replace）：每个状态「在等什么输入」写在类型里，`switch` 也就穷尽了——
 *    以后加一个动作时漏接某个状态，类型检查会当场指出，而不是变成「某些情况下按键没反应」。
 * ② **动作返回的是「排他端点列」**（可以等于行长），**落光标时才夹**：`d$` 要删到行尾、`dw` 在最后一个词上
 *    也要删到行尾——端点若提前夹进 `[0, len-1]`，这两条都办不到。
 * ③ **插入态的那一轮打字压成一帧撤销**（`squashUndo`）：vim 里 `i`+打字+Esc 之后一次 `u` 回到起点，而我们的
 *    编辑器是**每个按键一帧**（刀8 的撤销栈）——不并帧的话要按十几次 `u`。
 *
 * **有意没有做的**（写在这里，免得被当成漏掉）：可视模式（`v`/`V`/`Ctrl+V`）、命名寄存器（`"a`）、宏（`q`）、
 * `:` 命令行（本壳是 `/`）、`/` 文字搜索、`%` 括号跳转、跳转表（`Ctrl+O`/`Ctrl+I`、``` `` ```）、`zz` 之类视图命令、
 * 缩进（`>>`/`<<`：输入区不认语言，两个空格未必是它要的）。**跨行只做行级**（`dj`/`dk`/`dG`/`dgg` 整行处理），
 * 行内动作一律**不跨行**（`dw` 在行尾就停在行尾，不把下一行并上来——并行的活儿归 `J`）。
 */
import type { Key } from 'ink'
import { applyEdit, squashUndo, undo as 编辑器撤销, type EditorState } from './editor.ts'

// ────────────────────────────────── 类型与状态 ──────────────────────────────────

export type VimMode = 'insert' | 'normal'
export type Operator = 'delete' | 'change' | 'yank'
export type FindType = 'f' | 'F' | 't' | 'T'
export type Scope = 'inner' | 'around'

/** 普通态**正在等什么**。`idle` = 等一个新命令。 */
export type CommandState =
  | { type: 'idle' }
  | { type: 'count'; digits: string }
  | { type: 'operator'; op: Operator; count: number }
  | { type: 'operatorCount'; op: Operator; count: number; digits: string }
  | { type: 'operatorFind'; op: Operator; count: number; find: FindType }
  | { type: 'operatorTextObj'; op: Operator; count: number; scope: Scope }
  | { type: 'find'; find: FindType; count: number }
  | { type: 'g'; count: number }
  | { type: 'operatorG'; op: Operator; count: number }
  | { type: 'replace'; count: number }

/** 一次改动的**记录**（`.` 重复用）。只记「怎么改」，重放时按当时的文本重算。 */
export type RecordedChange =
  | { type: 'insert'; text: string }
  | { type: 'operator'; op: Operator; motion: string; count: number }
  | { type: 'operatorFind'; op: Operator; find: FindType; char: string; count: number }
  | { type: 'operatorTextObj'; op: Operator; obj: string; scope: Scope; count: number }
  | { type: 'lineOp'; op: Operator; count: number }
  | { type: 'x'; count: number }
  | { type: 'replace'; char: string; count: number }
  | { type: 'toggleCase'; count: number }
  | { type: 'openLine'; direction: 'above' | 'below' }
  | { type: 'join'; count: number }

/** 一次 `vimKey` 的全部可变量。**寄存器与最近一次查找都在这里**（它们跨命令活着，是 vim 的「记忆」）。 */
export interface VimState {
  mode: VimMode
  command: CommandState
  /** 插入态里打进去的字符（点重复用；退格/删除会去掉末尾一个）。 */
  inserted: string
  /** 进入插入态时的撤销栈深度（离开时把这一段并成一帧，见文件头③）。 */
  insertFrom: number
  /** 寄存器正文（`x`/`dd`/`yy`/`dw` 存，`p`/`P` 取）。 */
  register: string
  /** 寄存器是不是**整行**的：粘贴时决定「插成新行」还是「插在光标处」。 */
  linewise: boolean
  lastFind: { type: FindType; char: string } | null
  lastChange: RecordedChange | null
}

export function emptyVim(): VimState {
  return {
    mode: 'insert', command: IDLE, inserted: '', insertFrom: 0,
    register: '', linewise: false, lastFind: null, lastChange: null,
  }
}

const IDLE: CommandState = { type: 'idle' }

/** 状态栏那句模式字样（vim 自己的写法：底部一行 `-- INSERT --`）。状态栏与回执**共用这一份**。 */
export function vim模式字样(mode: VimMode): string {
  return mode === 'normal' ? '-- 普通 --' : '-- 插入 --'
}

/** 回插入态（`/vim` 开起来先落在这里；提交之后也回这里——见 `app.ts` 的两处注释）。 */
export function 回到插入(v: VimState): VimState {
  return { ...v, mode: 'insert', command: IDLE, inserted: '', insertFrom: 0 }
}

/** 回普通态（关掉 vim 或 `Esc` 的落点；光标交给下面 `vimKey` 里的夹取）。 */
export function 回到普通(v: VimState): VimState {
  return { ...v, mode: 'normal', command: IDLE, inserted: '' }
}

// ────────────────────────────────── 位置与行 ──────────────────────────────────

function 当前行(e: EditorState): string {
  return e.lines[e.row] ?? ''
}

/**
 * 普通态的光标落点：vim 的光标**坐在字符上**（列 ∈ `[0, len-1]`），而插入态可以停在行尾之后
 * （那正是「往哪插」）。每次从插入态回来、或每次动作之后过一遍这里。
 */
function 夹光标(e: EditorState): EditorState {
  const row = Math.min(Math.max(0, e.row), e.lines.length - 1)
  const line = e.lines[row] ?? ''
  const col = Math.min(Math.max(0, e.col), Math.max(0, line.length - 1))
  return { ...e, row, col }
}

/** 首个非空白列（`^` 与 `I` 用）。 */
function 行首非空白(line: string): number {
  const m = /^\s*/.exec(line)
  return (m?.[0] ?? '').length
}

function 是空白(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch)
}

function 是词字(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}_]/u.test(ch)
}

/** 字符分类：空白 0 / 词 1 / 其他 2。**大词（WORD）模式下不分词字与标点**（`W`/`B`/`E` 用）。 */
function 类Of(ch: string | undefined, 大词: boolean): number {
  if (是空白(ch)) return 0
  if (大词) return ch === undefined ? 0 : 1
  return 是词字(ch) ? 1 : 2
}

// ────────────────────────────────── 动作（行内） ──────────────────────────────────

/** 行内动作的键（`j`/`k`/`G`/`gg` 是**行级**，在 `移动行` 里）。 */
const 行内动作键 = new Set(['h', 'l', '0', '^', '$', 'w', 'b', 'e', 'W', 'B', 'E'])

function 下一个词首(line: string, col: number, 大词: boolean): number {
  let i = col
  if (i >= line.length) return line.length
  const 类 = 类Of(line[i], 大词)
  if (类 !== 0) while (i < line.length && 类Of(line[i], 大词) === 类) i++
  while (i < line.length && 类Of(line[i], 大词) === 0) i++
  return i
}

function 上一个词首(line: string, col: number, 大词: boolean): number {
  let i = col - 1
  if (i < 0) return 0
  while (i >= 0 && 类Of(line[i], 大词) === 0) i--
  const 类 = 类Of(line[i], 大词)
  while (i >= 0 && 类Of(line[i], 大词) === 类) i--
  return i + 1
}

/** 词尾**排他端点**（含光标下那个字符）：`de` 靠它把当前词整个吃掉。 */
function 词尾(line: string, col: number, 大词: boolean): number {
  let i = col + 1
  while (i < line.length && 类Of(line[i], 大词) === 0) i++
  if (i >= line.length) return line.length
  const 类 = 类Of(line[i], 大词)
  while (i + 1 < line.length && 类Of(line[i + 1], 大词) === 类) i++
  return i + 1
}

function 一步(line: string, col: number, m: string): number {
  switch (m) {
    case 'h': return Math.max(0, col - 1)
    case 'l': return Math.min(line.length, col + 1)
    case '0': return 0
    case '^': return 行首非空白(line)
    case '$': return line.length
    case 'w': return 下一个词首(line, col, false)
    case 'W': return 下一个词首(line, col, true)
    case 'b': return 上一个词首(line, col, false)
    case 'B': return 上一个词首(line, col, true)
    case 'e': return 词尾(line, col, false)
    case 'E': return 词尾(line, col, true)
    default: return col
  }
}

/** `e`/`E` 是**含端**动作：它们的端点比「光标该落的那个字符」多一格（见下面 `落点`）。 */
function 含端动作(m: string): boolean {
  return m === 'e' || m === 'E'
}

/**
 * 把动作的**排他端点**换成**光标落点**：`e`/`E` 退一格（端点含光标下那个字符），其余原样，
 * 最后一律夹进 `[0, 行长-1]`（vim 的光标坐在字符上）。
 * 为什么两件事要分开：`de` 需要端点（好把词尾那个字符一起吃进去），`e` 需要落点——同一个数不能既当端点又当落点。
 */
function 落点(line: string, 端点: number, m: string): number {
  const 到 = 含端动作(m) ? 端点 - 1 : 端点
  return Math.min(Math.max(0, 到), Math.max(0, line.length - 1))
}

/** 行内动作走 `count` 步；步不动了就停（不硬走完——`w` 到行尾再走还是行尾）。 */
function 行内动作(line: string, col: number, m: string, count: number): number {
  let c = col
  for (let i = 0; i < Math.max(1, count); i++) {
    const 下一个 = 一步(line, c, m)
    if (下一个 === c) break
    c = 下一个
  }
  return c
}

// ────────────────────────────────── 文本对象 ──────────────────────────────────

const 括号对: Record<string, string> = { '(': ')', ')': ')', 'b': ')', '[': ']', ']': ']', '{': '}', '}': '}', 'B': '}', '<': '>', '>': '>' }

/** 引号：把行内该字符两两配对（1-2、3-4…），取光标所在（或右侧最近）的那一对。 */
function 引号区间(line: string, col: number, q: string): [number, number] | null {
  const 位: number[] = []
  for (let i = 0; i < line.length; i++) if (line[i] === q) 位.push(i)
  for (let i = 0; i + 1 < 位.length; i += 2) {
    const 开 = 位[i] ?? 0
    const 闭 = 位[i + 1] ?? 0
    if (col <= 闭) return [开, 闭]
  }
  return null
}

/** 括号：从光标往左找最近的同类开括号，再往后**数嵌套**取配对的闭括号（光标要落在这一对之内）。 */
function 括号区间(line: string, col: number, 键: string): [number, number] | null {
  const 开 = 键 === ')' || 键 === 'b' ? '(' : 键 === ']' ? '[' : 键 === '}' || 键 === 'B' ? '{' : 键 === '>' ? '<' : 键
  const 闭 = 括号对[开] ?? ')'
  for (let i = col; i >= 0; i--) {
    if (line[i] !== 开) continue
    let 深 = 0
    for (let j = i; j < line.length; j++) {
      if (line[j] === 开) 深++
      else if (line[j] === 闭) {
        深--
        if (深 === 0) { if (j >= col) return [i, j]; break }
      }
    }
  }
  return null
}

/**
 * 光标所在（或右侧最近）的那个词的区间。**两头都要伸**：光标停在词中间时（`foo|bar`），
 * `iw` 取的是**整个词**——只从光标起往后走会切出半个词。
 */
function 词区间(line: string, col: number, 大词: boolean): [number, number] | null {
  let i = col
  while (i < line.length && 类Of(line[i], 大词) === 0) i++
  if (i >= line.length) return null
  const 类 = 类Of(line[i], 大词)
  let from = i
  while (from > 0 && 类Of(line[from - 1], 大词) === 类) from--
  while (i < line.length && 类Of(line[i], 大词) === 类) i++
  return [from, i]
}

/**
 * 文本对象的区间（排他端点）。**只在当前行内找**（有意：跨行配对要重写一套「文档坐标」，
 * 而输入区草稿里真正的跨行结构极少；行内找不到就什么都不做，不猜）。
 * `inner` = 不含包裹符/前后空白；`around` = 连包裹符一起，词类还带上尾随空白（行尾则带前导空白）。
 */
export function 文本对象(line: string, col: number, obj: string, scope: Scope): [number, number] | null {
  if (obj === 'w' || obj === 'W') {
    const 大词 = obj === 'W'
    const 区 = 词区间(line, col, 大词)
    if (区 === null) return null
    if (scope === 'inner') return 区
    let 止 = 区[1]
    while (止 < line.length && 类Of(line[止], 大词) === 0) 止++  // 尾随空白
    if (止 === 区[1]) {                                        // 行尾没有尾随空白 ⇒ 带上前导空白
      let 起 = 区[0]
      while (起 > 0 && 类Of(line[起 - 1], 大词) === 0) 起--
      return [起, 区[1]]
    }
    return [区[0], 止]
  }
  const 配对 = obj === '"' || obj === "'" || obj === '`' ? 引号区间(line, col, obj) : 括号区间(line, col, obj)
  if (配对 === null) return null
  return scope === 'inner' ? [配对[0] + 1, 配对[1]] : [配对[0], 配对[1] + 1]
}

// ────────────────────────────────── 查找（f/F/t/T） ──────────────────────────────────

/** 落在哪一列（`t`/`T` 停在目标**前一格**）；找不到返回 `null`。 */
function 查找(line: string, col: number, find: FindType, char: string, count: number): number | null {
  const 正向 = find === 'f' || find === 't'
  let i = col
  for (let n = 0; n < Math.max(1, count); n++) {
    const j = 正向 ? line.indexOf(char, i + 1) : line.lastIndexOf(char, i - 1)
    if (j < 0) return null
    i = j
  }
  if (find === 't') return i - 1 >= 0 ? i - 1 : null
  if (find === 'T') return i + 1 < line.length ? i + 1 : null
  return i
}

// ────────────────────────────────── 编辑算子 ──────────────────────────────────

/** 算子/动作的结果：**编辑面 + 状态**（不含「收没收到这一键」——那是 `vimKey` 的事）。 */
interface 落 { vim: VimState; editor: EditorState }

/** 什么都不做的落点（吞键，不改任何东西；挂起的命令一律回 idle）。 */
function 空操作(v: VimState, e: EditorState): 落 {
  return { vim: { ...v, command: IDLE }, editor: e }
}

/** 落一次改动：记账（`.` 重复）+ 光标回普通态的合法位置 + 挂起命令清零。 */
function 改(v: VimState, e: EditorState, 记: RecordedChange | null): 落 {
  return {
    vim: { ...v, command: IDLE, lastChange: 记 ?? v.lastChange },
    editor: 夹光标(e),
  }
}

/** 行内改动：[from, to) 换个新正文；顺带把取出的原文放进寄存器。 */
function 换片段(e: EditorState, from: number, to: number, 换成: string): EditorState {
  const line = 当前行(e)
  const lines = [...e.lines]
  lines[e.row] = line.slice(0, from) + 换成 + line.slice(to)
  return applyEdit(e, { lines, row: e.row, col: from })
}

/** 行级改动：把 [start, end] 这几行换成 `换成` 那几行。 */
function 换行段(e: EditorState, start: number, end: number, 换成: readonly string[], 落行: number): EditorState {
  const lines = [...e.lines.slice(0, start), ...换成, ...e.lines.slice(end + 1)]
  const 行 = Math.min(Math.max(0, 落行), lines.length - 1)
  return applyEdit(e, { lines: lines.length > 0 ? lines : [''], row: 行, col: 0 })
}

/** 行内算子（`dw`/`dfx`/`diw`/`d$` 都走这里）：`[from, to)` 是排他区间。 */
function 施加行内算子(v: VimState, e: EditorState, op: Operator, from: number, to: number, 记: RecordedChange): 落 {
  if (to <= from) return 空操作(v, e)
  const 取出 = 当前行(e).slice(from, to)
  const 带寄存器 = { register: 取出, linewise: false }
  if (op === 'yank') {
    return { vim: { ...v, command: IDLE, ...带寄存器, lastChange: 记 }, editor: 夹光标({ ...e, col: from }) }
  }
  const 编 = 换片段(e, from, to, '')
  if (op === 'change') return 进插入({ ...v, command: IDLE, ...带寄存器, lastChange: 记 }, 编, e.past.length)
  return { vim: { ...v, command: IDLE, ...带寄存器, lastChange: 记 }, editor: 夹光标(编) }
}

/** 行级算子（`dd`/`cc`/`yy`/`dj`/`dG`）：`[start, end]` 是**行号**区间（含两端）。 */
function 施加行算子(v: VimState, e: EditorState, op: Operator, start: number, end: number, 记: RecordedChange): 落 {
  const 行 = e.lines.slice(start, end + 1)
  const 带寄存器 = { register: 行.join('\n'), linewise: true }
  if (op === 'yank') {
    return { vim: { ...v, command: IDLE, ...带寄存器, lastChange: 记 }, editor: { ...e, col: 行首非空白(当前行(e)) } }
  }
  const 剩 = [...e.lines.slice(0, start), ...e.lines.slice(end + 1)]
  const 落行 = Math.min(start, Math.max(0, 剩.length - 1))
  const 编 = 换行段(e, start, end, op === 'change' ? [''] : [], op === 'change' ? start : 落行)
  const 摆好: EditorState = { ...编, col: 行首非空白(编.lines[编.row] ?? '') }
  if (op === 'change') return 进插入({ ...v, command: IDLE, ...带寄存器, lastChange: 记 }, 摆好, e.past.length)
  return { vim: { ...v, command: IDLE, ...带寄存器, lastChange: 记 }, editor: 摆好 }
}

/** 进插入态。`since` 缺省 = 现在的栈深；由调用方给「这一轮编辑的起点」时，一次 `u` 才能整个退掉。 */
function 进插入(v: VimState, e: EditorState, since?: number): 落 {
  return {
    vim: { ...v, mode: 'insert', command: IDLE, inserted: '', insertFrom: since ?? e.past.length },
    editor: e,
  }
}

/** 离开插入态：并撤销帧 + 记下这一轮打的字（`.` 重复） + 光标左移一列（vim 的老规矩）。 */
function 离开插入(v: VimState, e: EditorState): 落 {
  let 编 = squashUndo(e, v.insertFrom)
  if (编.col > 0) 编 = { ...编, col: 编.col - 1 }
  return {
    vim: {
      ...v, mode: 'normal', command: IDLE, insertFrom: 0,
      inserted: '',
      lastChange: v.inserted ? { type: 'insert', text: v.inserted } : v.lastChange,
    },
    editor: 夹光标(编),
  }
}

/** 开一行（`o`/`O`）并进插入态；`since` 取**开行之前**的栈深 ⇒ 一次 `u` 连开行带打字一起退。 */
function 开行(v: VimState, e: EditorState, direction: 'above' | 'below'): 落 {
  const at = direction === 'below' ? e.row + 1 : e.row
  const 编 = 换行段(e, at, at - 1, [''], at)
  return 进插入({ ...v, lastChange: { type: 'openLine', direction } }, 编, e.past.length)
}

// ────────────────────────────────── 普通态：命令分派 ──────────────────────────────────

function 算子Of(k: string): Operator {
  return k === 'c' ? 'change' : k === 'y' ? 'yank' : 'delete'
}

/** 移动光标（行内动作）。 */
function 移动(v: VimState, e: EditorState, m: string, count: number): 落 {
  const line = 当前行(e)
  const 端 = 行内动作(line, e.col, m, count)
  return { vim: { ...v, command: IDLE }, editor: { ...e, col: 落点(line, 端, m) } }
}

/** 移动光标（行级：`j`/`k`/`G`/`gg`）。`G`/`gg` 带 count 时按**行号**去（vim 的 `5G`）。 */
function 移动行(v: VimState, e: EditorState, m: 'j' | 'k' | 'G' | 'gg', count: number): 落 {
  const 末 = e.lines.length - 1
  let row = e.row
  if (m === 'j') row = Math.min(末, e.row + count)
  else if (m === 'k') row = Math.max(0, e.row - count)
  else if (m === 'G') row = count > 1 ? Math.min(末, count - 1) : 末
  else row = count > 1 ? Math.min(末, count - 1) : 0
  const line = e.lines[row] ?? ''
  const col = m === 'G' || m === 'gg' ? 行首非空白(line) : Math.min(e.col, Math.max(0, line.length - 1))
  return { vim: { ...v, command: IDLE }, editor: { ...e, row, col } }
}

function 删字符(v: VimState, e: EditorState, count: number): 落 {
  const line = 当前行(e)
  const to = Math.min(line.length, e.col + count)
  if (to <= e.col) return 空操作(v, e)
  const 取出 = line.slice(e.col, to)
  return {
    vim: { ...v, command: IDLE, register: 取出, linewise: false, lastChange: { type: 'x', count } },
    editor: 夹光标(换片段(e, e.col, to, '')),
  }
}

function 替换字符(v: VimState, e: EditorState, char: string, count: number): 落 {
  const line = 当前行(e)
  const to = Math.min(line.length, e.col + count)
  if (char === '' || to <= e.col) return 空操作(v, e)
  return 改(v, 换片段(e, e.col, to, char.repeat(to - e.col)), { type: 'replace', char, count })
}

function 翻转大小写(v: VimState, e: EditorState, count: number): 落 {
  const line = 当前行(e)
  let 止 = e.col
  while (止 < line.length && 止 < e.col + count) 止++
  if (止 <= e.col) return 空操作(v, e)
  const 段 = line.slice(e.col, 止)
  const 翻转 = [...段].map((ch) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase())).join('')
  const 编 = { ...换片段(e, e.col, 止, 翻转), col: 止 - 1 }
  return 改(v, 编, { type: 'toggleCase', count })
}

function 并行(v: VimState, e: EditorState, count: number): 落 {
  if (e.row >= e.lines.length - 1) return 空操作(v, e)
  const 头 = 当前行(e)
  const 原长 = 头.length
  let 并 = 头
  let 吃 = 0
  for (let i = 1; i <= count && e.row + i < e.lines.length; i++) {
    const 下 = (e.lines[e.row + i] ?? '').trimStart()
    吃 = i
    if (下.length === 0) continue
    if (并.length > 0 && !并.endsWith(' ')) 并 += ' '
    并 += 下
  }
  const 编 = 换行段(e, e.row, e.row + 吃, [并], e.row)
  return 改(v, { ...编, col: Math.min(原长, Math.max(0, 并.length - 1)) }, { type: 'join', count })
}

function 粘贴(v: VimState, e: EditorState, after: boolean, count: number): 落 {
  if (v.register === '') return 空操作(v, e)
  if (v.linewise) {
    const at = after ? e.row + 1 : e.row
    const 片 = Array.from({ length: count }, () => v.register.split('\n')).flat()
    const 编 = 换行段(e, at, at - 1, 片, at)
    // 粘贴**不**进记账（vim 的 `.` 重复的是上一次**改动**，不是 `p`）——故第三参给 `null`：保持原记录
    return { vim: { ...v, command: IDLE }, editor: { ...编, col: 行首非空白(编.lines[编.row] ?? '') } }
  }
  const line = 当前行(e)
  const col = after && e.col < line.length ? e.col + 1 : e.col
  const 文本 = v.register.repeat(count)
  const 编 = 换片段(e, col, col, 文本)
  return { vim: { ...v, command: IDLE }, editor: { ...编, col: col + Math.max(0, 文本.length - 1) } }
}

/** 行内算子 + 动作（`dw`/`de`/`d$`/`d0`/`dh`/`dl`）。 */
function 算子动作(v: VimState, e: EditorState, op: Operator, m: string, count: number): 落 {
  const line = 当前行(e)
  const 到 = 行内动作(line, e.col, m, count)
  return 施加行内算子(v, e, op, Math.min(e.col, 到), Math.max(e.col, 到), { type: 'operator', op, motion: m, count })
}

/** 行级算子 + 动作（`dj`/`dk`/`dG`/`dgg`）：行区间含两端（vim 的 `dj` 吃两行）。 */
function 跨行算子(v: VimState, e: EditorState, op: Operator, m: 'j' | 'k' | 'G' | 'gg', count: number): 落 {
  const 末 = e.lines.length - 1
  let 目标行 = e.row
  if (m === 'j') 目标行 = Math.min(末, e.row + count)
  else if (m === 'k') 目标行 = Math.max(0, e.row - count)
  else if (m === 'G') 目标行 = count > 1 ? Math.min(末, count - 1) : 末
  else 目标行 = count > 1 ? Math.min(末, count - 1) : 0
  return 施加行算子(v, e, op, Math.min(e.row, 目标行), Math.max(e.row, 目标行), { type: 'operator', op, motion: m, count })
}

function 查找算子(v: VimState, e: EditorState, op: Operator, find: FindType, char: string, count: number): 落 {
  const line = 当前行(e)
  const 落列 = 查找(line, e.col, find, char, count)
  const 记: RecordedChange = { type: 'operatorFind', op, find, char, count }
  // 「落点与光标同列」**不等于**空操作：`dt-` 在 `-` 紧挨着光标时就该删掉光标下那一个字符
  if (落列 === null) return 空操作(v, e)
  const 带查找 = { ...v, lastFind: { type: find, char } }
  // 查找类动作**两端都含**（vim 的 `dfa`/`dta`/`dFa` 都把那个字符吃进去）
  return 施加行内算子(带查找, e, op, Math.min(e.col, 落列), Math.max(e.col, 落列) + 1, 记)
}

function 文本对象算子(v: VimState, e: EditorState, op: Operator, obj: string, scope: Scope, count: number): 落 {
  const 区 = 文本对象(当前行(e), e.col, obj, scope)
  if (区 === null) return 空操作(v, e)
  return 施加行内算子(v, e, op, 区[0], 区[1], { type: 'operatorTextObj', op, obj, scope, count })
}

/** 重放最近一次改动（`.`）。重放期间**不许覆盖** `lastChange`——连按 `.` 要重复同一次改动。 */
function 重放(v: VimState, e: EditorState): 落 {
  const c = v.lastChange
  if (c === null) return 空操作(v, e)
  const r = 施加改动(v, e, c)
  return { vim: { ...r.vim, lastChange: c }, editor: r.editor }
}

function 重做查找(v: VimState, e: EditorState, 反向: boolean, count: number): 落 {
  const lf = v.lastFind
  if (lf === null) return 空操作(v, e)
  const 翻: Record<FindType, FindType> = { f: 'F', F: 'f', t: 'T', T: 't' }
  const find = 反向 ? 翻[lf.type] : lf.type
  const line = 当前行(e)
  const 落列 = 查找(line, e.col, find, lf.char, count)
  if (落列 === null || 落列 === e.col) return 空操作(v, e)
  return { vim: { ...v, command: IDLE }, editor: 夹光标({ ...e, col: 落列 }) }
}

/** 按记录重放一次改动（`.` 与插入态收尾共用的一套「怎么改」）。 */
function 施加改动(v: VimState, e: EditorState, c: RecordedChange): 落 {
  switch (c.type) {
    case 'insert': {
      const line = 当前行(e)
      const 编 = 换片段(e, e.col, e.col, c.text)
      return 改(v, { ...编, col: e.col + Math.max(0, c.text.length - 1) }, c)
    }
    case 'operator': return c.motion === 'j' || c.motion === 'k' || c.motion === 'G' || c.motion === 'gg'
      ? 跨行算子(v, e, c.op, c.motion as 'j' | 'k' | 'G' | 'gg', c.count)
      : 算子动作(v, e, c.op, c.motion, c.count)
    case 'operatorFind': return 查找算子(v, e, c.op, c.find, c.char, c.count)
    case 'operatorTextObj': return 文本对象算子(v, e, c.op, c.obj, c.scope, c.count)
    case 'lineOp': return 施加行算子(v, e, c.op, e.row, Math.min(e.lines.length - 1, e.row + c.count - 1), c)
    case 'x': return 删字符(v, e, c.count)
    case 'replace': return 替换字符(v, e, c.char, c.count)
    case 'toggleCase': return 翻转大小写(v, e, c.count)
    case 'openLine': return 开行(v, e, c.direction)
    case 'join': return 并行(v, e, c.count)
  }
}

/** `idle` 与 `count` 共用的那一大段：认得的单字符命令，与 vim 的 idle 表基本一一对应。 */
function 普通命令(v: VimState, e: EditorState, k: string, count: number): 落 {
  if (k === 'd' || k === 'c' || k === 'y') return { vim: { ...v, command: { type: 'operator', op: 算子Of(k), count } }, editor: e }
  if (行内动作键.has(k)) return 移动(v, e, k, count)
  if (k === 'j' || k === 'k') return 移动行(v, e, k, count)
  if (k === 'G') return 移动行(v, e, 'G', count)
  if (k === 'g') return { vim: { ...v, command: { type: 'g', count } }, editor: e }
  if (k === 'f' || k === 'F' || k === 't' || k === 'T') return { vim: { ...v, command: { type: 'find', find: k, count } }, editor: e }
  if (k === 'r') return { vim: { ...v, command: { type: 'replace', count } }, editor: e }
  if (k === 'x') return 删字符(v, e, count)
  if (k === 'D') return 算子动作(v, e, 'delete', '$', count)
  if (k === 'C') return 算子动作(v, e, 'change', '$', count)
  if (k === 'Y') return 施加行算子(v, e, 'yank', e.row, Math.min(e.lines.length - 1, e.row + count - 1), { type: 'lineOp', op: 'yank', count })
  if (k === '~') return 翻转大小写(v, e, count)
  if (k === 'J') return 并行(v, e, count)
  if (k === 'p') return 粘贴(v, e, true, count)
  if (k === 'P') return 粘贴(v, e, false, count)
  if (k === 'u') return { vim: { ...v, command: IDLE }, editor: 编辑器撤销(e) }
  if (k === '.') return 重放(v, e)
  if (k === ';' || k === ',') return 重做查找(v, e, k === ',', count)
  if (k === 'i') return 进插入(v, e)
  if (k === 'a') return 进插入(v, { ...e, col: Math.min(e.col + 1, 当前行(e).length) })
  if (k === 'I') return 进插入(v, { ...e, col: 行首非空白(当前行(e)) })
  if (k === 'A') return 进插入(v, { ...e, col: 当前行(e).length })
  if (k === 'o') return 开行(v, e, 'below')
  if (k === 'O') return 开行(v, e, 'above')
  // 认不得的键：**吞掉**（普通态里乱按不该往草稿里插字符——那正是「敲了半天没反应」的另一种）
  return 空操作(v, e)
}

/** 普通态主分派：按挂起的命令状态决定这一键归谁。 */
function 普通态(v: VimState, e: EditorState, input: string): 落 {
  const c = v.command
  // 逐字状态（`r` / `f` / `df`）等的是**任意一个字符**（含数字与空格），其余状态只认单字符命令
  const 逐字 = c.type === 'replace' || c.type === 'find' || c.type === 'operatorFind'
  const k = 逐字 ? input : input.length === 1 ? input : ''
  if (k === '' && !逐字) return 空操作(v, e) // 多字符（粘贴）与空 input 在普通态都不是命令

  switch (c.type) {
    case 'idle':
    case 'count': {
      if (c.type === 'count') {
        if (/^[0-9]$/.test(k)) {
          const 数 = Math.min(Number.parseInt(c.digits + k, 10), 10_000)
          return { vim: { ...v, command: { type: 'count', digits: String(数) } }, editor: e }
        }
        return 普通命令(v, e, k, Number.parseInt(c.digits, 10))
      }
      if (/^[1-9]$/.test(k)) return { vim: { ...v, command: { type: 'count', digits: k } }, editor: e }
      if (k === '0') return 移动(v, e, '0', 1) // `0` 是行首动作，不是计数前缀
      return 普通命令(v, e, k, 1)
    }
    case 'operator': {
      if (k === c.op[0]) return 施加行算子(v, e, c.op, e.row, Math.min(e.lines.length - 1, e.row + c.count - 1), { type: 'lineOp', op: c.op, count: c.count })
      // `0` 在这里是**动作**（`d0` = 删到行首），不是计数前缀——`d30` 的 `3` 走这条、后面的 `0` 由 `operatorCount` 收
      if (/^[1-9]$/.test(k)) return { vim: { ...v, command: { type: 'operatorCount', op: c.op, count: c.count, digits: k } }, editor: e }
      return 算子续(v, e, c.op, c.count, k)
    }
    case 'operatorCount': {
      if (/^[0-9]$/.test(k)) {
        const 数 = Math.min(Number.parseInt(c.digits + k, 10), 10_000)
        return { vim: { ...v, command: { ...c, digits: String(数) } }, editor: e }
      }
      return 算子续(v, e, c.op, c.count * Number.parseInt(c.digits, 10), k)
    }
    case 'operatorTextObj': return 文本对象算子(v, e, c.op, k, c.scope, c.count)
    case 'operatorFind': return 查找算子(v, e, c.op, c.find, k, c.count)
    case 'find': {
      if (k === '') return 空操作(v, e)
      const line = 当前行(e)
      const 落列 = 查找(line, e.col, c.find, k, c.count)
      if (落列 === null) return 空操作(v, e)
      return { vim: { ...v, command: IDLE, lastFind: { type: c.find, char: k } }, editor: 夹光标({ ...e, col: 落列 }) }
    }
    case 'g': {
      if (k === 'g') return 移动行(v, e, 'gg', c.count)
      if (k === 'j') return 移动行(v, e, 'j', c.count)
      if (k === 'k') return 移动行(v, e, 'k', c.count)
      return 空操作(v, e)
    }
    case 'operatorG': {
      if (k === 'g') return 跨行算子(v, e, c.op, 'gg', c.count)
      if (k === 'j') return 跨行算子(v, e, c.op, 'j', c.count)
      if (k === 'k') return 跨行算子(v, e, c.op, 'k', c.count)
      return 空操作(v, e)
    }
    case 'replace':
      // `r`+退格在 vim 里是**取消**（`input === ''`），不能当成「把光标下的字符换成空」
      return k === '' ? 空操作(v, e) : 替换字符(v, e, k, c.count)
  }
}

/** 算子后面的那一键：动作 / 查找 / 文本对象作用域 / `G` / `g`。 */
function 算子续(v: VimState, e: EditorState, op: Operator, count: number, k: string): 落 {
  if (k === 'i' || k === 'a') return { vim: { ...v, command: { type: 'operatorTextObj', op, count, scope: k === 'i' ? 'inner' : 'around' } }, editor: e }
  if (k === 'f' || k === 'F' || k === 't' || k === 'T') return { vim: { ...v, command: { type: 'operatorFind', op, count, find: k } }, editor: e }
  if (行内动作键.has(k)) return 算子动作(v, e, op, k, count)
  if (k === 'j' || k === 'k' || k === 'G') return 跨行算子(v, e, op, k, count)
  if (k === 'g') return { vim: { ...v, command: { type: 'operatorG', op, count } }, editor: e }
  return 空操作(v, e)
}

// ────────────────────────────────── 对外：按键 ──────────────────────────────────

export interface VimResult {
  vim: VimState
  editor: EditorState
  /** `false` = 这一键与 vim 无关（Ctrl 组合 / 换行 / 翻页 / 箭头…），**照常交给壳**。 */
  consumed: boolean
}

function 交回(v: VimState, e: EditorState): VimResult {
  return { vim: v, editor: e, consumed: false }
}

function 收下(r: 落): VimResult {
  return { ...r, consumed: true }
}

/**
 * vim 模式下的一个按键。
 *
 * **交回壳的那几类**（都是有意留的）：① `Ctrl`/`Meta` 组合——`Ctrl+C` 中断、`Ctrl+U/K/W` 编辑、
 * `Ctrl+R` 反向搜索、`Ctrl+O` 折叠都在壳那边（vim 的 `Ctrl+R` 重做**没有**抢：搜索更常用，
 * 重做走既有的 `Ctrl+Y`）；② 换行（两态都能提交，同名 `claudecode` 的取舍）；③ `PgUp`/`PgDn`（消息区翻页）。
 */
export function vimKey(v: VimState, e: EditorState, input: string, key: Key): VimResult {
  if (key.ctrl || key.meta) return 交回(v, e)
  if (key.pageUp || key.pageDown) return 交回(v, e)
  if (key.return) return 交回(v, e)

  if (key.escape) {
    // 插入态 → 普通态；普通态 → **取消挂起的命令**（不清草稿——清草稿是「Esc 双按」那条壳自己的键位）
    return 收下(v.mode === 'insert' ? 离开插入(v, e) : 空操作(v, e))
  }

  if (v.mode === 'insert') {
    // 插入态里只做一件事：把这一轮打进去的字记下来（`.` 重复），其余一律交回壳（编辑、补全、历史…）
    if (key.backspace || key.delete) {
      return 交回({ ...v, inserted: [...v.inserted].slice(0, -1).join('') }, e)
    }
    return 交回({ ...v, inserted: v.inserted + input }, e)
  }

  // 普通态：箭头键与 `/`、`@` 这三件事**交回壳**——前者是编辑区移动与输入历史，后两者是壳的入口
  //（`/` 命令、`@` 文件提及。vim 的 `/` 是文字搜索，本刀不做，故不冲突）。
  if (v.command.type === 'idle') {
    if (input.length > 1) return 交回(v, e) // 多字符 = 终端粘贴：走壳的折叠路径，不在这里当命令拆
    if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) return 交回(v, e)
    if (input === '/' || input === '@') return 交回({ ...v, mode: 'insert' }, e)
  }
  return 收下(普通态(v, e, input))
}

// ────────────────────────────────── 对外：`/vim` 开关 ──────────────────────────────────

export const VIM_USAGE = '用法：`/vim` 切换 / `/vim on` / `/vim off`'

export interface VimToggleDeps {
  /** 现在是开着还是关着（**当下**的读数——闭包常量会过期，所以给的是 getter）。 */
  当前: () => boolean
  /** 真的切（壳那边只管把状态换掉，写设置是下面 `写设置`）。 */
  落: (开: boolean) => void
  落回执: (text: string) => void
  /** 把偏好钉进设置文件（装配方给；同 `switchTheme`）。 */
  写设置: (开: boolean) => Promise<{ ok: true; path: string } | { ok: false; error: string }>
}

function 解析开关(args: string, 当前: boolean): boolean | null {
  const a = args.trim().toLowerCase()
  if (a === '') return !当前
  if (a === 'on' || a === '1' || a === 'true') return true
  if (a === 'off' || a === '0' || a === 'false') return false
  return null
}

/**
 * `/vim` 的接线（同 `shell-mode.ts` / `draft.ts` / `panels.ts` 的形态：IO 与回执集中一处、依赖注入）。
 *
 * **先写设置，再换屏**：写不进去就当场报错、**不退化成「只在这次会话里换」**——「屏上换了、重启变回去」
 * 比没换更难查（同 `/theme` 的取舍）。参数认不得也不静默落缺省，而是回用法并**原样回显**收到的参数。
 */
export function vimToggle(d: VimToggleDeps): (args: string) => void {
  return (args) => {
    const 要 = 解析开关(args, d.当前())
    if (要 === null) {
      d.落回执(`${VIM_USAGE}（收到的是 "${args}"）`)
      return
    }
    if (要 === d.当前()) {
      d.落回执(`vim 模式${要 ? '已经开着' : '本来就是关的'}——没动设置`)
      return
    }
    void d.写设置(要).then(
      (r) => {
        if (!r.ok) {
          d.落回执(r.error)
          return
        }
        d.落(要)
        d.落回执(
          要
            ? `vim 模式：开（Esc 回普通态，i/a/I/A/o/O 回插入态；普通态里 hjkl/wbe/0^$/gg/G 移动，\n`
              + `dw/cw/yy/dd/x/p/u/. 编辑，实时显示在状态栏左侧）\n已写进 ${r.path}（下次启动仍开着）`
            : `vim 模式：关（回到单态输入，按键与之前完全一样）\n已写进 ${r.path}（下次启动仍是关的）`,
        )
      },
      (error: unknown) => {
        d.落回执(`写设置时出错：${error instanceof Error ? error.message : String(error)}——vim 模式没换`)
      },
    )
  }
}
