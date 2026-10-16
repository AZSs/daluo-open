/**
 * vim 按键模式（spec/tui.md 刀24）：**状态机 + 编辑算子**的判据。
 *
 * 为什么这一组要写得这么细：vim 的语义全是**边界**——`dw` 在行尾算哪一段、`d$` 含不含光标的字符、
 * `a` 插在光标前还是后、`u` 一次退多少。每一条都写成一条判据，比在真终端里手敲着看快得多，
 * 也免得以后改动作时把某一条悄悄改坏（`claudecode` 的 `vim/*.ts` 每个函数都带这种小判据）。
 */
import { describe, expect, it } from 'vitest'
import type { Key } from 'ink'

import { editorAt, editorFromText, insertText, type EditorState } from '../src/tui/editor.ts'
import {
  回到普通, emptyVim, vimKey, vim模式字样, vimToggle, VIM_USAGE, type VimState,
} from '../src/tui/vim.ts'

/** 一份「什么都没按」的 key（ink 的 `Key` 字段全是必填，测试里给个全 false 的底再覆盖）。 */
function 键(改: Partial<Key> = {}): Key {
  return {
    upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
    pageDown: false, pageUp: false, home: false, end: false,
    return: false, escape: false, ctrl: false, shift: false, tab: false,
    backspace: false, delete: false, meta: false, ...改,
  } as Key
}

/** 造一份草稿 + 普通态（行列 0-based；列越界会夹到该行的合法范围）。 */
function 起始(text: string, row = 0, col = 0): { vim: VimState; editor: EditorState } {
  const e = editorFromText(text)
  const 行 = e.lines[row] ?? ''
  return { vim: 回到普通(emptyVim()), editor: { ...e, row, col: Math.min(col, Math.max(0, 行.length - 1)) } }
}

/**
 * 打一串**单字符**按键。交回壳的那几种里，只有「插入态打字」与「普通态 `/`」会真改草稿
 * （壳的 ⑩ 那一步），测试里照做——否则测不到 `i` 之后草稿长什么样。
 */
function 打(v: VimState, e: EditorState, 串: string): { vim: VimState; editor: EditorState } {
  let 态 = v
  let 编 = e
  for (const ch of 串) {
    const r = vimKey(态, 编, ch, 键())
    态 = r.vim
    if (r.consumed) { 编 = r.editor; continue }
    if (态.mode === 'insert' && ch >= ' ' && ch.length === 1) 编 = insertText(编, ch)
  }
  return { vim: 态, editor: 编 }
}

/** 一次按键（Esc / Enter / Ctrl 组合这些用得到）。 */
function 按(v: VimState, e: EditorState, input = '', 改: Partial<Key> = {}) {
  return vimKey(v, e, input, 键(改))
}

/** 行文本（判据里读起来短）。 */
const 文 = (e: EditorState): string => e.lines.join('\n')

describe('两态切换与光标落点（刀24）', () => {
  it('Esc：插入 → 普通，且光标**左移一列**（vim 的老规矩：插入态的光标在字符之间）', () => {
    const e = editorAt('abc', 3) // 光标在行尾（插入态的自然位置）
    const r = 按({ ...emptyVim(), mode: 'insert' }, e, '', { escape: true })
    expect(r.consumed, '这一键归 vim').toBe(true)
    expect(r.vim.mode).toBe('normal')
    expect(r.editor.col, '行尾 → 最后一个字符**上**').toBe(2)
  })

  it('普通态 Esc：只取消挂起的命令，**不清草稿**（清空是壳的「Esc 双按」）', () => {
    const { vim, editor } = 起始('abc')
    const 挂起 = 打(vim, editor, 'd').vim
    const r = 按(挂起, editor, '', { escape: true })
    expect(r.vim.command).toEqual({ type: 'idle' })
    expect(r.editor, '草稿一个字不动').toEqual(editor)
    const r2 = 按({ ...vim, mode: 'normal' }, editor, '', { escape: true })
    expect(r2.editor, '本来就是 idle 也一样：不碰草稿').toEqual(editor)
  })

  it('回到插入态：`i` 在字符上、`a` 在字符后、`I` 首个非空白、`A` 行尾', () => {
    const { vim, editor } = 起始('  你好世界', 0, 3)
    expect(打(vim, editor, 'i').editor.col).toBe(3)
    expect(打(vim, editor, 'a').editor.col).toBe(4)
    expect(打(vim, editor, 'I').editor.col, '`I` 跳到首个非空白（跳过前导两格）').toBe(2)
    expect(打(vim, editor, 'A').editor.col, '`A` 到行尾之后（能直接续写）').toBe('  你好世界'.length)
    for (const k of ['i', 'a', 'I', 'A']) expect(打(vim, editor, k).vim.mode, `打 ${k} 之后在插入态`).toBe('insert')
  })

  it('`o` / `O`：在本行下/上开一行并进插入态（光标落在新行的行首）', () => {
    const { vim, editor } = 起始('甲\n乙', 0, 0)
    const 下 = 打(vim, editor, 'o')
    expect(文(下.editor)).toBe('甲\n\n乙')
    expect(下.editor.row).toBe(1)
    expect(下.editor.col).toBe(0)
    expect(下.vim.mode).toBe('insert')
    const 上 = 打(vim, editor, 'O')
    expect(文(上.editor)).toBe('\n甲\n乙')
    expect(上.editor.row).toBe(0)
  })

  it('★ 一次插入 = 一次 `u`：那一轮打字在撤销栈里并成一帧（否则要按十几次）', () => {
    const { vim, editor } = 起始('abc', 0, 2)
    // `a` 进插入态（光标到行尾之后），打三个字，Esc
    let 态 = 打(vim, editor, 'a')
    态 = 打(态.vim, 态.editor, 'XYZ')
    expect(文(态.editor), '插入态里那三个字真的落进草稿了').toBe('abcXYZ')
    const 收起 = 按(态.vim, 态.editor, '', { escape: true })
    const 一退 = 打(收起.vim, 收起.editor, 'u')
    expect(文(一退.editor), '★ 一次 `u` 就回到打字之前').toBe('abc')
  })

  it('★ `o` + 打字 + Esc 之后，一次 `u` 连开出来的那一行一起退掉', () => {
    const { vim, editor } = 起始('甲', 0, 0)
    let 态 = 打(vim, editor, 'o')
    态 = 打(态.vim, 态.editor, '乙')
    const 收起 = 按(态.vim, 态.editor, '', { escape: true })
    const 一退 = 打(收起.vim, 收起.editor, 'u')
    expect(文(一退.editor), '开行与打字是同一「次」改动').toBe('甲')
  })
})

describe('动作（hjkl / 词 / 行首行尾 / gg G）', () => {
  it('`l`/`h` **不跨行**：行尾再按 `l` 不动（`$` 落在最后一个字符上）', () => {
    const { vim, editor } = 起始('ab\ncd', 0, 0)
    expect(打(vim, editor, 'll').editor.col).toBe(1)
    expect(打(vim, editor, 'lllll').editor, '不动就是不动（不绕到下一行）').toEqual(打(vim, editor, 'll').editor)
    expect(打(vim, editor, '$').editor.col, '`$` 是最后一个字符的列').toBe(1)
    expect(打(vim, editor, 'j').editor.row).toBe(1)
  })

  it('`0` / `^`：行首与**首个非空白**（`0` 是动作、不是计数前缀）', () => {
    const { vim, editor } = 起始('    缩进后', 0, 5)
    expect(打(vim, editor, '0').editor.col).toBe(0)
    expect(打(vim, editor, '^').editor.col).toBe(4)
    expect(打(vim, editor, '0').vim.command, '`0` 之后不该还在攒计数').toEqual({ type: 'idle' })
  })

  it('`w`/`b`/`e`：按「空白 / 词字 / 其他」三类走（标点各自成词）', () => {
    const { vim, editor } = 起始('foo(bar) baz', 0, 0)
    expect(打(vim, editor, 'w').editor.col, '词 → 下一个词（这里是左括号）').toBe(3)
    expect(打(vim, editor, 'ww').editor.col).toBe(4)
    expect(打(vim, editor, 'www').editor.col, '右括号也算一个词').toBe(7)
    expect(打(vim, editor, 'wwww').editor.col).toBe(9)
    expect(打(vim, editor, 'e').editor.col, '`e` 落在词**尾**').toBe(2)
    expect(打(vim, editor, 'w b'.replace(' ', '')).editor.col, '`b` 回到词首').toBe(0)
    expect(打(vim, editor, 'wwwb').editor.col, '`b` 从 `)` 回到上一个词的词首（`bar` 的 `b`）').toBe(4)
  })

  it('`W`/`B`/`E`：只按空白分（一整串 `foo(bar)` 是一个大词）', () => {
    const { vim, editor } = 起始('foo(bar) baz', 0, 0)
    expect(打(vim, editor, 'W').editor.col).toBe(9)
    expect(打(vim, editor, 'B').editor.col).toBe(0)
    expect(打(vim, editor, 'E').editor.col, '大词尾 = `)`').toBe(7)
  })

  it('计数：`3w` 走三步、`3l` 走三格（走不动就停在原地）', () => {
    const { vim, editor } = 起始('a b c d', 0, 0)
    expect(打(vim, editor, '3w').editor.col).toBe(6)
    expect(打(vim, editor, '3l').editor.col).toBe(3)
    expect(打(vim, editor, '9w').editor.col, '走到行尾就停').toBe(6)
  })

  it('`gg`/`G`：首行/末行（带计数按**行号**去，`2G` 是第 2 行）', () => {
    const { vim, editor } = 起始('甲\n乙\n丙\n丁', 2, 0)
    expect(打(vim, editor, 'gg').editor.row).toBe(0)
    expect(打(vim, editor, 'G').editor.row).toBe(3)
    expect(打(vim, editor, '2G').editor.row, '`2G` = 第 2 行（1-based）').toBe(1)
    expect(打(vim, editor, 'gj').editor.row, '`gj` 当行级 j 走').toBe(3)
  })
})

describe('编辑算子', () => {
  it('`x` 删光标下的字符并进寄存器；`p` 贴在光标**后**、`P` 贴在光标**前**', () => {
    const { vim, editor } = 起始('abc', 0, 1)
    const 删 = 打(vim, editor, 'x')
    expect(文(删.editor)).toBe('ac')
    expect(删.vim.register).toBe('b')
    // 删完之后光标坐在 `c` 上（第 1 列），`p` 贴在**它之后**、`P` 贴在**它之前**
    const 贴 = 打(删.vim, 删.editor, 'p')
    expect(文(贴.editor), '`p` 落在光标那一格之后').toBe('acb')
    const 前 = 打(删.vim, 删.editor, 'P')
    expect(文(前.editor), '`P` 落在光标那一格之前').toBe('abc')
  })

  it('`3x` 一次删三个（到行尾就停）', () => {
    const { vim, editor } = 起始('abcdef', 0, 1)
    expect(文(打(vim, editor, '3x').editor)).toBe('aef')
    expect(文(打(vim, editor, '9x').editor)).toBe('a')
  })

  it('★ `dw`/`de`/`d$`/`d0`/`db` 走**行内**区间（行尾停住，不并下一行）', () => {
    const { vim, editor } = 起始('foo bar\n下一行', 0, 0)
    expect(文(打(vim, editor, 'dw').editor), '`dw` 连词后面的空白一起吃').toBe('bar\n下一行')
    expect(文(打(vim, editor, 'de').editor), '`de` 只吃词本身（那个空格留着）').toBe(' bar\n下一行')
    expect(文(打(vim, editor, 'd$').editor), '`d$` 删到行尾（含光标那个字符）').toBe('\n下一行')
    const 中 = 起始('foo bar', 0, 4)
    expect(文(打(中.vim, 中.editor, 'd0').editor)).toBe('bar')
    expect(文(打(中.vim, 中.editor, 'db').editor)).toBe('bar')
    expect(文(打(中.vim, 中.editor, 'dw').editor), '最后一个词上也删到行尾').toBe('foo ')
    expect(文(打(起始('foo', 0, 0).vim, 起始('foo', 0, 0).editor, 'dw').editor)).toBe('')
    expect(文(打(vim, editor, 'dw').editor).includes('下一行'), '★ 不跨行：下一行原样留着').toBe(true)
  })

  it('`D` = `d$`、`C` = `c$`（`C` 之后进插入态）', () => {
    const { vim, editor } = 起始('foo bar', 0, 4)
    expect(文(打(vim, editor, 'D').editor)).toBe('foo ')
    const c = 打(vim, editor, 'C')
    expect(文(c.editor)).toBe('foo ')
    expect(c.vim.mode).toBe('insert')
  })

  it('★ `dd` 删整行、`yy` 只进寄存器、`p`/`P` 按**整行**贴（不动光标那一行的正文）', () => {
    const { vim, editor } = 起始('甲\n乙\n丙', 1, 0)
    const 删 = 打(vim, editor, 'dd')
    expect(文(删.editor)).toBe('甲\n丙')
    expect(删.vim.linewise).toBe(true)
    // 删完之后光标坐在被顶上来那行（`丙`）上，`p` 贴在**它下面**、`P` 贴在**它上面**
    const 贴 = 打(删.vim, 删.editor, 'p')
    expect(文(贴.editor), '`p` 贴在当前行下面').toBe('甲\n丙\n乙')
    expect(贴.editor.row, '光标落回贴进来的那行').toBe(2)
    const 上贴 = 打(删.vim, 删.editor, 'P')
    expect(文(上贴.editor), '`P` 贴在当前行上面').toBe('甲\n乙\n丙')
    const 抽 = 打(vim, editor, 'yy')
    expect(文(抽.editor), '`yy` 一个字不动').toBe('甲\n乙\n丙')
    expect(抽.vim.register).toBe('乙')
  })

  it('`2dd` 一次删两行；`dj`/`dk` 按行级（`dj` 吃两行）；`dG`/`dgg` 到首/末行', () => {
    const 头 = 起始('甲\n乙\n丙\n丁', 0, 0)
    expect(文(打(头.vim, 头.editor, '2dd').editor)).toBe('丙\n丁')
    const s = 起始('甲\n乙\n丙\n丁', 1, 0)
    expect(文(打(s.vim, s.editor, 'dj').editor), '`dj` 从第 2 行起吃两行').toBe('甲\n丁')
    expect(文(打(s.vim, s.editor, 'dk').editor), '`dk` 从第 2 行吃到第 1 行').toBe('丙\n丁')
    expect(文(打(s.vim, s.editor, 'dG').editor), '`dG` 吃到末行').toBe('甲')
    expect(文(打(s.vim, s.editor, 'dgg').editor), '`dgg` 吃到首行').toBe('丙\n丁')
  })

  it('`cc` 清空该行并进插入态（`2cc` 两行并成一行空行）；`cw` 进插入态', () => {
    const { vim, editor } = 起始('甲\n乙\n丙', 0, 0)
    const cc = 打(vim, editor, 'cc')
    expect(文(cc.editor)).toBe('\n乙\n丙')
    expect(cc.vim.mode).toBe('insert')
    const 两 = 打(vim, editor, '2cc')
    expect(文(两.editor)).toBe('\n丙')
    const 改词 = 打(vim, editor, 'cw')
    expect(文(改词.editor)).toBe('\n乙\n丙')
    expect(改词.vim.mode).toBe('insert')
  })

  it('`r` 替换光标下的字符（计数连续替换）；`r`+退格是**取消**', () => {
    const { vim, editor } = 起始('abc', 0, 0)
    expect(文(打(vim, editor, 'rX').editor)).toBe('Xbc')
    expect(文(打(vim, editor, '2rX').editor)).toBe('XXc')
    const 取消 = 按(打(vim, editor, 'r').vim, editor, '', { backspace: true })
    expect(文(取消.editor), 'r 之后退格 = 什么都不做（不是「换成空」）').toBe('abc')
    expect(取消.vim.command).toEqual({ type: 'idle' })
  })

  it('`~` 翻转大小写（光标推进到最后一个被翻转的字符）', () => {
    const { vim, editor } = 起始('aBcD', 0, 0)
    expect(文(打(vim, editor, '~').editor)).toBe('ABcD')
    expect(文(打(vim, editor, '2~').editor), '两个一起翻：大小写各自反过来').toBe('AbcD')
    expect(打(vim, editor, '2~').editor.col, '光标推进到最后一个被翻转的字符').toBe(1)
  })

  it('`J` 并行：吃掉下一行的前导空白，中间补一个空格；计数并多行', () => {
    const { vim, editor } = 起始('甲\n   乙\n丙', 0, 0)
    const 并 = 打(vim, editor, 'J')
    expect(文(并.editor)).toBe('甲 乙\n丙')
    expect(打(vim, editor, '2J').editor.lines[0]).toBe('甲 乙 丙')
    expect(并.editor.col, '光标落在接缝处').toBe(1)
  })

  it('空寄存器时 `p`/`P` 是空操作（不凭空插东西）', () => {
    const { vim, editor } = 起始('abc', 0, 0)
    expect(打(vim, editor, 'p').editor).toEqual(editor)
  })
})

describe('查找（f/F/t/T 与 ; ,）', () => {
  it('`f`/`t` 落在目标（`t` 停前一格）、`F`/`T` 反向；找不到就不动', () => {
    const { vim, editor } = 起始('banana', 0, 0)
    expect(打(vim, editor, 'fa').editor.col).toBe(1)
    expect(打(vim, editor, 'ta').editor.col, '`t` 停在目标前一格（紧挨着就原地不动）').toBe(0)
    expect(打(vim, editor, 'Fa').editor.col, '反向找不到 ⇒ 原地').toBe(0)
    const 尾 = 起始('banana', 0, 5)
    expect(打(尾.vim, 尾.editor, 'Fa').editor.col).toBe(3)
    expect(打(尾.vim, 尾.editor, 'Ta').editor.col, '`T` 停在目标后一格').toBe(4)
    expect(打(vim, editor, 'fz').editor.col, '找不到就不动').toBe(0)
  })

  it('`;` 重复上一次查找、`,` 反向重复（方向靠 lastFind 记着）', () => {
    const { vim, editor } = 起始('a-b-c-d', 0, 0)
    let 态 = 打(vim, editor, 'f-')
    态 = 打(态.vim, 态.editor, ';')
    expect(态.editor.col).toBe(3)
    态 = 打(态.vim, 态.editor, ';')
    expect(态.editor.col).toBe(5)
    态 = 打(态.vim, 态.editor, ',')
    expect(态.editor.col, '`,` 反向回到上一个').toBe(3)
  })

  it('`df-` / `dt-`：查找类动作**两端都含**（目标字符被吃掉）', () => {
    const { vim, editor } = 起始('a-b-c', 0, 0)
    expect(文(打(vim, editor, 'df-').editor), '`df-` 含那个 `-`').toBe('b-c')
    expect(文(打(vim, editor, 'dt-').editor), '`dt-` 不含 `-`（只吃光标那一个字符）').toBe('-b-c')
  })
})

describe('文本对象（iw/aw/引号/括号）', () => {
  it('`iw` 取词本身、`aw` 连尾随空白（行尾则连前导空白）', () => {
    const { vim, editor } = 起始('foo bar', 0, 0)
    expect(文(打(vim, editor, 'diw').editor)).toBe(' bar')
    expect(文(打(vim, editor, 'daw').editor)).toBe('bar')
    const 行尾 = 起始('foo bar', 0, 5)
    expect(文(打(行尾.vim, 行尾.editor, 'daw').editor), '行尾没有尾随空白 ⇒ 带上前导那个空格').toBe('foo')
    const 词中 = 起始('foo bar', 0, 5)
    expect(文(打(词中.vim, 词中.editor, 'diw').editor), '★ 光标停在词中间，`iw` 取的是**整个词**').toBe('foo ')
  })

  it('`iW`/`aW`：大词（`foo(bar)` 整串）', () => {
    const { vim, editor } = 起始('foo(bar) baz', 0, 0)
    expect(文(打(vim, editor, 'diW').editor)).toBe(' baz')
  })

  it('`di"`/`da"`、`di(`/`da(`（括号**数嵌套**配对）', () => {
    const 引 = 起始('a "hi" b', 0, 5)
    expect(文(打(引.vim, 引.editor, 'di"').editor)).toBe('a "" b')
    expect(文(打(引.vim, 引.editor, 'da"').editor)).toBe('a  b')
    const 括 = 起始('f(x, g(y)) z', 0, 3)
    expect(文(打(括.vim, 括.editor, 'di(').editor), '★ 数嵌套：配对的是最外层那个 `)`').toBe('f() z')
    expect(文(打(括.vim, 括.editor, 'da(').editor)).toBe('f z')
  })

  it('找不到对象 ⇒ 什么都不做（不猜）', () => {
    const { vim, editor } = 起始('abc', 0, 0)
    expect(打(vim, editor, 'di"').editor).toEqual(editor)
    expect(打(vim, editor, 'di(').editor).toEqual(editor)
  })

  it('`ciw` 进插入态、`yiw` 只进寄存器', () => {
    const { vim, editor } = 起始('foo bar', 0, 0)
    const c = 打(vim, editor, 'ciw')
    expect(文(c.editor)).toBe(' bar')
    expect(c.vim.mode).toBe('insert')
    const y = 打(vim, editor, 'yiw')
    expect(y.vim.register).toBe('foo')
    expect(文(y.editor), '`y` 一个字不动').toBe('foo bar')
    expect(y.vim.mode).toBe('normal')
  })
})

describe('点重复（`.`）与撤销（`u`）', () => {
  it('`x` 之后 `.` 再删一个；`dw` 之后 `.` 再删一段', () => {
    const { vim, editor } = 起始('abcdef', 0, 0)
    const 一 = 打(vim, editor, 'x.')
    expect(文(一.editor)).toBe('cdef')
    const 二 = 打(vim, editor, 'dw.')
    expect(文(二.editor), '`dw` 的重复是按**当下**的正文重算，不是重放一段固定文本').toBe('')
  })

  it('插入之后 `.` 重复插入的内容（不进插入态）', () => {
    const { vim, editor } = 起始('ab', 0, 1)
    let 态 = 打(vim, editor, 'i')
    态 = 打(态.vim, 态.editor, 'XY')
    const 收起 = 按(态.vim, 态.editor, '', { escape: true })
    const 点 = 打(收起.vim, 收起.editor, '.')
    expect(文(点.editor), '`.` 把那段插入重放在**光标处**（`i` 插在字符前）').toBe('aXXYYb')
    expect(点.vim.mode, '`.` 不进插入态（vim 就是这样）').toBe('normal')
  })

  it('★ 重放期间不覆盖 `lastChange`（连按 `.` 重复的是**同一次**改动）', () => {
    const { vim, editor } = 起始('abcdef', 0, 0)
    expect(文(打(vim, editor, 'x..').editor)).toBe('def')
  })

  it('`u` 退一次改动；没有可退的就什么都不做', () => {
    const { vim, editor } = 起始('abc', 0, 0)
    expect(文(打(vim, editor, 'xu').editor)).toBe('abc')
    expect(文(打(vim, editor, 'u').editor), '一开始就没改动可退').toBe('abc')
  })
})

describe('哪个键归 vim、哪个键交回壳', () => {
  const { vim, editor } = 起始('abc', 0, 0)

  it('Ctrl 组合、换行、翻页一律交回（`Ctrl+C` 中断 / `Ctrl+R` 搜索 / `PgUp` 翻页都在壳那边）', () => {
    for (const [input, key] of [['c', { ctrl: true }], ['u', { ctrl: true }], ['r', { ctrl: true }]] as const) {
      expect(按(vim, editor, input, key).consumed, `Ctrl+${input}`).toBe(false)
    }
    expect(按(vim, editor, '', { return: true }).consumed, '换行：两态都交回（普通态也能提交）').toBe(false)
    expect(按(vim, editor, '', { pageUp: true }).consumed).toBe(false)
    expect(按({ ...vim, mode: 'insert' }, editor, '', { return: true }).consumed).toBe(false)
  })

  it('普通态：方向键交回（编辑区移动 / 输入历史），`/` 与 `@` 交回**并切到插入态**', () => {
    expect(按(vim, editor, '', { upArrow: true }).consumed).toBe(false)
    const 斜 = 按(vim, editor, '/')
    expect(斜.consumed, '壳要接着把 `/` 打进草稿并开补全').toBe(false)
    expect(斜.vim.mode, '★ 不切态的话用户会「敲了半条命令没反应」').toBe('insert')
    expect(按(vim, editor, '@').vim.mode).toBe('insert')
  })

  it('普通态认不得的键：**吞掉**（不往草稿里插字符）', () => {
    const r = 按(vim, editor, 'z')
    expect(r.consumed).toBe(true)
    expect(r.editor, '草稿一个字不动').toEqual(editor)
  })

  it('普通态的多字符输入（终端粘贴）交回壳：宁可插进草稿，也不静默丢掉一段文本', () => {
    const r = 按(vim, editor, '[粘贴 #1 +20 行]')
    expect(r.consumed).toBe(false)
  })

  it('插入态：vim 只记账（`.` 用），其余全交回壳', () => {
    const 插 = { ...vim, mode: 'insert' as const }
    expect(按(插, editor, 'a').consumed).toBe(false)
    expect(按(插, editor, 'a').editor, 'vim 自己不动草稿').toEqual(editor)
    expect(按({ ...插, inserted: 'ab' }, editor, '', { backspace: true }).vim.inserted, '退格从记账里去掉末尾一个').toBe('a')
  })
})

describe('模式字样（状态栏左侧那一句）', () => {
  it('两态各一句（vim 自己的写法）', () => {
    expect(vim模式字样('insert')).toBe('-- 插入 --')
    expect(vim模式字样('normal')).toBe('-- 普通 --')
  })
})

describe('`/vim` 开关（接线：先写设置，再换屏）', () => {
  const 造 = (开: boolean, 写: (v: boolean) => Promise<{ ok: true; path: string } | { ok: false; error: string }>) => {
    const 记: { 落: boolean[]; 回执: string[] } = { 落: [], 回执: [] }
    let 现 = 开
    const 切 = vimToggle({
      当前: () => 现,
      落: (v) => { 记.落.push(v); 现 = v },
      落回执: (t) => 记.回执.push(t),
      写设置: 写,
    })
    return { 切, 记 }
  }

  it('不带参数 = 切换；`on`/`off` 直切；切换成功才落屏**并**说清写进了哪里', async () => {
    const 关 = 造(false, async () => ({ ok: true, path: '/tmp/settings.json' }))
    关.切('')
    await new Promise((r) => { setTimeout(r, 0) })
    expect(关.记.落).toEqual([true])
    expect(关.记.回执.join('\n')).toContain('vim 模式：开')
    expect(关.记.回执.join('\n'), '要说清下次启动仍是这一档').toContain('/tmp/settings.json')

    const 开2 = 造(true, async () => ({ ok: true, path: '/tmp/settings.json' }))
    开2.切('off')
    await new Promise((r) => { setTimeout(r, 0) })
    expect(开2.记.落).toEqual([false])
    expect(开2.记.回执.join('\n')).toContain('vim 模式：关')
  })

  it('★ 写设置失败 ⇒ **不换屏**（「屏上换了、重启变回去」比没换更难查）', async () => {
    const 场 = 造(false, async () => ({ ok: false, error: '设置写不进去：EACCES——vim 模式没换' }))
    场.切('on')
    await new Promise((r) => { setTimeout(r, 0) })
    expect(场.记.落, '屏上不该变').toEqual([])
    expect(场.记.回执.join('\n')).toContain('没换')
  })

  it('认不得的参数：回用法并**原样回显**收到的参数（不静默落缺省）', () => {
    const 场 = 造(false, async () => ({ ok: true, path: '/tmp/settings.json' }))
    场.切('purple')
    expect(场.记.落).toEqual([])
    expect(场.记.回执.join('\n')).toContain(VIM_USAGE)
    expect(场.记.回执.join('\n')).toContain('"purple"')
  })

  it('要的就是现在这样：一句「没动设置」，不白写一次', () => {
    const 场 = 造(true, async () => ({ ok: true, path: '/tmp/settings.json' }))
    场.切('on')
    expect(场.记.落).toEqual([])
    expect(场.记.回执.join('\n')).toContain('没动设置')
  })
})
