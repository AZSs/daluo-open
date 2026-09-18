import { describe, expect, it } from 'vitest'

import { ansiLines, hasSgr } from '../../src/terminal/ansi.ts'

/**
 * 终端文本 → 带颜色的行（spec/web-terminal.md 的「真终端」那一片；结构取源 dsh `ui-primitives/src/ansi.ts`）。
 *
 * 判据的输入全是**真工具吐的字节**：chalk 的颜色与闭合码、进度条的 `\r` 重画、`ESC[K` 擦行、
 * 256 色与真彩色、宽字符的列算术。这一层的价值就在这些边角，编输入证明不了什么。
 */

describe('ANSI 层：颜色与光标语义（拿真字节跑）', () => {
  it('★ 基础色映射到语义 token；黑/白 → 主墨、亮黑 → 三级墨（dsh 的表逐条）', () => {
    const red = ansiLines('\u001b[31mred\u001b[39m')
    expect(red).toEqual([[{ text: 'red', style: { fg: 'var(--daluo-alias-state-error-primary)' } }]])
    expect(ansiLines('\u001b[32mg\u001b[0m')[0]![0]!.style.fg).toBe('var(--daluo-alias-state-success-primary)')
    expect(ansiLines('\u001b[33my\u001b[0m')[0]![0]!.style.fg).toBe('var(--daluo-alias-state-warn-primary)')
    expect(ansiLines('\u001b[34mb\u001b[0m')[0]![0]!.style.fg).toBe('var(--daluo-alias-state-business-primary)')
    expect(ansiLines('\u001b[30mblack\u001b[0m')[0]![0]!.style.fg, '黑落到主墨（不跟底色撞）').toBe('var(--daluo-alias-label-primary)')
    expect(ansiLines('\u001b[90mbrightBlack\u001b[0m')[0]![0]!.style.fg).toBe('var(--daluo-alias-label-tertiary)')
    // 品红/青没有对应 token ⇒ 照 dsh 落字面 rgb
    expect(ansiLines('\u001b[35mm\u001b[0m')[0]![0]!.style.fg).toMatch(/^rgb\(187, 0, 187\)$/)
  })

  it('★ 属性：粗体/暗淡/斜体/下划线/删除线/隐藏，以及**闭合码真闭合**（chalk 每条都写）', () => {
    expect(ansiLines('\u001b[1mbold\u001b[22m\u001b[0m')[0]![0]!.style).toEqual({ bold: true })
    expect(ansiLines('\u001b[2mdim\u001b[22m')[0]![0]!.style).toEqual({ dim: true })
    expect(ansiLines('\u001b[4mu\u001b[24m')[0]![0]!.style).toEqual({ underline: true })
    expect(ansiLines('\u001b[9ms\u001b[29m')[0]![0]!.style).toEqual({ strike: true })
    // 状态机而不是累积：同色但换属性时，闭合码要把属性清掉（不然会 O(n²) 地往上叠）
    const mixed = ansiLines('\u001b[1mb\u001b[22m-only')[0]!
    expect(mixed[0]!.style).toEqual({ bold: true })
    expect(mixed[1]!, '闭合之后回到无色无属性').toEqual({ text: '-only', style: {} })
  })

  it('★ 256 色与真彩色：照 xterm 标准算 rgb（前 16 项与基础表一致）', () => {
    expect(ansiLines('\u001b[38;5;9mx\u001b[0m')[0]![0]!.style.fg, '9 就是亮红').toBe('var(--daluo-alias-state-error-secondary)')
    expect(ansiLines('\u001b[38;5;196mx\u001b[0m')[0]![0]!.style.fg).toBe('rgb(255, 0, 0)')
    expect(ansiLines('\u001b[38;5;244mx\u001b[0m')[0]![0]!.style.fg).toBe('rgb(128, 128, 128)')
    expect(ansiLines('\u001b[38;2;12;34;56mx\u001b[0m')[0]![0]!.style.fg).toBe('rgb(12, 34, 56)')
    expect(ansiLines('\u001b[48;2;1;2;3mx\u001b[0m')[0]![0]!.style.bg).toBe('rgb(1, 2, 3)')
  })

  it('★ `\\r` 是**回行首重画**，不是换行（进度条靠它：当换行会刷出一屏）', () => {
    const lines = ansiLines('50%\r100%\nnext')
    expect(lines, '还是一行：\\r 不该切行').toHaveLength(2)
    expect(lines[0]!.map((s) => s.text).join(''), '后半截覆盖前半截').toBe('100%')
    expect(lines[1]![0]!.text).toBe('next')
    // 真工具的长短不一：短的重画要**盖掉**长的那份尾巴
    expect(ansiLines('abcdef\rXY')[0]!.map((s) => s.text).join('')).toBe('XYcdef')
  })

  it('★ 退格与 `ESC[K` 擦行（擦掉的空白不该留在行尾）', () => {
    // 真终端里 `2K` 是**整行**擦、光标不动 ⇒ 常见写法是「2K + \r + 新内容」
    expect(ansiLines('\u001b[2K\rfoo')[0]!.map((s) => s.text).join('')).toBe('foo')
    expect(ansiLines('old text\u001b[2K\rnew')[0]!.map((s) => s.text).join('')).toBe('new')
    expect(ansiLines('abc\b\bZ')[0]!.map((s) => s.text).join('')).toBe('aZc')
    expect(ansiLines('loading…\u001b[K')[0]!.map((s) => s.text).join('')).toBe('loading…')
    expect(ansiLines('progress 50%\r\u001b[Kdone')[0]!.map((s) => s.text).join(''), '擦到行尾再写').toBe('done')
    expect(ansiLines('abc \u001b[K')[0]!.map((s) => s.text).join(''), '行尾空白丢掉').toBe('abc')
  })

  it('★ 一行的颜色跨了多次切换也不串（状态跟着走）', () => {
    const spans = ansiLines('\u001b[31mred\u001b[32mgreen\u001b[0mplain')[0]!
    expect(spans.map((s) => [s.text, s.style.fg])).toEqual([
      ['red', 'var(--daluo-alias-state-error-primary)'],
      ['green', 'var(--daluo-alias-state-success-primary)'],
      ['plain', undefined],
    ])
  })

  it('★ 宽字符只影响光标列算术（`\\b` 退一格不该劈开汉字）', () => {
    // 「中文」占 4 列；退一格退到第 3 列（「文」的中缝）——重画时按格覆盖，不产生半个字
    const out = ansiLines('中文\bX')[0]!.map((s) => s.text).join('')
    expect(out.length, '有东西被覆盖').toBeGreaterThan(0)
    expect(out.startsWith('中'), '第一个字完好').toBe(true)
  })

  it('★ 反显（`7`）解析时就交换前景/背景（与 dsh 交给 anser 做的事一致）', () => {
    const span = ansiLines('\u001b[31;7mx\u001b[0m')[0]![0]!
    expect(span.style.bg).toBe('var(--daluo-alias-state-error-primary)')
    expect(span.style.fg, '前景回到默认（无色）').toBeUndefined()
    const both = ansiLines('\u001b[31;44;7mx\u001b[0m')[0]![0]!
    expect(both.style.fg).toBe('var(--daluo-alias-state-business-primary)')
    expect(both.style.bg).toBe('var(--daluo-alias-state-error-primary)')
  })

  it('★ 纯文本路径：无色无属性（一个段、空 style），hasSgr 只认 CSI', () => {
    expect(ansiLines('plain text')).toEqual([[{ text: 'plain text', style: {} }]])
    expect(hasSgr('plain')).toBe(false)
    expect(hasSgr('\u001b[31mx')).toBe(true)
    expect(ansiLines('a\n\nb')[1], '空行给空数组').toEqual([])
  })

  it('★ 真工具的输出整段过一遍（git 的彩色 status + 进度条）', () => {
    // git 打开 color.ui=always 时的形态：每段各自上色、各自复位
    const git = '\u001b[31m M\u001b[32m A\u001b[0m src/a.ts\n'
    const spans = ansiLines(git)[0]!
    expect(spans[0]!.style.fg).toBe('var(--daluo-alias-state-error-primary)')
    expect(spans[1]!.style.fg).toBe('var(--daluo-alias-state-success-primary)')
    expect(spans.map((s) => s.text).join('')).toBe(' M A src/a.ts')
    // npm 一类的进度：原地重画多次，最后只剩最后一帧
    const progress = '⠋ 1/3\r⠙ 2/3\r⠹ 3/3 done\n'
    expect(ansiLines(progress)[0]!.map((s) => s.text).join('')).toBe('⠹ 3/3 done')
  })
})
