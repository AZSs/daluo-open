/**
 * 空会话首屏（spec/tui.md 刀54）：一张**带边框的入口卡片**。
 *
 * 为什么推倒重来（用户 2026-10-19 实机截图：屏中一块横幅 + 三行提示，上下各一大片红框标出的空白）：
 * 刀48 只解决了「上面空一片 = 没加载出来」，但它加的是**三行文字**——34 行终端里仍是「一条线 +
 * 三行字」浮在空屏上，读起来不像一屏**设计过的首屏**。同类工具的首屏都是**有边界的块**
 * （claude code 的边框盒子、dsh-TUI 的居中大块）：边界本身就在说「这一屏是完整的」。
 *
 * 三条规矩（与 `spec/tui.md` 的既有版式纪律同源）：
 * ① **每一条都是真入口**：文案与 `?` 面板的键位表/命令表同源，不摆点不动的东西；
 * ② **绝不超宽**：所有行按 `displayWidth` 拼（中文占两列），盒子宽度 = 可用宽度；
 * ③ **装不下就收档，丢掉的要有去处**：两栏（宽屏）→ 单栏（中屏）→ 三行提示（极窄），
 *    被收掉的 `/resume`、`/compact`、`/rewind` 等都在 `?` 帮助面板里，不是凭空消失。
 */

import { CONTINUATION, GLYPH, mark, 挂标 } from './layout.ts'
import { displayWidth } from './text-width.ts'

/** 一段入口：`标签` 是四列宽的中文分组名，`项` 是同一组里的键位/命令。 */
interface 段 {
  标签: string
  项: readonly string[]
}

const 左段: readonly 段[] = [
  { 标签: '开始', 项: ['Enter 提交', 'Ctrl+J 换行'] },
  { 标签: '文件', 项: ['@ 提文件', '! 跑本机命令'] },
  { 标签: '模型', 项: ['/model 换模型（可跨供应商）'] },
]

const 右段: readonly 段[] = [
  { 标签: '会话', 项: ['/resume 续聊', '/compact 压缩'] },
  { 标签: '浏览', 项: ['滚轮 / PgUp 翻页', 'Ctrl+O 折叠'] },
  { 标签: '其它', 项: ['? 键位与命令', 'Ctrl+C 退出'] },
]

/**
 * 「试试」那几行：**直接能照着打的句子**，不是命令。
 *
 * 为什么值得占：首屏的空白不只是像素问题——用户坐下时最想问的是「我能让它干什么」。
 * 这里给几种不同形状的例子（问架构、找缺口、做重构），比再列一遍键位有用。
 */
const 试试长 = [
  '解释这个仓库的架构 · 找出没被测试覆盖的分支',
  '把这段逻辑重构成小函数 · 给这个模块补上测试',
]
/** 窄屏一档：只留每句的主干（`·` 后半句让位——它本来就是补充，不是另一种用法）。 */
const 试试短 = ['解释这个仓库的架构', '给这个模块补上测试']

/** 标签列的宽度（「开始」= 4 列 + 两侧各一格间距）。 */
const 标签宽 = 6
/** 行首缩进（盒内左边一格留白 + 一格间距）。 */
const 缩进 = '  '
/** 两栏之间的分隔：**空格而不是竖线**——竖线会与盒子边框同形，读成一张表（首屏不该像表格）。 */
const 栏隔 = '   '

/** 极窄屏的三行老文案（刀44 的两档，逐字保留为兜底——盒子在 40 列以下连边框都挤不出内容）。 */
const 提示长 = [
  '说一句话就开始（Enter 提交，Ctrl+J 换行）',
  '? 键位与命令 · @ 提文件 · ! 跑本机命令 · /model 换模型',
  '滚轮 / PgUp 翻页 · Ctrl+O 折叠 · Ctrl+C 退出',
]
const 提示短 = [
  '说一句话就开始（Enter 提交）',
  '? 键位 · @ 提文件 · /model 换模型',
  '滚轮 / PgUp 翻页 · Ctrl+C 退出',
]

const 段文 = (段: 段): string => `${缩进}${段.标签}${' '.repeat(标签宽 - displayWidth(段.标签))}${段.项.join(' · ')}`

/** 补齐到 `宽` 显示列（`displayWidth` 计宽：中文两列）。超了就原样返回（调用方先判装不装得下）。 */
function 补齐(s: string, 宽: number): string {
  const 差 = 宽 - displayWidth(s)
  return 差 > 0 ? s + ' '.repeat(差) : s
}

/** 顶边框：`╭─ ◆ 大罗 daluo ─────…────╮`（标题嵌在线上，总宽 = 内宽 + 2）。 */
function 顶边(内宽: number, 长标题: boolean): string {
  const 标题 = 长标题 ? '◆ 大罗 daluo · 终端里的 coding agent' : '◆ 大罗 daluo'
  const 左 = `─ ${标题} `
  return `╭${左}${'─'.repeat(Math.max(0, 内宽 - displayWidth(左)))}╮`
}

/** 底边框。 */
const 底边 = (内宽: number): string => `╰${'─'.repeat(Math.max(0, 内宽))}╯`

/** 一行盒内容（左右各一格边框；正文补齐到内宽 ⇒ 边框永远对齐）。 */
const 盒行 = (内容: string, 内宽: number): string => `│${补齐(内容, 内宽)}│`

/**
 * 空会话首屏的行（**每行 `displayWidth <= 宽`**）。
 *
 * `宽` 缺省 80：调用方（`bodyLines`）在拿不到终端宽度时按 80 画——与 `contentWidth` 的兜底同值。
 * 极窄（< 40）退回三行提示：盒子在那种宽度里只剩边框和半句，不如老实给三条短句。
 */
export function welcomeLines(宽?: number): string[] {
  const 可用 = 宽 === undefined || 宽 <= 0 ? 80 : 宽
  if (可用 < 40) {
    const 正文可用 = 可用 - displayWidth(mark(GLYPH.system))
    const 装得下 = (句: string): boolean => displayWidth(句) <= 正文可用
    const 选 = 提示长.every(装得下) ? 提示长 : 提示短
    return 选.flatMap((l) => 挂标(mark(GLYPH.system), CONTINUATION, l, 宽))
  }

  const 满宽 = 可用 - 2
  const 左宽 = Math.max(...左段.map((段) => displayWidth(段文(段))))
  const 右宽 = Math.max(...右段.map((段) => displayWidth(段文(段))))
  // 两栏只在内宽真能容下时才用（**按内容算**，不拍列数阈值：文案一改阈值就漂）
  const 两栏 = 左宽 + displayWidth(栏隔) + 右宽 <= 满宽
  const 两栏自然宽 = 左宽 + displayWidth(栏隔) + 右宽
  // 宽屏**撑满**、两栏分列（左栏靠左、右栏靠右）：同 claude code 的首屏——盒子里两列拉开，
  // 中间那截空白读成「分栏」，比把两组文字挤在左边更像一屏设计过的首屏。
  const 撑满 = 两栏 && 满宽 - 两栏自然宽 >= 8
  // 窄屏按内容自然宽 + 一点呼吸（`Math.min` 兜住 ⇒ 46 列时边框仍贴到内容宽，不留无意义的白边）
  const 自然宽 = (两栏 ? 两栏自然宽 : Math.max(...[...左段, ...右段].map((段) => displayWidth(段文(段))))) + 6
  const 内宽 = 撑满 ? 满宽 : Math.min(满宽, Math.max(自然宽, 40))
  // 顶边框的标题：两栏（宽屏）才写全「是什么」，单栏只留名字——窄屏上长标题会把顶边占满
  const 出: string[] = [顶边(内宽, 两栏), 盒行('', 内宽)]

  if (两栏) {
    // 右栏贴右边框：左区宽 = 内宽 - 右栏宽（撑满时中间那段空白都在左区里）
    const 左区 = 内宽 - 右宽 - displayWidth(栏隔) - 2
    for (let i = 0; i < 3; i++) {
      const 左 = 左段[i]!
      const 右 = 右段[i]!
      出.push(盒行(`${补齐(段文(左), Math.max(左宽, 左区))}${栏隔}${段文(右)}`, 内宽))
    }
  } else {
    // 单栏：六段顺序排；某段装不下就整段丢（它的去处是 `?` 面板，不是凭空消失）
    for (const 段 of [...左段, ...右段]) {
      const 行 = 段文(段)
      if (displayWidth(行) <= 内宽) 出.push(盒行(行, 内宽))
    }
  }

  // 「试试」两行：首行带标签，续行缩进到内容列。**装不下就换短档**（不折：折出来的半句更难读）
  const 续缩进 = `${缩进}${' '.repeat(标签宽)}`
  const 排 = (句们: readonly string[]): string[] => 句们.map((句, i) => (i === 0
    ? `${缩进}试试${' '.repeat(标签宽 - displayWidth('试试'))}${句}`
    : `${续缩进}${句}`))
  const 试试行 = [试试长, 试试短]
    .map(排)
    .find((行们) => 行们.every((行) => displayWidth(行) <= 内宽)) ?? []
  if (试试行.length > 0) {
    出.push(盒行('', 内宽))
    for (const 行 of 试试行) 出.push(盒行(行, 内宽))
  }
  出.push(盒行('', 内宽))
  出.push(底边(内宽))
  return 出
}
