/**
 * composer 键盘路由（`composer/keyboard.ts`）判据：优先级 **IME > 命令菜单 > 引用弹层 > 发送**。
 *
 * 头号交互 bug 的防线在这里：中文用户打「你好」按回车选词，那一 Enter **必须先归输入法**
 *（`core/ime.ts` 三重判据：isComposing / keyCode 229 / compositionend 之后 10ms），
 * 而不是被当成「发送」。这条在菜单开着时同样成立（组合中浮层也不许抢键）。
 */
import { describe, expect, it } from 'vitest'

import { composerKeyIntent, editKeyIntent, type ComposerKeyState } from '../../src/composer/keyboard.ts'

function state(patch: Partial<ComposerKeyState> = {}): ComposerKeyState {
  return {
    composingUntil: 0,
    now: 1000,
    cmdsOpen: false,
    cmdsLength: 0,
    refsOpen: false,
    refsLength: 0,
    ...patch,
  }
}

describe('IME 组合期一个键都不吃', () => {
  it('isComposing 时 Enter 归输入法（即使菜单开着）', () => {
    expect(composerKeyIntent({ key: 'Enter', isComposing: true }, state({ cmdsOpen: true, cmdsLength: 3 }))).toEqual({
      kind: 'ime',
    })
    expect(composerKeyIntent({ key: 'ArrowDown', isComposing: true }, state())).toEqual({ kind: 'ime' })
  })

  it('老引擎的 keyCode 229 也归输入法', () => {
    expect(composerKeyIntent({ key: 'Enter', keyCode: 229 }, state())).toEqual({ kind: 'ime' })
  })

  it('compositionend 之后的 10ms 窗口仍归输入法（Safari 把收尾 keydown 派发在其后）', () => {
    expect(composerKeyIntent({ key: 'Enter' }, state({ composingUntil: 1005, now: 1000 }))).toEqual({ kind: 'ime' })
    expect(composerKeyIntent({ key: 'Enter' }, state({ composingUntil: 1005, now: 1006 }))).toEqual({ kind: 'send' })
  })
})

describe('命令菜单优先于引用弹层', () => {
  it('两者都开着时 ↑↓ 给命令菜单', () => {
    expect(
      composerKeyIntent(
        { key: 'ArrowDown' },
        state({ cmdsOpen: true, cmdsLength: 2, refsOpen: true, refsLength: 4 }),
      ),
    ).toEqual({ kind: 'cmd-move', delta: 1 })
    expect(
      composerKeyIntent({ key: 'ArrowUp' }, state({ cmdsOpen: true, cmdsLength: 2, refsOpen: true, refsLength: 4 })),
    ).toEqual({ kind: 'cmd-move', delta: -1 })
  })

  it('Enter / Tab 选中命令、Esc 收起', () => {
    const open = state({ cmdsOpen: true, cmdsLength: 2 })
    expect(composerKeyIntent({ key: 'Enter' }, open)).toEqual({ kind: 'cmd-accept' })
    expect(composerKeyIntent({ key: 'Tab' }, open)).toEqual({ kind: 'cmd-accept' })
    expect(composerKeyIntent({ key: 'Escape' }, open)).toEqual({ kind: 'cmd-close' })
  })
})

describe('引用弹层按键', () => {
  const open = state({ refsOpen: true, refsLength: 3 })

  it('↑↓ 移动、Enter/Tab 选中、Esc 收起', () => {
    expect(composerKeyIntent({ key: 'ArrowDown' }, open)).toEqual({ kind: 'ref-move', delta: 1 })
    expect(composerKeyIntent({ key: 'ArrowUp' }, open)).toEqual({ kind: 'ref-move', delta: -1 })
    expect(composerKeyIntent({ key: 'Enter' }, open)).toEqual({ kind: 'ref-accept' })
    expect(composerKeyIntent({ key: 'Tab' }, open)).toEqual({ kind: 'ref-accept' })
    expect(composerKeyIntent({ key: 'Escape' }, open)).toEqual({ kind: 'ref-close' })
  })

  it('菜单收着时同样的键回到普通语义', () => {
    expect(composerKeyIntent({ key: 'Enter' }, state())).toEqual({ kind: 'send' })
    expect(composerKeyIntent({ key: 'Escape' }, state())).toEqual({ kind: 'pass' })
  })
})

describe('发送语义', () => {
  it('Enter 发送；Shift+Enter 换行（pass，交给浏览器）', () => {
    expect(composerKeyIntent({ key: 'Enter' }, state())).toEqual({ kind: 'send' })
    expect(composerKeyIntent({ key: 'Enter', shiftKey: true }, state())).toEqual({ kind: 'pass' })
  })

  it('按住 Enter 不连发（ignore）', () => {
    expect(composerKeyIntent({ key: 'Enter', repeat: true }, state())).toEqual({ kind: 'ignore' })
  })

  it('其它键原样放行', () => {
    expect(composerKeyIntent({ key: 'a' }, state())).toEqual({ kind: 'pass' })
  })
})

describe('队列行内编辑的按键', () => {
  it('Enter 提交、Esc 撤销', () => {
    expect(editKeyIntent({ key: 'Enter' }, 0, 1000)).toBe('commit')
    expect(editKeyIntent({ key: 'Escape' }, 0, 1000)).toBe('cancel')
  })

  it('组合期的 Enter 不提交（那一 Enter 属于输入法）', () => {
    expect(editKeyIntent({ key: 'Enter', isComposing: true }, 0, 1000)).toBe('ignore')
    expect(editKeyIntent({ key: 'Enter' }, 1005, 1000)).toBe('ignore')
  })

  it('其它键不动', () => {
    expect(editKeyIntent({ key: 'a' }, 0, 1000)).toBe('ignore')
  })
})
