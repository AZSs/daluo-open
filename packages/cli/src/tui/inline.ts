/**
 * **内联模式的切分层**（spec/tui.md 刀95）：把「已经不会再变的那一段」与「还在变的那一段」分开。
 *
 * 为什么需要这一层：全屏模式（刀7 的 alt screen）每帧把整棵树重画一遍，屏上永远只有这一屏；
 * 而 Claude Code 那类**内联**终端界面走的是普通屏——**已完成的内容一旦写出去就永久留在
 * 终端 scrollback 里**（ink 的 `<Static>` 就是干这个的：写一次、之后只追加新项、绝不重画），
 * ink 只维护下面一小块动态帧。两种模型的差别不在画法，而在**哪一段还能变**：
 * 提交过的行改不了，所以「折叠」「搜索高亮」「主题切换」这类要重画历史的能力只属于全屏模式。
 *
 * 切分规则只有一条：**从第一条 `running` 起往后都是活动区，之前的是定稿**。为什么不是
 * 「所有不 running 的都定稿」——`pushToolCall` 会把工具卡插在**还在流的助手条目之前**
 * （`screen.ts:230` 附近），于是可能出现「定稿条目排在 running 条目后面」；按前缀切才保得住
 * 屏幕上的先后顺序（否则工具卡会先于它上面那段正文被提交，读起来像两段话换了位置）。
 *
 * 首屏（一条非 system 条目都还没有）**一律不定稿**：起手卡片 + 启动旁白是一个整体，提前把
 * 旁白提交进 scrollback 会让卡片落到它下面去。第一次真正开口时，这两块一起进静态区。
 */
import { createElement as h, type ReactNode } from 'react'
import { Box, Static, Text } from 'ink'

import { bodyLines, entryLines, lineColor, 空对话, type TuiEntry, type TuiModel } from './screen.ts'
import { DARK, type Theme } from './theme.ts'

/**
 * 定稿前缀长度（[AC-1]）：第一条 `running` 之前都算定稿；还没开口（只有 system / 空）时是 0。
 *
 * 返回 0 的两种情形看似不同、处置相同：
 * - 空会话：activity 区画起手卡片，没有可提交的历史；
 * - 只有旁白（`bootNotices` / 回执）：`空对话` 的判据把 system 排除在外，起手卡片照旧挂着
 *   （`screen.ts` 刀78），此时把旁白单独提交会让卡片跑到它下面。
 */
export function 静止前缀(entries: readonly TuiEntry[]): number {
  if (!entries.some((e) => e.role !== 'system')) return 0
  const i = entries.findIndex((e) => e.running === true)
  return i < 0 ? entries.length : i
}

/** 静态区的一块：一条已定稿条目画出来的行（`空行` 已含在行首，见 `静态块s`）。 */
export interface 静态块 {
  readonly 行s: readonly string[]
}

/**
 * 把已定稿条目切成静态块（[AC-2]）：条目之间**恰好一行**空隙，与 `bodyLines` 的排法一致。
 *
 * 空隙放在**后一块的行首**而不是单独一块：`<Static>` 按项提交，单独的空行会被当成一条内容
 * 提交（之后哪怕这一条被替换，空行也已经在 scrollback 里了）。零行条目直接跳过——它本来就不上屏。
 */
export function 静态块s(
  entries: readonly TuiEntry[], 主题: Theme = DARK, 宽?: number,
): 静态块[] {
  const 块s: 静态块[] = []
  for (const e of entries) {
    const 行s = entryLines(e, 主题, 宽)
    if (行s.length === 0) continue
    块s.push({ 行s: 块s.length === 0 ? 行s : ['', ...行s] })
  }
  return 块s
}

/**
 * 活动区的行（[AC-4]）：从定稿前缀起到末尾（running 条目 + 流式尾），整段一起画。
 *
 * 为什么整段重算而不缓存：活动区就是「每帧都可能变」的那一块（流式 delta 每 33ms 一拍），
 * 缓存它等于每拍让缓存失效；而定稿区已经由 `静态块s` 的条目级缓存兜住了。
 * 前面有定稿内容时补一行空行——与 `静态块s` 的条目间空隙同一条规则，否则最后一条历史
 * 与正在流的内容会贴在一起，读成一整段。
 */
export function 活动行(
  model: TuiModel, 主题: Theme = DARK, 宽?: number,
): string[] {
  const 起 = 静止前缀(model.entries)
  // 全部定稿、也没有流式残尾 ⇒ 活动区是空的（`bodyLines` 会把「空 entries」当空会话，
  // 画起手卡片；这里必须先把这一支拦掉，否则历史说完后卡片会重新冒出来）。
  if (起 === model.entries.length && model.streamTail === '' && !空对话(model)) return []
  const 子: TuiModel = 起 === 0 ? model : { ...model, entries: model.entries.slice(起) }
  const 行s = bodyLines(子, 主题, 宽)
  return 起 > 0 && 行s.length > 0 ? ['', ...行s] : 行s
}

/**
 * 活动区开窗（[AC-3]）：只留最后 `上限` 行。
 *
 * 为什么需要：ink 在普通屏上靠「上移 N 行、擦掉、重写」做差分，**N 是整个动态帧的高**。
 * 帧一旦高过终端，上移会被终端截在可视区顶 —— 擦不掉的旧行留在屏上，越写越乱。把动态区
 * 硬夹在可用高度内，ink 的差分就永远只发生在可视区里；更早的活动行等这一条定稿时**整条**
 * 一次性提交（那时它们才属于历史），不会丢。
 */
export function 窗口尾部(行s: readonly string[], 上限: number): string[] {
  if (上限 <= 0) return []
  return 行s.length <= 上限 ? [...行s] : 行s.slice(行s.length - 上限)
}

/** 静态区的 React 树：一个 `<Static>` 装所有已定稿块（ink 只对**新增**的项调渲染函数）。 */
export function 静态视图(o: {
  块s: readonly 静态块[]
  主题?: Theme
  /**
   * 左缩进列数（`PAGE_MARGIN`）：`<Static>` 不能嵌在带 `paddingX` 的盒里——ink 给静态节点
   * 单独开一块 `Output`，宽度只按该节点自己的盒算，父级的 padding 会被裁掉而不是缩进。
   * 故缩进**写进行首**；颜色仍按**未缩进**的原行判（`lineColor` 认行首字形，加了空格就认不出来）。
   */
  左边距?: number
}): ReturnType<typeof h> | null {
  if (o.块s.length === 0) return null
  const 主题 = o.主题 ?? DARK
  const 左 = ' '.repeat(Math.max(0, o.左边距 ?? 0))
  // ink 的 `Static` 是泛型函数组件，`createElement` 的重载推不出 `T`（会退化成 `unknown`）——
  // 在这里把它的形状写死一次，比在调用点塞 `<any>` 更能保住「少一项就编译不过」。
  const StaticBox = Static as unknown as (props: {
    items: 静态块[]
    children: (item: 静态块, index: number) => ReactNode
  }) => ReactNode
  return h(
    StaticBox,
    {
      items: [...o.块s],
      // ink 把 `children` 声明成**必填 prop**（`Static.d.ts` 的 `Props<T>`），不是第三个参数。
      children: (块: 静态块, i: number) => h(
        Box,
        { key: `s${String(i)}`, flexDirection: 'column' },
        ...块.行s.map((线, j) => h(
          Text,
          { key: `l${String(j)}`, color: lineColor(线, 主题) },
          左 + (线 === '' ? ' ' : 线),
        )),
      ),
    },
  )
}

/** 活动区的 React 树（普通行，参与每帧差分）。 */
export function 活动视图(行s: readonly string[], 主题: Theme = DARK): ReturnType<typeof h>[] {
  return 行s.map((线, i) => h(
    Text,
    { key: `a${String(i)}`, color: lineColor(线, 主题) },
    线 === '' ? ' ' : 线,
  ))
}
