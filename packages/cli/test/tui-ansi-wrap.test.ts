/**
 * 带 ANSI 的按宽折行（spec/tui.md 刀31）。
 *
 * 为什么值得单开一份判据：这一层最容易出的是**看不见的错**——折点落在染色中间时，第一行断了色、
 * 第二行还是白的（终端里看着像「高亮掉了」，却没有任何报错）；代码框的 `│ ` 掉了也只是版式不对。
 * 所以判据一律按 **① 每行不超宽（displayWidth 实测，ANSI 不着色不算宽）② 每行自己闭色 ③ 拼回原文
 * 逐字不差** 三条量出来，而不是眼看。
 *
 * 用例里手写 ANSI 而不是用 chalk：vitest 的 stdout 不是 tty ⇒ chalk 默认降级成无色（还要临时拨
 * `chalk.level`），手写的转义序列既确定又能盖到真彩/256 这类 chalk 不一定会产出的形状。
 */
import { describe, expect, it } from 'vitest'

import { wrapAnsiToWidth } from '../src/tui/ansi-wrap.ts'
import { displayWidth, wrapToWidth } from '../src/tui/text-width.ts'

const 红 = '\u001b[31m'
const 灰 = '\u001b[90m'
const 粗 = '\u001b[1m'
const 清零 = '\u001b[0m'
const 前景清 = '\u001b[39m'

/** 剥掉转义序列（判「拼回原文」用）。 */
const 剥 = (s: string): string => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
/** 每行都不超过 `宽` 列（按显示列，ANSI 不算宽）。 */
function 每行不超(行: readonly string[], 宽: number): void {
  for (const l of 行) expect(displayWidth(l), `超宽：${JSON.stringify(l)}`).toBeLessThanOrEqual(宽)
}
/** 行内**不许留悬空的样式**：开了色就得在本行里收掉（否则色会漫到屏上别处）。 */
function 每行闭色(行: readonly string[]): void {
  for (const l of 行) {
    const 开着 = (剥(l) !== l) && !/\u001b\[(0|39|49|22|23|24|27|29)m/.test(l)
    if (开着) expect(l.endsWith('\u001b[0m'), `${JSON.stringify(l)} 的样式没在本行收掉`).toBe(true)
  }
}

describe('wrapAnsiToWidth（带 ANSI 的按宽折行，刀31）', () => {
  it('装得下就**原样一行**（一行进一行出：逐字节相同，调用方不必先判一次）', () => {
    expect(wrapAnsiToWidth(`${红}短${前景清}`, 20)).toEqual([`${红}短${前景清}`])
    expect(wrapAnsiToWidth('', 10)).toEqual([''])
    expect(wrapAnsiToWidth('任意', 0)).toEqual(['任意'])
  })

  it('不带 ANSI 时与 `wrapToWidth` **同一份规则**（同一段文本，两边结果逐字相同）', () => {
    for (const 宽 of [4, 7, 13]) {
      expect(wrapAnsiToWidth('缓存靠 hash 算，键是用户 id 与请求路径', 宽))
        .toEqual(wrapToWidth('缓存靠 hash 算，键是用户 id 与请求路径', 宽))
    }
  })

  it('★ 悬挂前缀自己带的那个空格**不算断点**（否则 `• ` 后面一长串没空格的正文会让首行只剩 `•`）', () => {
    const 行 = wrapAnsiToWidth(`• ${'长'.repeat(60)}`, 10, '  ')
    每行不超(行, 10)
    expect(行[0]!.startsWith('• 长'), '首行是「记号 + 正文」，不是孤零零一个记号').toBe(true)
    for (const l of 行.slice(1)) expect(l.startsWith('  '), '续行是悬挂缩进').toBe(true)
    expect(行.join('').replace(/^• /, '').replace(/ {2}/g, ''), '正文一字不差').toBe('长'.repeat(60))
  })

  it('★ 折点落在染色中间：第二行**重放**当前色，第一行**自己收色**（否则高亮会掉）', () => {
    // 刀39 起断点规则变了：按列能到第 7 列（`aaa bbb`）就不退回第 3 列那个空白——断点落在空格上
    // 也不算劈词，退回去白扔 4 列。旧期望是 `aaa` + `bbb ccc`。
    const 行 = wrapAnsiToWidth(`${红}aaa bbb ccc${前景清}`, 7)
    expect(行).toEqual([`${红}aaa bbb${清零}`, `${红}ccc${前景清}`])
    每行不超(行, 7)
    每行闭色(行)
    expect(剥(行.join('')), '拼回来还是原话（断点那个空白允许丢）').toBe('aaa bbbccc')
  })

  it('★ 悬挂前缀计入宽：代码框/引用的续行每行都带 `│ ` 且不超宽', () => {
    const 原文 = 'const 很长的变量名 = something.really.long.chain(参数一, 参数二)'
    const 行 = wrapAnsiToWidth(`${灰}│ ${原文}`, 20, `${灰}│ `)
    expect(行.length).toBeGreaterThan(1)
    每行不超(行, 20)
    每行闭色(行)
    for (const l of 行) expect(剥(l).startsWith('│ '), `续行丢了边框：${JSON.stringify(l)}`).toBe(true)
    // 正文一字不差——但要按「空白弹性」比：断点那个空白是丢掉的（与 `wrapToWidth` 同规则），
    // 所以两边都去掉空白再比；这一条能抓住的是**正文重复/丢失**（刀31 修的就是这里的重复输出）。
    const 无空 = (s: string): string => s.replace(/\s+/g, '')
    expect(无空(剥(行.join('')).replace(/│ /g, '')), '正文一字不差（断点那个空白允许丢）').toBe(无空(原文))
  })

  it('★ 宽字符不切半格，且 256 色 / 真彩这类多段参数不会记错族', () => {
    const 行1 = wrapAnsiToWidth('中文中文中文', 5)
    每行不超(行1, 5)
    expect(行1.join('')).toBe('中文中文中文')
    const 彩 = '\u001b[38;5;208m'
    const 行2 = wrapAnsiToWidth(`${彩}abcdef${前景清}`, 3)
    每行不超(行2, 3)
    每行闭色(行2)
    expect(剥(行2.join('')), '拼回来一字不差').toBe('abcdef')
    expect(行2[1], '真彩/256 色也要重放（族认的是 38 开头）').toContain(彩)
  })

  it('★ 嵌套样式（粗体里套色）：续行重放的是**折点处还开着的那一套**', () => {
    const 行 = wrapAnsiToWidth(`${粗}aaa${红}bbb ccc${前景清}ddd${清零}`, 6)
    每行不超(行, 6)
    每行闭色(行)
    expect(剥(行.join('')).replace(/ /g, ''), '拼回来一字不差').toBe('aaabbbcccddd')
  })

  it('极小宽 / 悬挂前缀自己就装不下 ⇒ 不折（不原地打转、不一行一个字）', () => {
    expect(wrapAnsiToWidth('中文', 1)).toEqual(['中文'])
    expect(wrapAnsiToWidth('很长的一句话很长的一句话', 3, '│ ')).toEqual(['很长的一句话很长的一句话'])
  })

  /**
   * 刀35：避头尾在**带 ANSI + 悬挂前缀**这条路上也要生效——引用块整段是「`│ ` + 正文」，
   * 中文按列硬断时 `，` 会落到行首。判据三条：每行不超宽、每行自己闭色、拼回来一字不差。
   */
  it('★ 避头尾：下一行不以 `，` 开头（退一个字，不是硬塞进上一行）', () => {
    const 行 = wrapAnsiToWidth(`${灰}│ 甲乙丙丁，戊己${前景清}`, 10, `${灰}│ `)
    expect(剥(行[0]!), '退掉「丁」，让「丁，」一起到下一行').toBe('│ 甲乙丙')
    每行不超(行, 10)
    每行闭色(行)
    for (const l of 行) expect(剥(l).startsWith('│ '), `续行丢了边框：${JSON.stringify(l)}`).toBe(true)
    expect(剥(行.join('')).replace(/│ /g, '')).toBe('甲乙丙丁，戊己')
  })

  /**
   * 刀39：断点规则（只在会劈开 ASCII 词时才退到空白）在这条路上也要与 `wrapToWidth` **逐字同源**。
   * 引用块 / 代码框走的是这一层，两处规则一旦漂开，同一条中文在正文里折 40 列、在引用里折 8 列。
   */
  it('★ 中文长串不留早空白当断点（与 `wrapToWidth` 逐行相同）', () => {
    const 原 = '↑ / ↓  —  编辑区内走光标然后一直继续下去不要停'
    const 行 = wrapAnsiToWidth(`${红}${原}${前景清}`, 40)
    expect(行.map((l) => 剥(l)), '刀39 之前首行只有 8 列').toEqual(wrapToWidth(原, 40))
    expect(剥(行[0]!), '首行用满版心').toBe('↑ / ↓  —  编辑区内走光标然后一直继续下去')
    每行不超(行, 40)
    每行闭色(行)
  })

  /** 刀40：劈开词时退到**词头**（整词挪下去），而不是退到上一个空白。 */
  it('★ 词整块挪到下一行（`/status` 不许被切成 `/stat` + `us`）', () => {
    const 原 = '↑ / ↓  —  编辑区内走光标；到头则翻输入历史；模态面板（/model、/rewind、/theme、/status）里移动候选'
    const 行 = wrapAnsiToWidth(`${灰}│ ${原}${前景清}`, 76, `${灰}│ `)
    expect(行.map((l) => 剥(l)), '旧实况：首行只到 `↑ / ↓  —`，第二行末尾把 `/status` 切成 `/stat`')
      .toEqual([
        '│ ↑ / ↓  —  编辑区内走光标；到头则翻输入历史；模态面板（/model、/rewind、',
        '│ /theme、/status）里移动候选',
      ])
    每行不超(行, 76)
    每行闭色(行)
  })

  /** 刀42：比一行还长的路径在**软分隔**（`/`）之后断——代码框/引用里的长路径走的就是这一层。 */
  it('★ 长路径断在 `/` 之后，不劈成 `…4834.` + `jsonl`', () => {
    const 原 = '/private/var/folders/t5/8wf84qq16pq1rxfzz07nbj5c0000gn/T/daluo-tui-e2e-x/.daluo/sessions/s-1792377004834.jsonl'
    const 行 = wrapAnsiToWidth(`${灰}│ ${原}${前景清}`, 76, `${灰}│ `)
    expect(行.map((l) => 剥(l))).toEqual([
      '│ /private/var/folders/t5/8wf84qq16pq1rxfzz07nbj5c0000gn/T/daluo-tui-e2e-x/',
      '│ .daluo/sessions/s-1792377004834.jsonl',
    ])
    for (const l of 行) expect(剥(l).endsWith('.'), `断在点号后面了：${JSON.stringify(剥(l))}`).toBe(false)
    每行不超(行, 76)
    每行闭色(行)
    expect(剥(行.join('')).replace(/│ /g, '').replace(/\s+/g, ''), '一字不差').toBe(原)
  })
})
