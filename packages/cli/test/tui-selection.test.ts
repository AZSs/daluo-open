import { describe, expect, it } from 'vitest'

import { bodyRows } from '../src/tui/chrome.ts'
import {
  反色列区间,
  正规化,
  解析鼠标,
  切片列,
  选中区间,
  选中文本,
  词边界,
  type 选区,
} from '../src/tui/selection.ts'
import { emptyTui, type TuiModel } from '../src/tui/screen.ts'
import { DARK } from '../src/tui/theme.ts'

/**
 * 鼠标拖选 + 复制（2026-11-25，spec/tui.md 刀94；对齐 claudecode 的 TUI 内选中）。
 *
 * 现场：用户「tui 里的文字不支持选中呀」——TUI 开了鼠标上报换滚轮，终端原生拖选被接管。
 * claudecode 的做法是自己实现选中；这一刀补同一格，判据钉在**纯函数**上（选区换算 / 反色 /
 * 取文本 / 词边界 / 鼠标解析），接线由 `tui-interactive-e2e` 之外的渲染判据看。
 *
 * 坐标口径（判据要能分辨）：`row` = 绝对正文行号（不含滚动窗口 / 不含钉底空行）、
 * `col` = **显示列**（CJK 宽 2，与鼠标 x 同一把尺子）。
 */
const 反色 = '\u001b[7m'
const 反色止 = '\u001b[27m'

describe('选区坐标（正规化 / 区间）', () => {
  it('★ 锚与焦谁在前都行：反向拖选得到同一段', () => {
    const 正: 选区 = { 锚: { row: 0, col: 1 }, 焦: { row: 2, col: 3 } }
    const 反: 选区 = { 锚: 焦_(), 焦: 正.锚 }
    function 焦_() { return { row: 2, col: 3 } }
    expect(正规化(反)).toEqual(正规化(正))
    expect(选中文本(正, ['abcd', 'efgh', 'ijkl'])).toBe(选中文本(反, ['abcd', 'efgh', 'ijkl']))
  })

  it('★ 首行从锚列起、末行到焦列止、中间整行', () => {
    const sel: 选区 = { 锚: { row: 1, col: 2 }, 焦: { row: 3, col: 2 } }
    expect(选中区间(sel, 0, 10), '不在选区').toBeUndefined()
    expect(选中区间(sel, 1, 10)).toEqual({ from: 2, to: 10 })
    expect(选中区间(sel, 2, 10)).toEqual({ from: 0, to: 10 })
    expect(选中区间(sel, 3, 10)).toEqual({ from: 0, to: 2 })
    expect(选中区间(sel, 4, 10)).toBeUndefined()
  })

  it('★ 零宽（点一下没拖）不算选区', () => {
    const sel: 选区 = { 锚: { row: 0, col: 3 }, 焦: { row: 0, col: 3 } }
    expect(选中区间(sel, 0, 10)).toBeUndefined()
  })
})

describe('取文本（按显示列，CJK 不许错位）', () => {
  it('★ 中英混排按列切：`中文abc` 的第 2–5 列 = `文a`', () => {
    // 列：中 0-1，文 2-3，a 4，b 5，c 6
    expect(切片列('中文abc', 2, 5)).toBe('文a')
    expect(切片列('中文abc', 0, 4)).toBe('中文')
    expect(切片列('中文abc', 5, 99)).toBe('bc')
  })

  it('★ 带 SGR 的行：切出来的是净文本（不着色、不带转义）', () => {
    const 彩 = `\u001b[31m中文\u001b[0mabc`
    expect(切片列(彩, 0, 4)).toBe('中文')
    expect(切片列(彩, 4, 6)).toBe('ab')
  })

  it('★ 多行选区：逐行去行尾空白、首尾空行丢掉（与终端拖选手感一致）', () => {
    const sel: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 3, col: 6 } }
    const 文本 = 选中文本(sel, ['', '第一行   ', '第二行', '  尾巴  '])
    expect(文本).toBe('第一行\n第二行\n  尾巴')
  })

  it('★ 行数不足时跳过（不抛、不补空串）', () => {
    const sel: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 5, col: 2 } }
    expect(选中文本(sel, ['ab'])).toBe('ab')
  })
})

describe('反色（渲染侧）', () => {
  it('★ 只在区间内插反色，其余字节不动', () => {
    const out = 反色列区间('abcdef', 2, 4)
    expect(out).toBe(`ab${反色}cd${反色止}ef`)
  })

  it('★ 宽字符整格命中（列落在 `文` 的任意一列都把它染色）', () => {
    // 中 0-1，文 2-3，a 4
    expect(反色列区间('中文a', 3, 4)).toBe(`中${反色}文${反色止}a`)
    expect(反色列区间('中文a', 2, 3)).toBe(`中${反色}文${反色止}a`)
  })

  it('★ 区间内的全重置要补回反色（否则后半截变回原样）', () => {
    const line = `a\u001b[31mb\u001b[0mc`
    const out = 反色列区间(line, 0, 3)
    expect(out.endsWith(反色止), '收尾必须关反色').toBe(true)
    expect(out.split('\u001b[0m')[1], '重置之后要重新打开').toContain(反色)
  })

  it('★ 空区间 / 空行：原样返回（不插任何序列）', () => {
    expect(反色列区间('abc', 2, 2)).toBe('abc')
    expect(反色列区间('', 0, 3)).toBe('')
  })
})

describe('双击选词（非空白连续段）', () => {
  it('★ 拉丁词：点在词中任意处选整词', () => {
    expect(词边界('foo bar baz', 5)).toEqual({ from: 4, to: 7 })
    expect(词边界('foo bar baz', 4)).toEqual({ from: 4, to: 7 })
  })

  it('★ 中文按空白划段（没有空格分词，这是唯一不会选错的机械规则）', () => {
    expect(词边界('这是 一段 中文', 0)).toEqual({ from: 0, to: 4 })
    expect(词边界('这是 一段 中文', 4), '落在空格上 ⇒ 只选这一格').toEqual({ from: 4, to: 5 })
  })

  it('★ 空行 / 越界列不抛', () => {
    expect(词边界('', 0)).toEqual({ from: 0, to: 0 })
    expect(词边界('ab', 99)).toEqual({ from: 0, to: 2 })
  })
})

describe('SGR 鼠标解析', () => {
  it('★ 按下 / 移动 / 松开三种都认（x/y 是终端 1 基坐标）', () => {
    expect(解析鼠标('\u001b[<0;21;33M')).toEqual({ 按钮: 0, x: 21, y: 33, 松开: false })
    expect(解析鼠标('\u001b[<32;22;33M')).toEqual({ 按钮: 32, x: 22, y: 33, 松开: false })
    expect(解析鼠标('\u001b[<0;22;33m')).toEqual({ 按钮: 0, x: 22, y: 33, 松开: true })
    expect(解析鼠标('不是鼠标')).toBeUndefined()
    // ink 会切掉开头 ESC（实测口径，见 `mouse.ts` 的 `滚轮行数` 注释）——不带 ESC 的形态必须照样认
    expect(解析鼠标('[<0;21;33M')).toEqual({ 按钮: 0, x: 21, y: 33, 松开: false })
  })
})

describe('渲染接线：bodyRows 按绝对行号上反色', () => {
  const 模型 = (): TuiModel => ({
    ...emptyTui(),
    entries: [{ role: 'assistant', text: 'aaa\nbbb\nccc' }],
  })

  it('★ 选区命中哪一行就只在那一行插反色（首行有标记列，列号是显示列）', () => {
    const 行 = bodyRows({ helpOpen: false, help: { lines: [] }, model: 模型(), height: 30, 宽: 20, 主题: DARK,
      选中: { 锚: { row: 1, col: 2 }, 焦: { row: 1, col: 5 } } })
    const 有反色 = 行.filter((l) => l.includes(反色))
    expect(有反色, '只有一行被染色').toHaveLength(1)
    expect(有反色[0]).toContain(`bbb`)
  })

  it('★ 选区之外的行一个字节都不变（阴性对照）', () => {
    const 无 = bodyRows({ helpOpen: false, help: { lines: [] }, model: 模型(), height: 30, 宽: 20, 主题: DARK })
    expect(无.join('\n')).not.toContain(反色)
  })
})
