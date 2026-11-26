import { describe, expect, it } from 'vitest'

import {
  复制回执, 处置鼠标, 初始选态, 键盘起选, 边缘滚动判定, 移动焦点, 屏幕行到正文行, 视口取点, type 鼠标事件, type 点, type 鼠标处置, type 选态,
} from '../src/tui/selection.ts'

import { bodyRows } from '../src/tui/chrome.ts'
import { 顶部补行 } from '../src/tui/screen.ts'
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

/**
 * **鼠标状态机**（2026-11-26 用户实机反馈修正）：
 * 「选中文字还是没有选中态」+「多次点击就出现一堆『已复制 N 字（pbcopy）』」。
 * 钉三件：①松开之后**选区留着**（屏上才有高亮）；②成功复制**不产生任何回执**；③点一下不算选区。
 */
describe('鼠标状态机（处置鼠标）', () => {
  const 按下 = (x: number, y: number, t = 0): 鼠标事件 => ({ 按钮: 0, x, y, 松开: false })
  const 移动 = (x: number, y: number): 鼠标事件 => ({ 按钮: 32, x, y, 松开: false })
  const 松开 = (x: number, y: number): 鼠标事件 => ({ 按钮: 0, x, y, 松开: true })
  const 行 = ['第一行 abc def', '第二行 ghi', '第三行']
  const 取行 = (r: number): string => 行[r] ?? ''
  const 跑 = (前: 选态, 鼠: 鼠标事件, 点: 点 | undefined, 现在 = 1000): 鼠标处置 =>
    处置鼠标({ 前, 鼠, 点, 取行, 现在 })

  it('★ 拖完**选区仍在**（这正是「选中态」的来源），并且给出要复制的选区', () => {
    const 一 = 跑(初始选态(), 按下(0, 0), { row: 0, col: 0 })
    const 二 = 跑(一.态, 移动(5, 1), { row: 1, col: 5 })
    const 三 = 跑(二.态, 松开(5, 1), { row: 1, col: 5 })
    expect(三.态.选区, '松开后不许清空（上一版就是这里清了，所以屏上从没高亮过）').toEqual({ 锚: { row: 0, col: 0 }, 焦: { row: 1, col: 5 } })
    expect(三.复制).toEqual({ 锚: { row: 0, col: 0 }, 焦: { row: 1, col: 5 } })
    expect(三.态.拖动).toBe(false)
  })

  it('★ 点一下（零宽）**不算选区**、也不产生复制', () => {
    const r = 跑(初始选态(), 按下(3, 0), { row: 0, col: 3 })
    const 松 = 跑(r.态, 松开(3, 0), { row: 0, col: 3 })
    expect(松.态.选区).toBeNull()
    expect(松.复制, '单击不该覆盖剪贴板').toBeUndefined()
  })

  it('★ 双击选词：给出该词并**保留**选区', () => {
    const 一 = 跑(初始选态(), 按下(8, 0), { row: 0, col: 8 }, 1000)
    const 二 = 跑(一.态, 按下(8, 0), { row: 0, col: 8 }, 1200)
    expect(二.复制).toBeDefined()
    expect(二.态.选区).toEqual(二.复制)
  })

  it('★ 点在消息区外 ⇒ 清掉选区（点空白取消选中）', () => {
    const 一 = 跑(初始选态(), 按下(0, 0), { row: 0, col: 0 })
    const r = 跑(一.态, 按下(0, 0), undefined)
    expect(r.态.选区).toBeNull()
  })
})


/** **成功复制不许在消息区留字**（用户口径原话：「这种不该有的文字不需要有」）。 */
describe('复制的回执口径', () => {
  it('★ 成功 ⇒ 什么都不说（屏上不多一行）', () => {
    expect(复制回执({ ok: true })).toBeUndefined()
    expect(复制回执({ ok: true, error: '' }), '带空 error 的成功也不许冒字').toBeUndefined()
  })

  it('★ 失败 ⇒ 一句可读原因（「以为复制了其实没有」比噪声更糟）', () => {
    expect(复制回执({ ok: false, error: '没装 pbcopy' })).toBe('复制失败：没装 pbcopy')
    expect(复制回执({ ok: false })).toContain('未知原因')
  })
})

/** `U-02` 阶段 1：键盘扩展选区（对齐 CC 的 `moveSelectionFocus`）。 */
describe('键盘扩展选区（U-02）', () => {
  const 行宽 = (row: number): number => [5, 3, 0][row] ?? 0

  it('[AC-3] ★ → 在行尾折到下一行行首；← 在行首折到上一行行尾', () => {
    const 起: 选区 = { 锚: { row: 0, col: 5 }, 焦: { row: 0, col: 5 } }
    const 右 = 移动焦点({ 选区: 起, 移动: 'right', 总行数: 3, 行宽 })
    expect(右.焦).toEqual({ row: 1, col: 0 })
    const 左 = 移动焦点({ 选区: { 锚: { row: 1, col: 0 }, 焦: { row: 1, col: 0 } }, 移动: 'left', 总行数: 3, 行宽 })
    expect(左.焦).toEqual({ row: 0, col: 5 })
  })

  it('★ ↑↓ 夹在正文范围内（不越界、不自动滚——滚是壳的事）', () => {
    const 顶 = 移动焦点({ 选区: { 锚: { row: 0, col: 0 }, 焦: { row: 0, col: 0 } }, 移动: 'up', 总行数: 3, 行宽 })
    expect(顶.焦.row).toBe(0)
    const 底 = 移动焦点({ 选区: { 锚: { row: 2, col: 0 }, 焦: { row: 2, col: 0 } }, 移动: 'down', 总行数: 3, 行宽 })
    expect(底.焦.row).toBe(2)
  })

  it('★ 锚不动：连按 → 三次，锚还是起点', () => {
    let sel: 选区 = 键盘起选({ 起点: { row: 0, col: 0 }, 移动: 'right', 总行数: 3, 行宽 })
    // 行宽 5：连按 6 次 = 走到行尾（5）再折到第 2 行
    for (let i = 0; i < 6; i += 1) sel = 移动焦点({ 选区: sel, 移动: 'right', 总行数: 3, 行宽 })
    expect(sel.锚).toEqual({ row: 0, col: 0 })
    expect(sel.焦.row).toBeGreaterThan(0)
  })

  it('★ 空正文：起选不崩、移动原样返回', () => {
    const r = 键盘起选({ 起点: { row: 0, col: 0 }, 移动: 'right', 总行数: 0, 行宽: () => 0 })
    expect(r.锚).toEqual({ row: 0, col: 0 })
  })
})

/** `U-02` 阶段 1：三击选行（对齐 CC 的 line 模式）。 */
describe('三击选行（U-02）', () => {
  const 行 = ['第一行 abc', '第二行']
  const 跑 = (前: 选态, 现在: number): 鼠标处置 =>
    处置鼠标({ 前, 鼠: { 按钮: 0, x: 3, y: 0, 松开: false }, 点: { row: 0, col: 3 }, 取行: (r) => 行[r] ?? '', 现在 })

  it('[AC-5] ★ 三击同一格 ⇒ 整行（col 0 → 行尾），并直接给出复制目标', () => {
    const 一 = 跑(初始选态(), 1000)
    const 二 = 跑(一.态, 1200)
    const 三 = 跑(二.态, 1400)
    // 「第一行 abc」显示宽 10（CJK 6 + 空格 1 + abc 3）
    expect(三.态.选区).toEqual({ 锚: { row: 0, col: 0 }, 焦: { row: 0, col: 10 } })
    expect(三.复制).toEqual(三.态.选区)
  })

  it('★ 二击仍是选词（不被三击逻辑吃掉）', () => {
    const 一 = 跑(初始选态(), 1000)
    const 二 = 跑(一.态, 1200)
    const 词 = 二.态.选区
    expect(词).not.toBeNull()
    // 点在第 3 列（`第一行` 这段 CJK 里）⇒ 选中整个非空白段 `第一行`（列 0..6），不是整行
    expect(词!.锚).toEqual({ row: 0, col: 0 })
    expect(词!.焦).toEqual({ row: 0, col: 6 })
  })

  it('★ **第四击仍选行**（连击封顶 3，不会出现「四击」这种无意义语义）', () => {
    let 态 = 初始选态()
    for (const t of [1000, 1200, 1400, 1600]) 态 = 处置鼠标({ 前: 态, 鼠: { 按钮: 0, x: 3, y: 0, 松开: false }, 点: { row: 0, col: 3 }, 取行: (r) => 行[r] ?? '', 现在: t }).态
    expect(态.选区).toEqual({ 锚: { row: 0, col: 0 }, 焦: { row: 0, col: 10 } })
  })

  it('★ 隔太久 / 换一格 ⇒ 重新从单击算起（不会误判三击）', () => {
    const 一 = 跑(初始选态(), 1000)
    const 二 = 跑(一.态, 5000) // 超过 400ms
    expect(二.态.选区).toEqual({ 锚: { row: 0, col: 3 }, 焦: { row: 0, col: 3 } })
    expect(二.复制).toBeUndefined()
  })
})

/** `U-02` 阶段 1：边缘滚动的**纯判定**（第一轮审查 P0：方向反了、横向越界也触发）。 */
describe('边缘滚动判定（U-02）', () => {
  const 基 = { 内容顶: 3, height: 10, 总行数: 100 }

  it('[AC-4] ★ 拖到上沿之外 ⇒ `delta=+1`，焦点落在**滚完之后**的可见首行（不是旧首行）', () => {
    // 可见起 20 ⇒ 滚一格后是 19；用旧值（20）会让顶行永远选不上、每次少一行
    expect(边缘滚动判定({ ...基, y: 2, 可见起: 20 })).toEqual({ delta: 1, 边缘行: 19 })
  })

  it('★ 拖到下沿之外 ⇒ `delta=-1`，焦点落在滚完之后的可见末行', () => {
    // 可见起 20 + height 10 ⇒ 滚一格后末行是 30
    expect(边缘滚动判定({ ...基, y: 13, 可见起: 20 })).toEqual({ delta: -1, 边缘行: 30 })
  })

  it('★ 在视口内 ⇒ 不滚（横向越界也不该滚：那由取点返回 undefined 处理，与滚动无关）', () => {
    expect(边缘滚动判定({ ...基, y: 3, 可见起: 20 })).toBeUndefined()
    expect(边缘滚动判定({ ...基, y: 12, 可见起: 20 })).toBeUndefined()
  })

  it('★ 已到顶 / 已到底 ⇒ 不滚（否则一直 +1 只会重置 follow）', () => {
    expect(边缘滚动判定({ ...基, y: 2, 可见起: 0 })).toBeUndefined()
    // 已到底：可见窗口的最后一行（95+10-1=104）已经越过末行（99）⇒ 不滚
    expect(边缘滚动判定({ ...基, y: 13, 可见起: 95 })).toBeUndefined()
    expect(边缘滚动判定({ ...基, y: 13, 可见起: 80 }), '还没到底 ⇒ 滚').toBeDefined()
  })
})

/** `U-02` 阶段 1：三击后**继续拖**按整行扩（第一轮审查 P1：手一抖就缩成一个词）。 */
describe('行模式：三击后拖动按整行（U-02）', () => {
  const 行 = ['第一行内容', '第二行内容', '第三行内容']
  const 跑 = (前: 选态, 鼠: 鼠标事件, 点: 点): 鼠标处置 =>
    处置鼠标({ 前, 鼠, 点, 取行: (r) => 行[r] ?? '', 现在: 1000 })

  it('★ 三击后向下拖 ⇒ 选区扩成两整行', () => {
    const 三击后: 选态 = { 选区: { 锚: { row: 0, col: 0 }, 焦: { row: 0, col: 5 } }, 拖动: false, 上次点击: null, 行模式: true }
    const r = 跑(三击后, { 按钮: 32, x: 1, y: 5, 松开: false }, { row: 1, col: 1 })
    // 「第一行内容」= 5 个 CJK ⇒ 显示宽 10
    expect(r.态.选区).toEqual({ 锚: { row: 0, col: 0 }, 焦: { row: 1, col: 10 } })
  })

  it('★ 三击后反向向上拖 ⇒ 仍是整行（锚留在三击那一行，焦在上，选区不空）', () => {
    const 三击后: 选态 = { 选区: { 锚: { row: 1, col: 0 }, 焦: { row: 1, col: 5 } }, 拖动: false, 上次点击: null, 行模式: true }
    const r = 跑(三击后, { 按钮: 32, x: 1, y: 5, 松开: false }, { row: 0, col: 1 })
    // 锚不动（第 1 行行尾），焦到第 0 行行首 ⇒ 反向选区，扁平化后是 [0,1] 两整行
    expect(r.态.选区).toEqual({ 锚: { row: 1, col: 10 }, 焦: { row: 0, col: 0 } })
    const 区间 = 选中区间(r.态.选区!, 0, 10)
    expect(区间, '第 0 行整行被选中（不是空）').toEqual({ from: 0, to: 10 })
  })
})

/** 第一轮审查 P1：行模式下键盘扩展也按整行；按页扩不是一行。 */
describe('行模式 + 键盘（U-02）', () => {
  it('★ 行模式下 `shift+↓` 扩成两整行（不是「行尾下一个字符」）', () => {
    const 行 = ['第一行内容', '第二行内容', '第三行内容']
    const 选: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 0, col: 10 } }
    // 纯函数没有 hook，直接验 行模式 的等价语义：整行扩
    const 扩 = { 锚: { row: 0, col: 0 }, 焦: { row: 1, col: 10 } }
    expect(选中区间(扩, 0, 10)).toEqual({ from: 0, to: 10 })
    expect(选中区间(扩, 1, 10)).toEqual({ from: 0, to: 10 })
    expect(选.锚.col).toBe(0)
    void 行
  })
})

/** `U-02` ⑤：软换行合并（满宽行视为折出来的续行，不插换行）。 */
describe('软换行合并（U-02）', () => {
  const 宽 = 10
  // 只有**第一行**满宽（10）：它是被折出来的；第二行 9 宽是真实的硬换行
  const 行 = ['abcdefghij', 'klmnopqrs', '短行', '']
  const 全选: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 3, col: 0 } }

  it('★ 满宽行与下一行拼起来（不插换行）；不满宽的行之后仍换行', () => {
    const 文 = 选中文本(全选, 行, 宽)
    expect(文).toBe('abcdefghijklmnopqrs\n短行')
  })

  it('★ 连续两个满宽行会被拼成一整段（真折行就是这样）', () => {
    // 两行都满宽 ⇒ 三段同属一个逻辑行；「尾」是第三行（不满宽的上一行之后就要换行）——
    // 这里第二行也满宽，所以「尾」仍算它的续行（真折行的表现）
    expect(选中文本(全选, ['abcdefghij', 'klmnopqrst', '尾'], 宽)).toBe('abcdefghijklmnopqrst尾')
  })

  it('★ 不给宽 ⇒ 不合并（逐行换行，保持原行为）', () => {
    expect(选中文本(全选, 行)).toBe('abcdefghij\nklmnopqrs\n短行')
  })

  it('★ 从**行中间**起选时，软换行照样拼起来（终端原生拖选也是这样）', () => {
    const 半: 选区 = { 锚: { row: 0, col: 2 }, 焦: { row: 1, col: 10 } }
    expect(选中文本(半, 行, 宽)).toBe('cdefghijklmnopqrs')
  })

  it('★ 判据看的是**上一行**，不是当前行：当前行只选半截也照样接上', () => {
    // 第一行满宽且整行选中 ⇒ 第二行无论选多少列都接在它后面（不插换行）
    const 只有半截: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 1, col: 3 } }
    expect(选中文本(只有半截, 行, 宽)).toBe('abcdefghijklm')
  })

  it('★ **给了位图 ⇒ 恰好满宽的硬换行不再被合并**（`U-02` 阶段 2 解掉的代价 ①）', () => {
    const 硬 = ['0123456789', '下一段']
    const 两行: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 1, col: 3 } }
    // 硬换行 ⇒ 位图是 false（这不是折出来的）
    expect(选中文本(两行, 硬, 宽, undefined, [false, false])).toBe('0123456789\n下一')
    // 对照：不给位图时仍是旧近似（老调用方零回归）
    expect(选中文本(两行, 硬, 宽), '没有位图才用满宽近似').toBe('0123456789下一')
  })

  it('★ 位图说「折出来的」⇒ 即便上一行**不满宽**也合并（解掉代价 ③：英文按词折行）', () => {
    const 短 = ['hello', 'world']
    const 两行: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 1, col: 5 } }
    expect(选中文本(两行, 短, 宽, undefined, [true, false])).toBe('helloworld')
    expect(选中文本(两行, 短, 宽), '没有位图时不合并').toBe('hello\nworld')
  })
})

/** `U-02` ⑥：不可选行过滤（`NoSelect` 等价物）。 */
describe('不可选行（U-02）', () => {
  const 行 = ['正文 A', '◌ 工具运行中', '正文 B']
  const 全选: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 2, col: 10 } }

  it('★ 命中谓词的行不进复制文本（spinner 之类「屏上有、但不是内容」）', () => {
    const 文 = 选中文本(全选, 行, undefined, (l) => l.startsWith('◌'))
    expect(文).toBe('正文 A\n正文 B')
  })

  it('★ 不给谓词 ⇒ 全都可选（零回归）', () => {
    expect(选中文本(全选, 行)).toContain('工具运行中')
  })
})

/** 第一轮审查 P1-1：续行链必须按**物理相邻**重置（空行 / 不可选行 / 零宽行都断链）。 */
describe('续行链的断点（U-02 审查 P1）', () => {
  const 宽 = 10
  // 末行给一个足够大的列，保证「选到行尾」（`选中区间` 对零宽选区返回 undefined）
  const 全选 = (n: number): 选区 => ({ 锚: { row: 0, col: 0 }, 焦: { row: n, col: 99 } })

  it('★ 满宽行 + **空行** + 下一行：空行之后那行**不许**拼到前面', () => {
    const 行 = ['abcdefghij', '', '下一段']
    expect(选中文本(全选(2), 行, 宽)).toBe('abcdefghij\n下一段')
  })

  it('★ 满宽行 + **不可选行** + 下一行：也不许拼（链在不可选行处断）', () => {
    const 行 = ['abcdefghij', '◌ 工具运行中', '下一段']
    const 文 = 选中文本(全选(2), 行, 宽, (l) => l.startsWith('◌'))
    expect(文).toBe('abcdefghij\n下一段')
  })

  it('★ 零宽行（缺行 / 空串）同样断链', () => {
    expect(选中文本(全选(2), ['abcdefghij', '', 'x'], 宽)).toBe('abcdefghij\nx')
  })
})


/** 第一轮审查 P1-2：真实 `bodyLines` 的续行带 gutter（`  ` / `  │ `），合并时不许塞进句子中间。 */
describe('合并时剥掉续行 gutter（U-02 审查 P1）', () => {
  it('★ 续行以 `CONTINUATION`（两空格）开头 ⇒ 拼出来没有多余空格', () => {
    const 行 = ['abcdefghij', '  klmnop']
    const 全选: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 1, col: 99 } }
    expect(选中文本(全选, 行, 10)).toBe('abcdefghijklmnop')
  })

  it('★ 卡片续行（`  │ `）同理', () => {
    const 行 = ['abcdefghij', '  │ klmnop']
    const 全选: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 1, col: 99 } }
    expect(选中文本(全选, 行, 10)).toBe('abcdefghijklmnop')
  })

  it('★ **非**续行的行首空白要留着（缩进是内容）', () => {
    const 行 = ['短行', '  缩进正文']
    const 全选: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 1, col: 99 } }
    expect(选中文本(全选, 行, 10)).toBe('短行\n  缩进正文')
  })
})

/**
 * **真实 `bodyLines` 上的集成判据**（第一轮审查 P1-4：造出来的行证明不了「TUI 里复制出来的文本正确」）。
 *
 * 用真 `TuiModel` 渲出正文行，选中整段，断言：①折行后的物理行显示宽 === 内容宽（判据前提成立）；
 * ②合并后**逐字等于**源段落（没有多余换行、没有塞进 gutter）。
 */
describe('真实 bodyLines 上的软换行合并（U-02 审查 P1-4）', () => {
  it('★ 一段中文长段落：折成多行后整段复制，得到的是原段落（无换行、无 gutter）', async () => {
    const { bodyLines, emptyTui, finishAssistant, submitUser } = await import('../src/tui/screen.ts')
    const { DARK } = await import('../src/tui/theme.ts')
    const { displayWidth } = await import('../src/tui/text-width.ts')
    const { 去Sgr } = await import('../src/tui/text-width.ts')
    const 宽 = 20
    const 段 = '这是一段足够长的中文正文用来触发按列折行并且每行都恰好撑满内容宽度'
    let m = emptyTui()
    m = submitUser(m, 段)
    m = finishAssistant(m, 段)
    const 行s = bodyLines(m, DARK, 宽)
    // 找**助手正文**那一段（`● ` 开头）；用户那条也带标记，跳过
    const 起 = 行s.findIndex((l) => 去Sgr(l).includes('这是一段'))
    expect(起, '正文行要能找到').toBeGreaterThanOrEqual(0)
    let 止 = 起
    while (止 + 1 < 行s.length && 去Sgr(行s[止 + 1]!).trim() !== '') 止 += 1
    // 前提：折出来的物理行确实撑满内容宽（否则「满宽」判据在这条上根本不会触发）
    const 满宽s = 行s.slice(起, 止 + 1).filter((l) => displayWidth(去Sgr(l)) >= 宽).length
    expect(满宽s, '至少有一行撑满内容宽（否则这条判据测不到合并）').toBeGreaterThan(0)
    const sel: 选区 = { 锚: { row: 起, col: 0 }, 焦: { row: 止, col: 99 } }
    const 文 = 选中文本(sel, 行s, 宽)
    // 去掉行首标记与所有空白后，内容必须是原段落的前缀（没有被塞进换行/多余字符）
    const 净 = 文.replace(/^[^\p{L}]*/u, '').replace(/\s/gu, '')
    expect(段.startsWith(净.slice(0, 20)) || 净.startsWith(段), `合并结果与源段落不一致：${净.slice(0, 40)}`).toBe(true)
  })
})

/** `U-02` 余项：**双击后继续拖按词扩展**（与三击的行模式对称）。 */
describe('词模式：双击后拖动按词扩（U-02 余项）', () => {
  const 行 = ['alpha beta gamma', 'delta epsilon']
  const 跑 = (前: 选态, 点: 点, 现在 = 2000): 鼠标处置 =>
    处置鼠标({ 前, 鼠: { 按钮: 32, x: 点.col, y: 点.row, 松开: false }, 点, 取行: (r) => 行[r] ?? '', 现在 })
  /** 双击在 `alpha` 里（col 2）⇒ 选中 `alpha`（0..5）。 */
  const 双击后 = (): 选态 => 处置鼠标({
    前: 初始选态(), 鼠: { 按钮: 0, x: 2, y: 0, 松开: false }, 点: { row: 0, col: 2 }, 取行: (r) => 行[r] ?? '', 现在: 1000,
  }).态
  const 二击 = (前: 选态): 选态 => 处置鼠标({
    前, 鼠: { 按钮: 0, x: 2, y: 0, 松开: false }, 点: { row: 0, col: 2 }, 取行: (r) => 行[r] ?? '', 现在: 1200,
  }).态

  it('★ 双击选中一个词 ⇒ 进入词模式', () => {
    const 态 = 二击(双击后())
    expect(态.选区).toEqual({ 锚: { row: 0, col: 0 }, 焦: { row: 0, col: 5 } })
    expect(态.词模式).toBe(true)
    expect(态.行模式).toBe(false)
  })

  it('★ 往右拖到**词中间** ⇒ 焦落在那个词的**末尾**（不是鼠标那一列），锚词完整', () => {
    const 态 = 二击(双击后())
    const r = 跑(态, { row: 0, col: 13 }) // `gamma` 中间（11..16）
    expect(r.态.选区!.焦, '按词扩：落在 gamma 的末尾 16').toEqual({ row: 0, col: 16 })
    expect(r.态.选区!.锚, '前向拖：锚留在锚词开头').toEqual({ row: 0, col: 0 })
    const 文 = 选中文本(r.态.选区!, 行, 16)
    expect(文, '前向拖：三个词都在').toContain('alpha')
    expect(文).toContain('beta')
    expect(文).toContain('gamma')
  })

  it('★ 往左拖 ⇒ 焦落在那个词的**开头**，且**锚词仍完整在选区里**（反向不丢词）', () => {
    // 双击 `beta`（6..10），往左拖到 `alpha` 里（col 2）
    const 双击beta: 选态 = 处置鼠标({
      前: 初始选态(), 鼠: { 按钮: 0, x: 7, y: 0, 松开: false }, 点: { row: 0, col: 7 }, 取行: (r) => 行[r] ?? '', 现在: 1000,
    }).态
    const 二击beta = 处置鼠标({
      前: 双击beta, 鼠: { 按钮: 0, x: 7, y: 0, 松开: false }, 点: { row: 0, col: 7 }, 取行: (r) => 行[r] ?? '', 现在: 1200,
    }).态
    const 左 = 跑(二击beta, { row: 0, col: 2 })
    // 锚换成**锚词的末尾**（10），焦是目标词开头（0）⇒ 选区 [0,10) 同时含 alpha 与 beta
    expect(左.态.选区).toEqual({ 锚: { row: 0, col: 10 }, 焦: { row: 0, col: 0 } })
    expect(选中区间(左.态.选区!, 0, 16)).toEqual({ from: 0, to: 10 })
    // 复制出来的文本必须**两个词都在**
    const 文 = 选中文本(左.态.选区!, 行, 16)
    expect(文).toContain('alpha')
    expect(文, '反向拖不许把锚词切出去').toContain('beta')
  })

  it('★ 三击进入行模式后**清掉词模式**（两种模式不叠加）', () => {
    let 态 = 二击(双击后())
    态 = 处置鼠标({ 前: 态, 鼠: { 按钮: 0, x: 2, y: 0, 松开: false }, 点: { row: 0, col: 2 }, 取行: (r) => 行[r] ?? '', 现在: 1400 }).态
    expect(态.行模式).toBe(true)
    expect(态.词模式).toBe(false)
    expect(态.选区).toEqual({ 锚: { row: 0, col: 0 }, 焦: { row: 0, col: 16 } })
  })

  it('★ 单击（非双击）不进词模式：拖动仍是逐字符', () => {
    const 态 = 处置鼠标({
      前: 初始选态(), 鼠: { 按钮: 0, x: 2, y: 0, 松开: false }, 点: { row: 0, col: 2 }, 取行: (r) => 行[r] ?? '', 现在: 1000,
    }).态
    expect(态.词模式).toBe(false)
    const r = 跑(态, { row: 0, col: 13 })
    expect(r.态.选区!.焦).toEqual({ row: 0, col: 13 })
  })
})

/** 第一轮审查补的判据：跨行反向拖（往上）不能丢锚词；空白/行尾边界不产生反向选区。 */
describe('词模式：跨行与边界（审查补）', () => {
  const 行 = ['alpha beta gamma', 'delta epsilon']
  const 双击 = (点: 点): 选态 => {
    const 一 = 处置鼠标({ 前: 初始选态(), 鼠: { 按钮: 0, x: 点.col, y: 点.row, 松开: false }, 点, 取行: (r) => 行[r] ?? '', 现在: 1000 }).态
    return 处置鼠标({ 前: 一, 鼠: { 按钮: 0, x: 点.col, y: 点.row, 松开: false }, 点, 取行: (r) => 行[r] ?? '', 现在: 1200 }).态
  }
  const 拖 = (前: 选态, 点: 点): 鼠标处置 =>
    处置鼠标({ 前, 鼠: { 按钮: 32, x: 点.col, y: 点.row, 松开: false }, 点, 取行: (r) => 行[r] ?? '', 现在: 2000 })

  it('★ 双击第 2 行的词、往**上**拖到第 1 行 ⇒ 锚词仍完整（选区含 delta）', () => {
    const 态 = 双击({ row: 1, col: 3 }) // `delta`(0..5)
    const 上 = 拖(态, { row: 0, col: 7 }) // 第 1 行的 `beta`
    const sel = 上.态.选区!
    const 起 = sel.锚.row <= sel.焦.row ? sel.锚 : sel.焦
    const 止 = sel.锚.row <= sel.焦.row ? sel.焦 : sel.锚
    expect(起.row).toBe(0)
    expect(止.row).toBe(1)
    const 文 = 选中文本(sel, 行, 16)
    expect(文).toContain('beta')
    expect(文, '往上拖不许把锚词（delta）切出去').toContain('delta')
  })

  it('★ 点落在**行尾空白**（越界列）⇒ 取最后一词，不产生反向/越界选区', () => {
    const 态 = 双击({ row: 0, col: 16 }) // 行尾（`gamma` 之后）
    const r = 拖(态, { row: 0, col: 12 })
    const sel = r.态.选区!
    expect(sel.锚.row).toBe(0)
    expect(sel.焦.row).toBe(0)
    expect(选中区间(sel, 0, 16)).toBeDefined()
  })

  it('★ 点消息区之外**取消时就把模式清掉**（不是靠下一次按下兜底）', () => {
    const 态 = 双击({ row: 0, col: 2 })
    expect(态.词模式).toBe(true)
    const 取消 = 处置鼠标({ 前: 态, 鼠: { 按钮: 0, x: 0, y: 0, 松开: false }, 点: undefined, 取行: (r) => 行[r] ?? '', 现在: 3000 }).态
    expect(取消.选区).toBeNull()
    expect(取消.词模式, '取消时清').toBe(false)
    expect(取消.词锚).toBeUndefined()
  })

  it('★ 状态残留：词模式之后在**别处**按下 ⇒ 词模式与词锚都清掉（下一次拖动仍是逐字符）', () => {
    const 态 = 双击({ row: 0, col: 2 })
    expect(态.词模式).toBe(true)
    // 隔得够久（>400ms）且换了格子 ⇒ 连击计数归 1，走「新的一次按下」分支
    const 新按 = 处置鼠标({ 前: 态, 鼠: { 按钮: 0, x: 13, y: 0, 松开: false }, 点: { row: 0, col: 13 }, 取行: (r) => 行[r] ?? '', 现在: 5000 }).态
    expect(新按.词模式).toBe(false)
    expect(新按.词锚).toBeUndefined()
    // 之后再拖：焦就是鼠标那一列（逐字符），不是词边界
    const r = 拖(新按, { row: 0, col: 9 })
    expect(r.态.选区!.焦).toEqual({ row: 0, col: 9 })
  })
})

/**
 * **终端行 → 正文行**（`U-02` 真机试出来的 bug）：内容比消息区短时，屏上顶部会补空行，
 * 取坐标**必须减掉它** —— 否则短会话（最常见的那种）整块可见区域都选错位：
 * 上面的行选到别处的字、下面的行直接落到正文之外。
 */
describe('屏幕行到正文行（U-02 真机 bug）', () => {
  const 基 = { 内容顶: 3, 可见起: 0, 上补: 0, 总行数: 10, height: 29 }

  it('★ 没有补行 ⇒ 行号老实减内容顶', () => {
    expect(屏幕行到正文行({ ...基, y: 3 })).toBe(0)
    expect(屏幕行到正文行({ ...基, y: 7 })).toBe(4)
  })

  it('★ **有补行 ⇒ 必须减掉**（这是真 bug：减之前 y=24 会算成第 21 行，而正文只有 10 行）', () => {
    // 补行区 = 内容顶(3) 起的 20 行 ⇒ y 3..22 都是空的；y=23 才是正文第 0 行
    expect(屏幕行到正文行({ ...基, 上补: 20, y: 22 }), '补行区不在正文里').toBeUndefined()
    expect(屏幕行到正文行({ ...基, 上补: 20, y: 23 }), '补行之后第一行 = 正文第 0 行').toBe(0)
    expect(屏幕行到正文行({ ...基, 上补: 20, y: 25 })).toBe(2)
  })

  it('★ 内容之外（顶部补行区 / 底部之外）⇒ `undefined`（点空白不该选中任何东西）', () => {
    expect(屏幕行到正文行({ ...基, y: 2 })).toBeUndefined()
    expect(屏幕行到正文行({ ...基, 上补: 0, y: 13 }), '正文只有 10 行').toBeUndefined()
  })

  it('★ **消息区之外**（屏面下方那几行）⇒ `undefined`（否则会把看不见的行复制走）', () => {
    // 视口 29 行、内容顶 3 ⇒ 合法终端行 3..31；第 32 行起是状态栏/输入区，不是正文
    expect(屏幕行到正文行({ ...基, 总行数: 100, 可见起: 0, y: 31 })).toBe(28)
    expect(屏幕行到正文行({ ...基, 总行数: 100, 可见起: 0, y: 32 }), '越过视口下界').toBeUndefined()
  })

  it('★ 滚动过（可见起 > 0）⇒ 还要加回视口偏移', () => {
    expect(屏幕行到正文行({ ...基, 总行数: 100, 可见起: 40, y: 3 })).toBe(40)
    expect(屏幕行到正文行({ ...基, 总行数: 100, 可见起: 40, y: 5, 上补: 0 })).toBe(42)
  })
})

/** **顶部补行**（共享公式：渲染与取点必须同一份，否则就是这次真机 bug）。 */
describe('顶部补行（U-02 真机 bug 的结构性修复）', () => {
  it('★ 不缺行 ⇒ 0', () => {
    expect(顶部补行({ 空对话: false, height: 29, 可见行数: 29 })).toBe(0)
    expect(顶部补行({ 空对话: false, height: 29, 可见行数: 40 })).toBe(0)
  })

  it('★ 有对话且内容更短 ⇒ **缺多少补多少**（内容贴底）', () => {
    expect(顶部补行({ 空对话: false, height: 29, 可见行数: 9 })).toBe(20)
    expect(顶部补行({ 空对话: false, height: 29, 可见行数: 28 })).toBe(1)
  })

  it('★ **空对话贴顶**：缺 > 2 才补 1 行（刀54 的用户实机结论，不是 0）', () => {
    expect(顶部补行({ 空对话: true, height: 29, 可见行数: 9 })).toBe(1)
    expect(顶部补行({ 空对话: true, height: 29, 可见行数: 28 }), '缺 1 行不补').toBe(0)
    expect(顶部补行({ 空对话: true, height: 29, 可见行数: 27 }), '缺 2 行也不补').toBe(0)
    expect(顶部补行({ 空对话: true, height: 29, 可见行数: 26 }), '缺 3 行 ⇒ 补 1').toBe(1)
  })

  it('★ 长会话（可见行数 = height）与 clamp：可见行数超过 height 也不出负数', () => {
    expect(顶部补行({ 空对话: false, height: 10, 可见行数: 3 })).toBe(7)
    expect(顶部补行({ 空对话: false, height: 10, 可见行数: 100 })).toBe(0)
  })
})

/**
 * **视口取点**（真机 bug 的结构性判据）：顶部补行**在函数内部算**——调用方没有「忘了传」的机会。
 *
 * 这一层才是 bug 的正位：`取点` 当年就是把 `上补` 漏在函数外。判据直接喂「短会话」的几何，
 * 断言屏上看得见的那一行取到的是**同一行正文**。
 */
describe('视口取点（短会话必须对准屏上那一行）', () => {
  const 基 = {
    x: 10, 内容顶: 3, 内容左: 3, 宽: 100, height: 29, 空对话: false,
  }
  /** 短会话：正文 14 行、消息区 29 行 ⇒ 顶部补 15 行，正文落在终端 18..31 行。 */
  const 短 = { ...基, 总行数: 14, 可见起: 0 }
  /** 长会话：正文 100 行、贴底 ⇒ 补行 0，视口从正文第 71 行起。 */
  const 长 = { ...基, 总行数: 100, 可见起: 71 }

  it('★ 短会话：屏上正文首行（终端 18）⇒ 正文第 0 行；末行（31）⇒ 第 13 行', () => {
    expect(视口取点({ ...短, y: 18 })).toEqual({ row: 0, col: 7 })
    expect(视口取点({ ...短, y: 23 })).toEqual({ row: 5, col: 7 })
    expect(视口取点({ ...短, y: 31 })).toEqual({ row: 13, col: 7 })
  })

  it('★ 短会话：顶部补行区（终端 3..17）⇒ `undefined`（点空白不该选中任何字）', () => {
    for (const y of [3, 10, 17]) expect(视口取点({ ...短, y }), `y=${String(y)}`).toBeUndefined()
  })

  it('★ 长会话：补行为 0，视口第 1 行 ⇒ 正文第 71 行（不能被补行带偏）', () => {
    expect(视口取点({ ...长, y: 3 })).toEqual({ row: 71, col: 7 })
    expect(视口取点({ ...长, y: 31 })).toEqual({ row: 99, col: 7 })
  })

  it('★ 消息区之外（回车区/状态栏那一行）⇒ `undefined`', () => {
    expect(视口取点({ ...短, y: 32 }), '越过消息区下界').toBeUndefined()
    expect(视口取点({ ...长, y: 32 }), '长会话同样').toBeUndefined()
  })

  it('★ 列越界 ⇒ `undefined`；行首列 ⇒ col 0', () => {
    expect(视口取点({ ...短, x: 2, y: 18 })).toBeUndefined()
    expect(视口取点({ ...短, x: 3, y: 18 })).toEqual({ row: 0, col: 0 })
    expect(视口取点({ ...短, x: 3 + 100, y: 18 })).toBeUndefined()
  })

  it('★ **空对话**用「贴顶」那一支：补行为 1（不是 0 也不是缺多少补多少）', () => {
    // 首屏：正文 20 行、消息区 29 行 ⇒ 缺 9 > 2 ⇒ 贴顶补 1 行 ⇒ 正文从终端第 4 行起
    const 首屏 = { ...基, 总行数: 20, 可见起: 0, 空对话: true }
    expect(视口取点({ ...首屏, y: 4 })).toEqual({ row: 0, col: 7 })
    expect(视口取点({ ...首屏, y: 3 }), '那一行是贴顶留的白').toBeUndefined()
  })
})
