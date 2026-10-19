/**
 * **带 ANSI 的按宽折行**（spec/tui.md 刀31）：样式序列不切坏、续行重放当前样式、续行可挂悬挂前缀。
 *
 * 为什么自研一个（刀18 的取舍一说过「不值得」，那是**当时**的判断）：刀30 把「纯文本、整行一个色」
 * 的那几档折了（在**上色之前**折，所以不用管 ANSI）；剩下的 assistant markdown 是**先染色再排版**的
 * ——里面既有 markdown 的版式（代码框的 `│ `、引用的 `│ `、列表的悬挂缩进），又有 highlight.js 的
 * 词法着色。80 列实帧量到它一折就散：**续行丢掉 `│ ` 边框**（代码框破口）、段落与列表的续行掉回
 * 版心左沿、长链接被从中间劈开。交给 ink 折就是这三条的全部原因（ink 不补正文自己的缩进/前缀）。
 *
 * 做法（与 `wrapToWidth` 分开写，是因为**多了一件事**：样式状态要被搬过折点）：
 * ① 把一行切成**原子**（一个转义序列 / 一个字符 + 它的显示宽）；② 按显示列折（优先在空白处断，与
 * `wrapToWidth` 同规则）；③ 每条折出来的行都**自己闭色**（`\x1b[0m`），续行**行首重放**折点处仍
 * 打开着的样式 —— 否则第一行断了色、第二行还是白的（那正是「折坏」的样子）。
 *
 * 认的只是**我们自己渲染器产出的那几族 SGR**（chalk + highlight.js）：粗体/暗/斜体/下划线/反色/
 * 删除线 + 前景/背景（含 256 与真彩）。认不出的转义序列原样吞吐（零宽）。
 */
import { displayWidth, 是词字, 退回禁则, 退到软分隔 } from './text-width.ts'

/** 一条转义序列（`\x1b[…m` 之类）或一个字符——折行只在**字符**之间发生。 */
interface 原子 { 序?: string; 字?: string; 宽: number }

const CSI = /^\u001b\[[0-9;?]*[A-Za-z]/

/** 把一行切成原子（转义序列零宽、字符按 `displayWidth` 记宽）。 */
function 切原子(line: string): 原子[] {
  const 原子们: 原子[] = []
  for (let i = 0; i < line.length;) {
    if (line[i] === '\u001b' && line[i + 1] === '[') {
      const m = CSI.exec(line.slice(i))
      if (m) { 原子们.push({ 序: m[0], 宽: 0 }); i += m[0].length; continue }
    }
    // 代理对按一个字符走（`[...line]` 会把 emoji 拆成两半）
    const cp = line.codePointAt(i)!
    const ch = String.fromCodePoint(cp)
    原子们.push({ 字: ch, 宽: displayWidth(ch) })
    i += ch.length
  }
  return 原子们
}

/** SGR 的「族」：同一个族的新样式顶掉旧的（`22` 一类关闭码负责把整族清掉）。 */
function 族(参数: number[]): string | undefined {
  const 首 = 参数[0] ?? 0
  if (首 === 0) return '全清'
  if (首 === 22) return '粗细'
  if (首 === 1 || 首 === 2) return '粗细'
  if (首 === 3 || 首 === 23) return '斜体'
  if (首 === 4 || 首 === 24) return '下划线'
  if (首 === 5 || 首 === 25) return '闪烁'
  if (首 === 7 || 首 === 27) return '反色'
  if (首 === 8 || 首 === 28) return '隐藏'
  if (首 === 9 || 首 === 29) return '删除线'
  if (首 === 39 || (首 >= 30 && 首 <= 38) || (首 >= 90 && 首 <= 97)) return '前景'
  if (首 === 49 || (首 >= 40 && 首 <= 48) || (首 >= 100 && 首 <= 107)) return '背景'
  return undefined
}

/** 一个 SGR 序列是**关闭**某一族吗（`22`/`39`/`49`/`0` 这些）。 */
function 是关闭(参数: number[]): boolean {
  const 首 = 参数[0] ?? 0
  return 首 === 0 || 首 === 22 || 首 === 23 || 首 === 24 || 首 === 25 || 首 === 27 || 首 === 28 || 首 === 29 || 首 === 39 || 首 === 49
}

/** 当前打开着的样式（族 → 那条序列）——按「谁先打开谁先出」拼回去。 */
type 样式表 = Map<string, string>

/** 把一条原子作用到样式表上（关闭码清族、开启码顶掉同族）。返回是否有变化。 */
function 作用(序: string, 表: 样式表): void {
  const 体 = 序.slice(2, -1) // 去掉 `\x1b[` 与 `m`
  if (!/^[0-9;]*$/.test(体)) return // 非 SGR（如 `\x1b[2K`）：不是样式，不记
  const 参数 = 体 === '' ? [0] : 体.split(';').map(Number)
  if (是关闭(参数)) {
    const f = 族(参数)
    if (f === '全清') 表.clear()
    else if (f !== undefined) 表.delete(f)
    return
  }
  const f = 族(参数)
  if (f !== undefined) 表.set(f, 序)
}

const 重放 = (表: 样式表): string => [...表.values()].join('')
/** 收尾：有打开的样式就补一个 `\x1b[0m`（否则这一行的色会漫到屏上别处）。 */
const 闭色 = (表: 样式表): string => (表.size > 0 ? '\u001b[0m' : '')

/** 取 `[起, 止)` 这段原子的原文（转义序列一并带上——它得跟着它染的那几个字走）。 */
const 取文 = (原子们: 原子[], 起: number, 止: number): string =>
  原子们.slice(起, 止).map((a) => a.序 ?? a.字 ?? '').join('')

/**
 * 按显示列折一行**带 ANSI 的文本**：装得下 ⇒ **原样一行**（一行进一行出）；`悬挂` 是续行要重复的
 * 前缀（代码框的 `│ `、引用的 `│ `、列表的悬挂缩进），它**计入 `宽`**。
 *
 * 折点与 `wrapToWidth` 同规则：**优先在最后一个装得下的空白处断**（不是能吃多少吃多少），
 * 一段里没有空白可断才按列断；宽字符不切半格。**避头尾（刀35）也同规则**：断点落在句号/逗号上
 * 就交给 `退回禁则` 往回退——两条实现必须一致，否则「同一段文本两边结果逐字相同」那条判据会响。
 *
 * 三种「不折」：`宽` 非正、装得下、以及**连一个字都放不下**（`宽` 比最窄的字符还小，或悬挂前缀
 * 自己就把可用宽吃光）——最后一种折了只会一行一个字，不如原样交出去（ink 那边还有一道兜底）。
 */
export function wrapAnsiToWidth(line: string, 宽: number, 悬挂 = ''): string[] {
  if (宽 <= 0 || displayWidth(line) <= 宽) return [line]
  const 前缀宽 = displayWidth(悬挂)
  const 原子们 = 切原子(line)
  const 可见 = 原子们.filter((a) => a.宽 > 0)
  const 最窄 = 可见.length > 0 ? Math.min(...可见.map((a) => a.宽)) : Infinity
  if (前缀宽 >= 宽 || 最窄 > 宽 - 前缀宽) return [line]
  /** 可见字（转义序列不占列），留给避头尾判标点（刀35）。 */
  const 可见字 = 可见.map((a) => a.字 ?? '')
  /** 可见原子的下标（原子下标 → 见序号要过这一张表）。 */
  const 可见下标: number[] = []
  原子们.forEach((a, k) => { if (a.宽 > 0) 可见下标.push(k) })
  /** 原子下标 → 可见序号（落在转义序列中间就归到它后面那个可见字；没有 ⇒ 末尾）。 */
  const 到可见 = (原子i: number): number => {
    const n = 可见下标.findIndex((k) => k >= 原子i)
    return n === -1 ? 可见下标.length : n
  }

  const 行: string[] = []
  const 表: 样式表 = new Map() // 游标**左边**（已吐出的部分）留下的样式
  let 首行 = true
  let i = 0
  while (i < 原子们.length) {
    const 前 = 首行 ? '' : 悬挂
    const 可用 = 宽 - displayWidth(前)
    const 开: 样式表 = new Map(表) // 本行**起点**的样式（续行要把这一套重放出来）
    let 宽用 = 0
    let j = i
    while (j < 原子们.length) {
      const a = 原子们[j]!
      if (a.宽 === 0) { j++; continue } // 转义序列不占列，也不参与断点
      if (宽用 + a.宽 > 可用) break
      宽用 += a.宽
      j++
    }
    const 到尾 = j >= 原子们.length
    // 断点（刀40/刀42，同 `wrapToWidth`）：按列断会**劈开一个 ASCII 词** ⇒ 退到这个**词的头**
    // （整词挪到下一行），**但只在整词真能装进一行时才退**——超长路径/URL 整词下移会让首行只剩前缀、
    // 末行剩一个字符；词本身长过一行就退到它内部最后一个**软分隔**之后。中文任意字间都能断。
    let 候选 = 原子们.length
    let 软断 = false
    if (!到尾) {
      候选 = j
      const 缝 = 到可见(j)
      if (是词字(可见字[缝]) && 是词字(可见字[缝 - 1])) {
        let 词头 = 缝
        while (词头 > 到可见(i) && 是词字(可见字[词头 - 1])) 词头--
        let 词尾 = 缝
        while (词尾 < 可见字.length && 是词字(可见字[词尾])) 词尾++
        const 词宽 = 可见字.slice(词头, 词尾).reduce((n, ch) => n + displayWidth(ch), 0)
        if (词头 > 到可见(i) && 词宽 <= 可用) 候选 = 可见下标[词头] ?? 原子们.length
        else if (词宽 > 可用) {
          候选 = 可见下标[退到软分隔(可见字, 缝, 到可见(i), 可用)] ?? j
          // 软分隔是有意挑的段边界，不再让避头尾把它退回去（理由见 `wrapToWidth`）
          软断 = 候选 !== j
        }
      }
    }
    // 避头尾（刀35）：断点落在标点上 ⇒ 往回退一格（上一行少一个字、下一行多一个字，两边都不超宽）
    const 断在 = 可见下标[软断 ? 到可见(候选) : 退回禁则(可见字, 到可见(候选), 到可见(i))] ?? 原子们.length
    // 本行**折点处**的样式：本行结尾收掉它，续行开头重放它
    const 到断: 样式表 = new Map(开)
    for (const a of 原子们.slice(i, 断在)) if (a.序 !== undefined) 作用(a.序, 到断)
    // 行尾空白不带走（否则续行的缩进会越攒越深）
    const 文 = 取文(原子们, i, 断在).replace(/ +$/, '')
    if (文 !== '') 行.push(前 + 重放(开) + 文 + 闭色(到断))
    表.clear()
    for (const [f, v] of 到断) 表.set(f, v)
    i = 断在
    while (i < 原子们.length && 原子们[i]!.字 === ' ') i++ // 断点那个空白也不带进续行
    首行 = 行.length === 0 // 这一行整行都是空白、没吐出去 ⇒ 下一行仍是「首行」（不挂悬挂前缀）
  }
  return 行.length > 0 ? 行 : [line]
}
