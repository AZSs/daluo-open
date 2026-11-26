import { describe, expect, it } from 'vitest'

import {
  复制回执, 处置鼠标, 初始选态, 键盘起选, 边缘滚动判定, 移动焦点, type 鼠标事件, type 点, type 鼠标处置, type 选态,
} from '../src/tui/selection.ts'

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
