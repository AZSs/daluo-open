import { describe, expect, it } from 'vitest'

import { terminalKeyBytes, terminalMouseBytes, terminalPasteBytes } from '../../src/terminal/keys.ts'

/**
 * 真 PTY 按键转发的**类型化门面**判据（逻辑本体在 `core/keys.ts`，那边另有逐条判据）：
 * 这里钉三件事——①门面不改变字节；②浏览器快捷键（Cmd）不被吃掉；③DECCKM / 括号粘贴 / 鼠标档真的生效。
 */
describe('terminalKeyBytes：一个键 → 该写给 PTY 的字节', () => {
  it('★ 可见字符/回车/退格/Tab/方向键；Ctrl 字母；Cmd 不接管；不认的键返回 null', () => {
    expect(terminalKeyBytes({ key: 'a' })).toBe('a')
    expect(terminalKeyBytes({ key: '中' })).toBe('中')
    expect(terminalKeyBytes({ key: 'Enter' })).toBe('\r')
    expect(terminalKeyBytes({ key: 'Backspace' })).toBe('\x7f')
    expect(terminalKeyBytes({ key: 'Tab' })).toBe('\t')
    expect(terminalKeyBytes({ key: 'ArrowUp' })).toBe('\x1b[A')
    expect(terminalKeyBytes({ key: 'c', ctrlKey: true })).toBe('\x03')
    expect(terminalKeyBytes({ key: 'c', metaKey: true })).toBeNull()
    expect(terminalKeyBytes({ key: 'F5' })).toBeNull()
    expect(terminalKeyBytes({ key: 'Shift' })).toBeNull()
  })

  it('应用光标键模式（DECCKM）：方向键换方言 ESC O x；Alt 是 ESC 前缀', () => {
    expect(terminalKeyBytes({ key: 'ArrowLeft', applicationCursorKeys: true })).toBe('\x1bOD')
    expect(terminalKeyBytes({ key: 'ArrowLeft', applicationCursorKeys: false })).toBe('\x1b[D')
    expect(terminalKeyBytes({ key: 'b', altKey: true })).toBe('\x1bb')
  })
})

describe('terminalPasteBytes / terminalMouseBytes：粘贴与鼠标上报', () => {
  it('★ 括号粘贴包起来；非括号模式原样；鼠标按档编码（none 不接管、x10 只发按下）', () => {
    expect(terminalPasteBytes('a\nb', true)).toBe('\x1b[200~a\nb\x1b[201~')
    expect(terminalPasteBytes('a\nb', false)).toBe('a\nb')

    expect(terminalMouseBytes({ mode: 'none', kind: 'down', col: 3, row: 2 })).toBeNull()
    expect(terminalMouseBytes({ mode: 'vt200', kind: 'down', button: 0, col: 3, row: 2 })).toBe('\x1b[<0;3;2M')
    expect(terminalMouseBytes({ mode: 'vt200', kind: 'up', button: 0, col: 3, row: 2 })).toBe('\x1b[<0;3;2m')
    expect(terminalMouseBytes({ mode: 'vt200', kind: 'move', button: 0, col: 3, row: 2 })).toBeNull()
    expect(terminalMouseBytes({ mode: 'any', kind: 'move', col: 3, row: 2 })).toBe('\x1b[<35;3;2M')
    expect(terminalMouseBytes({ mode: 'vt200', kind: 'wheelUp', col: 1, row: 1 })).toBe('\x1b[<64;1;1M')
    expect(terminalMouseBytes({ mode: 'x10', kind: 'up', button: 0, col: 1, row: 1 })).toBeNull()
  })
})
