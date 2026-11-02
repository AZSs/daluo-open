import { describe, expect, it } from 'vitest'

import { keyBytes, mouseReport, pasteBytes } from '../../src/core/keys.ts'

/**
 * 真 PTY 按键转发的**纯函数判据**（spec/web-terminal.md「真 PTY」那片）：直接 import 页面用的
 * 同一份模块（迁移自 `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `keys-core` 标记切
 * `page.js` 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 两个 describe 分别钉：①一个键 → 该写什么字节（可见字符/回车/退格/方向键/Tab/Ctrl 字母、
 * 浏览器快捷键不接管）；②模式决定编码（DECCKM 方言 / 括号粘贴 / 鼠标上报 SGR 编码，没开的档
 * 交给浏览器做选区与滚动）。
 */
describe('真 PTY：按键转发（一个键 → 一个/一串字节）', () => {
  it('★ 按键 → 字节：可见字符/回车/退格/方向键/Tab/Ctrl 字母（纯函数跑真按键形状）', () => {
    const k = (key: string, mods: Record<string, boolean> = {}): string | null =>
      keyBytes({ key, ctrlKey: false, metaKey: false, altKey: false, ...mods })
    expect(k('a')).toBe('a')
    expect(k('中'), '可见字符照原样（CJK 由 IME 那层给）').toBe('中')
    // 期望值写**真字符**：UI_JS 里那条 `return '\\r'` 在模板里被煮成真 CR，JS 解出来就是 CR 本身
    // ——这正是终端行规程要的（`\r` 的转义写法只是为了读起来清楚）。
    expect(k('Enter'), '回车是 CR（终端行规程只认 CR）').toBe('\r')
    expect(k('Backspace')).toBe('\x7f')
    expect(k('Tab')).toBe('\t')
    expect(k('Escape')).toBe('\x1b')
    expect(k('ArrowUp')).toBe('\x1b[A')
    expect(k('ArrowLeft')).toBe('\x1b[D')
    expect(k('Delete')).toBe('\x1b[3~')
    expect(k('c', { ctrlKey: true }), 'Ctrl-C = ETX（行规程翻成前台作业的 SIGINT——vim 也靠它）').toBe('\x03')
    expect(k('a', { ctrlKey: true }), 'Ctrl-A 行首').toBe('\x01')
    expect(k('e', { ctrlKey: true })).toBe('\x05')
    expect(k('u', { ctrlKey: true })).toBe('\x15')
    expect(k('l', { ctrlKey: true }), 'Ctrl-L 清屏').toBe('\x0c')
    expect(k('ArrowUp', { altKey: true }), 'Alt-<键> = ESC 前缀（Alt-↑ 是 ESC ESC [ A，不是 ESC [ A）').toBe('\x1b\x1b[A')
    expect(k('a', { altKey: true }), 'Alt-字母同理').toBe('\x1ba')
    // **不接管**的：浏览器/系统快捷键（否则会把复制粘贴、切换标签页吃掉）
    expect(k('c', { metaKey: true }), 'Cmd-C 交给浏览器').toBeNull()
    expect(k('Control')).toBeNull()
    expect(k('F5')).toBeNull()
  })
})

describe('终端输入面：模式决定编码（DECCKM / 括号粘贴 / 鼠标上报）', () => {
  it('★ 方向键按 DECCKM 换方言；paste 按 ?2004 包起来；鼠标按档位发（纯函数跑真输入）', () => {
    // ① DECCKM：同一颗方向键两种方言（vim/htop 认 ESC O A）
    expect(keyBytes({ key: 'ArrowUp', ctrlKey: false, metaKey: false, altKey: false })).toBe('\u001b[A')
    expect(keyBytes({ key: 'ArrowUp', ctrlKey: false, metaKey: false, altKey: false, applicationCursorKeys: true })).toBe('\u001bOA')
    expect(keyBytes({ key: 'End', ctrlKey: false, metaKey: false, altKey: false, applicationCursorKeys: true })).toBe('\u001bOF')
    expect(keyBytes({ key: 'a', ctrlKey: false, metaKey: false, altKey: false, applicationCursorKeys: true }), '普通字符不受模式影响').toBe('a')
    // ② 括号粘贴
    expect(pasteBytes('a\nb', false)).toBe('a\nb')
    expect(pasteBytes('a\nb', true)).toBe('\u001b[200~a\nb\u001b[201~')
    // ③ 鼠标：坐标从 1 开始；按下 M、松开 m；滚轮 64/65；形态随档位收窄
    expect(mouseReport({ mode: 'vt200', kind: 'down', button: 0, col: 3, row: 4 })).toBe('\u001b[<0;3;4M')
    expect(mouseReport({ mode: 'vt200', kind: 'up', button: 2, col: 3, row: 4 })).toBe('\u001b[<2;3;4m')
    expect(mouseReport({ mode: 'vt200', kind: 'wheelUp', button: 0, col: 1, row: 1 })).toBe('\u001b[<64;1;1M')
    expect(mouseReport({ mode: 'vt200', kind: 'wheelDown', button: 0, col: 1, row: 1 })).toBe('\u001b[<65;1;1M')
    expect(mouseReport({ mode: 'vt200', kind: 'down', button: 0, col: 1, row: 1, shift: true, ctrl: true }), '修饰位：shift 4 / alt 8 / ctrl 16').toBe('\u001b[<20;1;1M')
    expect(mouseReport({ mode: 'vt200', kind: 'move', button: 0, col: 1, row: 1, pressed: true }), 'vt200 不发移动').toBeNull()
    expect(mouseReport({ mode: 'drag', kind: 'move', button: 0, col: 2, row: 2, pressed: true }), 'drag 按下时才发移动（+32）').toBe('\u001b[<32;2;2M')
    expect(mouseReport({ mode: 'drag', kind: 'move', button: 0, col: 2, row: 2, pressed: false })).toBeNull()
    expect(mouseReport({ mode: 'any', kind: 'move', button: 0, col: 2, row: 2, pressed: false }), 'any 连没按也发（没按着 = 3，不是 0）').toBe('\u001b[<35;2;2M')
    expect(mouseReport({ mode: 'x10', kind: 'up', button: 0, col: 1, row: 1 }), 'x10 只按下').toBeNull()
    expect(mouseReport({ mode: 'none', kind: 'down', button: 0, col: 1, row: 1 }), '**没开就交给浏览器**（选区/滚动）').toBeNull()
  })

})
