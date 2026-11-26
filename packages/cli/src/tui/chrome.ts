/**
 * 壳的**外框三块**（spec/tui.md 刀18）：模态面板 / 补全与搜索行 / 输入区。
 *
 * 为什么单独一支：`app.ts` 是「接线 + 键位」那个文件，它已经贴着源码预算红线；而这三块的形状
 * 只取决于**各自的入参**（对话框状态、候选表、编辑器窗口），不碰组件里那一堆 state
 * ⇒ 拿出去既压住了 `app.ts`，也让这三块能被单独量（对齐、光标切分不必起 pty）。
 *
 * 版式数字全部来自 `layout.ts`（页边距 / 标记字形 / 续行缩进），这里不再写第二份。
 * **颜色全部来自 `theme.ts` 的语义槽**（刀19）：这里只写「这一块用哪个槽做边框/选中/说明」，
 * 具体色值随主题走（缺省 `DARK`，故既有调用方不传也不变）。
 */
import { createElement as h } from 'react'
import { Box, Text } from 'ink'
import { CONTINUATION, GLYPH, mark } from './layout.ts'
import { highlightMatch } from './highlight-match.ts'
import { 反色列区间, 选中区间 } from './selection.ts'
import { clipToWidth, displayWidth, sliceColumns, 去Sgr } from './text-width.ts'
import { dialogHint, dialogRows, type DialogState } from './dialog.ts'
import type { EditorState } from './editor.ts'
import { bodyLines, 空对话, lineColor, visibleBodyLines, type TuiModel, 顶部补行 } from './screen.ts'
import { statusLine, type StatusInput } from './status-bar.ts'
import { promptHint, promptRows, type PendingPrompt, type PromptRow, type PromptState } from './prompt.ts'
import { DARK, type Theme } from './theme.ts'

/** 帮助面板的标题行（正文来自 `commands.ts` 的 `helpLines()`——不抄第二份）。 */
const HELP_TITLE = '键位与命令'

/** 光标所在行的三段切分：`[光标前, 光标下字符(可能为空格), 光标后]`。 */
export function caretSegments(line: string, col: number): [string, string, string] {
  const at = Math.max(0, Math.min(col, line.length))
  return [line.slice(0, at), line.charAt(at) || ' ', line.slice(at + 1)]
}

/**
 * **光标行**的横向窗口（刀30）：`{ 起, 左, 光标, 右 }`——三段拼起来的显示宽 ≤ `文宽`。
 *
 * 左沿按「光标顶到右沿就跟着挪」算：`前宽 - (文宽 - 光标宽)`。光标下那个字符可能是**两列宽**
 * （中文/emoji），它自己也算进预算里，否则整行会多出一列、被 ink 折成两行（那就又回到老问题上）。
 * 抽成纯函数是为了能单测（渲染那层要起 pty 才验得了）。
 */
export function inputWindow(line: string, col: number, 文宽: number): { 起: number; 左: string; 光标: string; 右: string } {
  const [pre, at, post] = caretSegments(line, col)
  const 光标宽 = displayWidth(at)
  const 前宽 = displayWidth(pre)
  const 起 = Math.max(0, 前宽 - Math.max(0, 文宽 - 光标宽))
  const 左宽 = Math.max(0, 前宽 - 起)
  return {
    起,
    左: sliceColumns(pre, 起, 左宽),
    光标: at,
    右: sliceColumns(post, 0, Math.max(0, 文宽 - 左宽 - 光标宽)),
  }
}

/**
 * 消息区那一块（刀18 的分区：表头 / **消息区** / 输入区）：模态面板、帮助面板、常规消息流
 * 三者**在同一块区域里互相顶替**（`height` 不变，谁占着谁说了算）。
 * 模态层连输入区一起顶掉（模态就是「别的都不能动」）；帮助面板顶掉消息区但从第一条读起（吸顶）。
 */
export function bodyView(o: {
  dialog: DialogState | null
  helpOpen: boolean
  help: { lines: readonly string[] }
  model: TuiModel
  height: number
  宽: number
  主题?: Theme
  /** 搜索命中的词（刀83）：原样透传给 `bodyRows`（染色在那一层做）。 */
  关键词?: string
  /** 鼠标拖选（刀94）：作用在**渲染行**上，由 `bodyRows` 上反色。 */
  选中?: import('./selection.ts').选区 | null
}): ReturnType<typeof h>[] {
  const 主题 = o.主题 ?? DARK
  if (o.dialog !== null) {
    // 钉底（刀47）：面板只占它**内容**那么高，缺的行补在下面。不补的后果不是「塌」，是**重影**——
    // 真帧（46×24，`/model`）：整帧只有 12 行内容，终端下半屏留着上一帧的像素。
    // 补在下面而不是上面：面板与帮助面板同属「文档」（从第一行读起），且吸底会让翻页时行号跳。
    const 空 = Array.from({ length: dialogPadRows(o.dialog, o.宽, o.height) },
      (_, i) => h(Text, { key: `p${i}` }, ' '))
    return [modalPanel(o.dialog, o.宽, o.height, 主题), ...空]
  }
  // 空行必须写成**一个空格**：ink 不给 `<Text>{''}</Text>` 行高（实帧量到：整帧里一个空行都没有），
  // 于是刀18 的「条目之间留一行空隙」会被静默吞掉——屏上各块首尾相接，读不出边界。
  return bodyRows({ ...o, 主题 }).map((line, i) =>
    h(Text, { key: i, color: o.helpOpen ? undefined : lineColor(line, 主题) }, line === '' ? ' ' : line))
}

/**
 * 消息区要画的行（刀23 的**钉底** + 刀27 的**下沿对齐**）：**恒定 `height` 行**——内容不足就补空行，
 * 多了原样交给 ink 折。
 *
 * 为什么必须补（这就是「钉底」）：ink 的根盒是**内容高度**（`calculateLayout` 只 `setWidth`，
 * 从不设高度），`flexGrow` 没有可分配的空间 ⇒ 三块（表头 / 消息区 / 输入区）的位置**只由内容多少
 * 决定**。空会话时消息区只有起手提示那两行 ⇒ 整块塌到屏幕顶部，输入区离屏幕底还差二十几行。
 * 把消息区**永远占满 `height` 行**，其余两块的落点就与对话长短无关了。
 *
 * 为什么不用「给盒写死 `height`」这条更直的路（同样是踩出来的）：给盒一个具体行数后内容折行
 * 超出一行，ink 的裁剪就把**第一行**吃掉（实帧：`/help` 翻到顶后 `· 命令：` 那一行不见了，
 * 刀9 的 e2e 当场红）。补行不动 ink 的裁剪路径。
 *
 * **空行补在哪一头由「这一块是什么」定**（刀27 + 刀48）：消息区是**对话** ⇒ 补在**上面**（下沿对齐），
 * 第一句从输入区上方长起来、视线一直停在输入区附近（短会话时不再是一坨内容吊在表头下面）；
 * 帮助面板是**文档** ⇒ 补在**下面**（吸顶，从第一行读起、翻页时行号不跳）。
 * **空对话是第三种**（刀48，用户实机反馈「中间没内容」；刀78 把口径收紧到「还没说过话」）：那时屏上的不是对话而是**首屏引导**——
 * 一条横幅 + 三条入口，补在上面会让它贴着输入区、屏中间 20 多行全空，像没加载出来。
 * 故空会话补在**下面**（顶部对齐），与「文档」同向；一开口就回到对话语义（下沿对齐）。
 */
export function bodyRows(o: {
  helpOpen: boolean
  help: { lines: readonly string[] }
  model: TuiModel
  height: number
  宽?: number
  主题?: Theme
  /**
   * 搜索命中的词（刀83）：**每一行**里第一处出现处上反色。
   *
   * 放在这一层（而不是 `bodyView` 的 `h(Text)` 里）：折行与裁剪在 `bodyRows` **之前**就算完了，
   * 插零宽序列不会改变任何宽度；也正是因为它是纯函数，这条接线才测得到（`bodyView` 返回的是
   * React 元素，判据碰不到里面的文本）。
   */
  关键词?: string
  选中?: import('./selection.ts').选区 | null
}): string[] {
  const 行 = bodyRowsRaw(o)
  const 词 = o.关键词?.trim() ?? ''
  const 染过 = 词 === '' ? 行 : 行.map((l) => (l === '' ? l : highlightMatch(l, 词)))
  if (o.选中 === undefined || o.选中 === null || o.helpOpen) return 染过
  // 拖选（刀94）：把「窗口里的第 i 行」换算成**绝对正文行号**再上反色——补在顶上的空行不是正文行。
  const 全 = bodyLines(o.model, o.主题 ?? DARK, o.宽)
  const 可见行数 = visibleBodyLines(o.model, o.height, o.主题 ?? DARK, o.宽).length
  const maxTop = Math.max(0, 全.length - o.height)
  const 起 = o.model.follow ? Math.max(0, 全.length - 可见行数) : Math.min(Math.max(0, o.model.scrollTop), maxTop)
  // **与取点同一份公式**（`顶部补行`）：两处各写一份就是这次真机 bug 的成因
  const 上补 = 顶部补行({ 空对话: 空对话(o.model), height: o.height, 可见行数 })
  return 染过.map((l, i) => {
    const row = 起 + (i - 上补)
    const r = row < 0 ? undefined : 选中区间(o.选中!, row, displayWidth(去Sgr(l)))
    return r === undefined ? l : 反色列区间(l, r.from, r.to)
  })
}

/** 不染色的版本（刀83 拆出来）：`bodyRows` 负责在它上面加搜索高亮。 */
function bodyRowsRaw(o: {
  helpOpen: boolean
  help: { lines: readonly string[] }
  model: TuiModel
  height: number
  宽?: number
  主题?: Theme
  选中?: import('./selection.ts').选区 | null
}): string[] {
  const 行 = o.helpOpen ? [...o.help.lines] : visibleBodyLines(o.model, o.height, o.主题 ?? DARK, o.宽)
  const 缺 = Math.max(0, o.height - 行.length)
  if (缺 === 0) return 行
  const 空行 = (n: number): string[] => Array.from({ length: n }, () => '')
  if (o.helpOpen) return [...行, ...空行(缺)]
  // 空对话（刀54/刀78）：**贴顶**（表头下留一口气），其余全补在下面。旁白回执也走这一支——
  // 它跟着卡片往下排，不该把整块切成「对话语义」（那样一行回执会被下沿对齐推到屏幕最底下）。
  //
  // 刀48 那时候是「居中偏上（上 40%）」，当时屏上只有三行字——居中能让它不至于吊在顶部。
  // 刀54 把首屏换成**撑满宽、带边框的入口卡片**之后，40% 上留白反过来成了问题：34 行终端里
  // 卡片上方空 8 行，第一眼看到的仍是空白（用户实机截图圈的就是这两块）。卡片本身是一条边界，
  // 贴顶之后「屏上半屏是卡片、下面留白」正是 claude code / codex 的观感（见 spec/tui.md 刀54）。
  if (空对话(o.model)) {
    const 上 = 顶部补行({ 空对话: true, height: o.height, 可见行数: 行.length })
    return [...空行(上), ...行, ...空行(缺 - 上)]
  }
  return [...空行(缺), ...行]
}

/**
 * 帮助面板那一行提示（刀45）：**绝不折行**——它折了会把整帧撑高一行。
 *
 * 真帧（46×24，`?` 打开面板）：这一行原本是硬拼的字符串，`键位与命令 · ↑↓ 逐行 · PgUp/PgDn 翻页 · Esc/? 关闭`
 * 50 列 > 内容宽 44 ⇒ ink 折成两行 ⇒ 整帧 **25 行**（终端只有 24 行）：多出来那行把版式顶上去了
 * ——同刀14 那条不变量（一行读数丢了比折行毁掉布局好），只是这条分支当时没接宽度。
 *
 * 两档基座 + 读数（读数按优先级一个个加，装不下就丢，同 `status-bar.ts` 的「从尾丢」）：
 * ① 宽裕档带标题（`键位与命令`）；② 装不下就把**标题**去掉、滚动键合成一段——
 * 窄屏上「这一屏就是键位表」自明，而「下面还有 N 行」是**动态读数**，宁可省标题也要保住它。
 * 两档都装不下（极窄）才截断（`clipToWidth` 自带省略号，仍然不折行）。
 */
export function helpHint(o: { above: number; below: number }, 宽: number): string {
  const 拼 = (段: readonly string[]): string => 段.join(' · ')
  /** 基座三档（从宽到窄）：装得下就用最宽的那一档。 */
  const 档们 = [
    [HELP_TITLE, '↑↓ 逐行', 'PgUp/PgDn 翻页', 'Esc/? 关闭'],
    ['↑↓/PgUp/PgDn 翻页', 'Esc/? 关闭'],
    ['Esc/? 关闭'],
  ].map((段) => [...段])
  const 选 = 档们.find((段) => displayWidth(拼(段)) <= 宽) ?? 档们[档们.length - 1]!
  /** 一个读数：「宽裕档」用句子，窄了换记号（`↓69 行`）；记号都放不下才丢。 */
  const 加 = (长: string, 短: string): void => {
    for (const 写法 of [长, 短]) if (displayWidth(拼([...选, 写法])) <= 宽) { 选.push(写法); return }
  }
  // 「下面还有」优先：打开面板是从第一行读起的，下面剩多少决定了要不要继续读
  if (o.below > 0) 加(`下面还有 ${o.below} 行`, `↓${o.below} 行`)
  if (o.above > 0) 加(`上面还有 ${o.above} 行`, `↑${o.above} 行`)
  const 文 = 拼(选)
  return displayWidth(文) <= 宽 ? 文 : clipToWidth(文, 宽)
}

/**
 * 状态栏那一行（刀4 / 刀14 / 刀16）：面板提示 / 帮助提示 / 常驻状态——**三段互斥**，写在一处。
 * 素材与「装不下丢谁」的规则在 `status-bar.ts`（纯函数，有判据）；面板开着时这一行让给面板
 * （面板的键也不一样，继续显示「空闲」会误导）——模态层优先（刀16）。
 * 三段都**按宽度收**（刀45 补齐了帮助那一段）：这一行折了就会把整帧撑高，版式随即对不上终端行数。
 *
 * **提问层最优先**（刀58）：它挡着的是「一个回合正等着一个答案」，屏上这一行此刻唯一的用处
 * 就是告诉人怎么答（`prompt.ts` 的 `promptHint`）。
 */
export function statusView(o: {
  dialog: DialogState | null
  prompt?: PendingPrompt | null
  helpOpen: boolean
  help: { above: number; below: number }
  素材: StatusInput
  宽: number
}): string {
  if (o.prompt !== undefined && o.prompt !== null) return promptHint(o.prompt, o.宽)
  if (o.dialog !== null) return dialogHint(o.dialog, o.宽)
  if (!o.helpOpen) return statusLine(o.素材, o.宽)
  return helpHint(o.help, o.宽)
}

/**
 * 模态面板（刀16 的 `/model` 与 `/status`）：**圆角框**。
 * 它是「另一层」的东西——框把它与对话分开（此前只靠缩进，看着像消息的一部分）。
 * 宽度给**内容宽**（框自己占 2 列）、盒内左右各留 1 列，故候选表可用宽是 `内容宽 - 4`；
 * 行数按消息区可用高度夹住（框的上下边各占 1 行），免得长候选表把面板顶出屏幕。
 */
export function modalPanel(dialog: DialogState, 内容宽: number, 高度: number, 主题: Theme = DARK): ReturnType<typeof h> {
  const 行 = dialogRows(dialog, 内容宽 - 4).slice(0, dialogPanelHeight(dialog, 内容宽, 高度) - 2)
  return h(
    Box,
    { key: 'dialog', flexDirection: 'column', borderStyle: 'round', borderColor: 主题.色.次要, paddingX: 1, width: 内容宽 },
    ...行.map((r, i) => h(Text, { key: `d${i}`, ...(r.selected ? { inverse: true } : { color: 主题.色.次要 }) }, r.text)),
  )
}

/**
 * 面板**整块**占几行（含上下边框）：`bodyView` 钉底要拿它算补多少空行，`modalPanel` 拿它夹正文。
 * 抽成纯函数是为了两处用**同一个数**（各算一次迟早对不上，而这正是「重影」的来源）。
 */
export function dialogPanelHeight(dialog: DialogState, 内容宽: number, 高度: number): number {
  return Math.min(dialogRows(dialog, 内容宽 - 4).length, Math.max(1, 高度 - 2)) + 2
}

/** 面板下面要补几行空行（刀47）：`面板 + 补行` 恒等于消息区高度。 */
export function dialogPadRows(dialog: DialogState, 内容宽: number, 高度: number): number {
  return Math.max(0, 高度 - dialogPanelHeight(dialog, 内容宽, 高度))
}

/** 候选表的一行（命令名 + 说明）；`describe` 缺失就不画说明。 */
export interface MenuItemView { label: string; describe?: string }

/**
 * 候选表一行的**三段片段**（刀29）：标记 / 名字 / 说明，三者加起来**不超过 `宽` 列**。
 * 抽成纯函数是为了能单测（渲染那层要起 pty 才验得了）。
 *
 * 为什么列表是**硬裁**不是折行：候选表是「一眼扫过去挑一条」的东西，一行一条、「说明」在本行收尾
 * 是最省读的形状。此前不裁、交给 ink 折，80 列（最常见的宽度）下说明绕到下一行，而 ink 的续行
 * 只重写盒的边距、**不补正文自己的缩进** ⇒ 续行落在条目缩进的**上一层**，屏上看着像凭空多出来
 * 几条命令（6 条候选占 13 行）。同一份取舍在 `dialog.ts` 里早有成文先例：`select` 按宽裁、
 * `info` 只读面板不裁（裁掉尾巴等于把路径答成半句话）。
 *
 * 名字比宽度还长（窄终端 + 长路径）时**名字自己也会被裁**——宁可把 `@src/…` 截成 `@src/…`
 * 也不能让它把这一行撑成两行（行数可预期是这一条的全部目的：`app.ts` 的 `menuRows` 按
 * **一项一行**算高度，多出来的行会把消息区顶出屏幕）。
 */
export function menuRow(it: MenuItemView, 宽: number, 选中: boolean): { 标记: string; 名: string; 说明: string } {
  const 标记 = 选中 ? '▸ ' : '  '
  const 名 = clipToWidth(it.label, 宽 - displayWidth(标记))
  const 有说明 = it.describe !== undefined && it.describe !== ''
  const 余 = 宽 - displayWidth(标记) - displayWidth(名) - (有说明 ? 2 : 0)
  return { 标记, 名, 说明: 有说明 && 余 > 0 ? clipToWidth(it.describe!, 余) : '' }
}

/**
 * 候选表的可视窗口（刀56）：游标在**全量候选**里走，窗口跟着滚。
 *
 * 之前是硬截断（最多 6 条 + 一行「…还有更多（继续打字收窄）」），于是 `/vim` 这种排在字母序后面的
 * 命令**根本选不到**——只能靠继续打字收窄，而收窄的前提是你已经知道那条命令叫什么。真帧里用户
 * 圈的就是那行提示：他要的是「滚出来或者全展示」，不是「自己去猜还有哪些」。
 *
 * `start` 的算法同面板开窗（`panelWindow`）：游标走到窗口底才滚（`cur - 可见 + 1`），上方不留空行；
 * 末尾那一段反过来被 `总 - 可见` 夹住，所以到最后几条时窗口不再抖。
 */
export interface MenuWindow { start: number; end: number; 上: number; 下: number }

export function menuWindow(总: number, cur: number, 上限: number): MenuWindow {
  const 可见 = Math.max(0, Math.min(总, Math.max(0, 上限)))
  // 一行都摆不下（`上限` 为 0）时窗口位置没有意义：**归零**而不是跟着游标漂——
  // 否则会报出「上面还有 1 条」而屏上一条候选都没有。
  const start = 可见 === 0 ? 0 : Math.max(0, Math.min(cur - 可见 + 1, 总 - 可见))
  return { start, end: start + 可见, 上: start, 下: 总 - start - 可见 }
}

/**
 * 候选表顶上那一行**呼吸**（刀90）。
 *
 * 以前候选表的第一条紧贴消息区的最后一行，两处缩进还都是 4 列 ⇒ 补全表读起来像正文的续行
 * （正文本身也可能以 `/` 开头：贴一段命令行输出就会被看成候选）。真帧（118×37，`/` 刚敲下去）：
 *
 *     改完记得跑一次 npm test。
 *   ▸ /allow-dir [路径] [--save] | rm <序号>  加/撤一个只读根目录（read/grep 能读它…
 *
 * 一行空行就够把两层分开；多了会白挤消息区（终端的每一行都是抢来的），所以这个数**只有一个来源**：
 * 画的地方（`menuView`）与算高度的地方（`app.ts` 的 `menuRows`）都读它——两处不一致就会把消息区
 * 顶出屏幕（刀29/刀56 踩过同一个坑）。
 */
export function menuTopPad(候选中: boolean): number {
  return 候选中 ? 1 : 0
}

/**
 * 这一块**占几行**（刀90 把算式搬到这里）：画的行数由 `menuView` 决定，算高度的那份也必须同源——
 * 以前 `app.ts` 手抄了一遍算式，刀29 的数错、刀89 后加呼吸行都靠人记着「另一边也要加」。
 * 现在两边读同一个函数，判据里直接钉 `menuView(...).length === menuBlockRows(...)`。
 */
export function menuBlockRows(o: {
  让位: boolean
  候选中: boolean
  窗口: MenuWindow
  索引中: boolean
  搜索行: boolean
}): number {
  if (o.让位) return 0
  if (o.候选中) {
    return menuTopPad(true) + (o.窗口.end - o.窗口.start) + (o.窗口.上 > 0 ? 1 : 0) + (o.窗口.下 > 0 ? 1 : 0)
  }
  if (o.索引中) return 1
  return o.搜索行 ? 1 : 0
}

/**
 * 输入区上方那一行块（刀9/刀10/刀12）：**补全候选表**、索引中的提示、`Ctrl+R` 的搜索行。
 * 三者**互斥**（候选表的闸门在 `app.ts`：搜索态下它是关的），故用一份入参把优先级写在一处：
 * 面板开着 → 什么都不画（位置让给面板）；候选表 > 索引提示 > 搜索行。
 * 高亮行用 `▸` + 青色、说明文字灰色（同 `wave-agent` `CommandMenu`）。
 * 每项**恒占一行**（刀29：`宽` 由调用方给，超出的说明在 `…` 处收尾，不折行——见 `menuRow`）。
 * 一屏放不下时**开窗滚动**（刀56）：上下各一行「还有几条」的读数，行数由 `行上限` 定，
 * 调用方按同一份 `menuWindow` 算高度（`app.ts` 的 `menuRows`）——**画出来的行数与算出来的必须一致**，
 * 否则消息区会被顶出屏幕（刀29 踩过）。
 */
export function menuView(o: {
  让位: boolean
  候选中: boolean
  items: readonly MenuItemView[]
  cur: number
  行上限: number
  索引中: boolean
  搜索行: string | null
  宽: number
}, 主题: Theme = DARK): ReturnType<typeof h>[] {
  if (o.让位) return []
  if (o.候选中) {
    const w = menuWindow(o.items.length, o.cur, o.行上限)
    const 呼吸 = menuTopPad(true)
    return [
      // 空行必须给一个空格（刀18：`''` 那一行会被 ink 裁掉，屏上等于没留）。
      ...(呼吸 > 0 ? [h(Text, { key: 'm-pad' }, ' '.repeat(呼吸))] : []),
      ...(w.上 > 0
        ? [h(Text, { key: 'm-up', color: 主题.色.次要 }, clipToWidth(`  ↑ 上面还有 ${w.上} 条`, o.宽))]
        : []),
      ...o.items.slice(w.start, w.end).map((it, k) => {
        const i = w.start + k
        const sel = i === o.cur
        const r = menuRow(it, o.宽, sel)
        return h(
          Text,
          { key: `m${i}`, ...(sel ? { color: 主题.色.强调 } : {}) },
          r.标记,
          r.名,
          r.说明 === '' ? null : h(Text, { color: 主题.色.次要 }, `  ${r.说明}`),
        )
      }),
      ...(w.下 > 0
        ? [h(Text, { key: 'm-down', color: 主题.色.次要 }, clipToWidth(`  ↓ 下面还有 ${w.下} 条`, o.宽))]
        : []),
    ]
  }
  if (o.索引中) return [h(Text, { key: 'm-loading', color: 主题.色.次要 }, '  正在索引工作区文件…')]
  if (o.搜索行 === null) return []
  return [h(
    Text,
    { key: 'search' },
    h(Text, { color: 主题.色.强调 }, '反向搜索'),
    h(Text, { color: 主题.色.次要 }, ` ${o.搜索行}`),
  )]
}

/**
 * **提问块**（刀58）：权限确认与模型提问共用的一块，画在**输入区的位置**（不是顶掉消息区——
 * 你需要边看模型刚才要干什么边决定放不放行；`claude code` / `dsh-TUI` 的确认条也在底部）。
 *
 * 用圆角框而不是裸行：它是**另一层**的东西（模态、要按键才能继续），框把「这一块在等你」
 * 与上面的对话分开（同 `modalPanel` 的理由）。宽度给**内容宽**、盒内左右各 1 列 ⇒ 正文可用宽
 * `内容宽 - 4`，与 `promptRows` 的入参同一个数（行数才与 `promptHeight` 算的一致）。
 */
export function promptView(
  p: PendingPrompt,
  s: PromptState,
  内容宽: number,
  正文上限: number,
  主题: Theme = DARK,
): ReturnType<typeof h>[] {
  const rows = promptRows(p, s, 内容宽 - 4, 正文上限)
  const 色 = (r: PromptRow): { color?: string; bold?: boolean; inverse?: boolean } => {
    if (r.tone === '标题') return { color: 主题.色.强调, bold: true }
    if (r.tone === '正文') return {}
    if (r.tone === '选中') return { color: 主题.色.强调, bold: true }
    if (r.tone === '自由') return { color: 主题.色.强调 }
    return { color: 主题.色.次要 }
  }
  return [h(
    Box,
    { key: 'prompt', flexDirection: 'column', borderStyle: 'round', borderColor: 主题.色.强调, paddingX: 1, width: 内容宽 },
    // 空行写 `' '`：ink 不给空 `<Text>` 行高（同 `bodyView` 的注释），否则框里那道间隔会被吞掉。
    ...rows.map((r, i) => h(Text, { key: `q${i}`, ...色(r) }, r.text === '' ? ' ' : r.text)),
  )]
}

/**
 * 输入区（刀8）：首行 `❯ `——与消息区里用户那行的标记**同一字形**（你说的那句和它落地的那行长一样）、
 * 续行缩进到正文列（`CONTINUATION`）；光标处反色（同类一致的「反色块」光标）。
 * 模态层开着时**连输入区一起顶掉**（模态就是「别的都不能动」）——由 `让位` 表达。
 *
 * **横向开窗**（刀30）：一行草稿比版心长时**不折行**——折出来的第二行会照样把根盒撑大，
 * 而根盒是内容高度 ⇒ 输入区与状态栏那两行就被顶出屏幕（80 列实帧里整帧长到 39 行）。
 * 所以屏幕只画贴着光标的那一窗（`sliceColumns`），其余行从头画起、超出的部分不画。
 */
export function inputView(
  win: { start: number; rows: readonly string[] },
  editor: EditorState,
  让位: boolean,
  内容宽: number,
  主题: Theme = DARK,
): ReturnType<typeof h>[] {
  if (让位) return []
  return win.rows.map((line, i) => {
    // 输入区首行用 `prompt`（`› `）而不是历史的 `❯ `（刀48）：同形同色时，提交后的空输入框
    // 与历史那条 `❯ 你好` 读成一体，用户以为没清空。
    const gutter = i === 0 ? mark(GLYPH.prompt) : CONTINUATION
    // 正文可用宽 = 版心 - 标记列（标记是 2 列，与 `CONTINUATION` 同宽 ⇒ 两行正文对齐）
    const 文宽 = Math.max(1, 内容宽 - displayWidth(gutter))
    if (win.start + i !== editor.row) {
      return h(Text, { key: `e${i}` }, h(Text, { color: 主题.色.用户 }, gutter), line)
    }
    const w = inputWindow(line, editor.col, 文宽)
    return h(
      Text,
      { key: `e${i}` },
      h(Text, { color: 主题.色.用户 }, gutter),
      w.左,
      h(Text, { inverse: true }, w.光标),
      w.右,
    )
  })
}
