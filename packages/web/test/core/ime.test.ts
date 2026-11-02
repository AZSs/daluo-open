import { describe, expect, it } from 'vitest'

import { enterAction, isComposingKey } from '../../src/core/ime.ts'

/**
 * 输入法组合守卫的**纯函数判据**（中文用户的头号坑）：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `ime-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 中文用户打「你好」时 keydown 是 Process/229（组合中）⇒ 转发出去会变成拼音字母；而提交后的
 * 文本只从 compositionend 出来 ⇒ **不听它就一个字都进不去**（此前终端正是这样）。
 */
describe('终端输入法：组合中的键一个字节都不发', () => {
  it('★ 输入法：组合中的键一个字节都不发；**提交的文本走 compositionend 转发**（中文那条路）', () => {
    const 组合中 = { isComposing: true, keyCode: 229, key: 'Process' }
    expect(isComposingKey(组合中, 0, 1000), '现代引擎：isComposing').toBe(true)
    expect(isComposingKey({ isComposing: false, keyCode: 229, key: 'Enter' }, 0, 1000), '老引擎：229').toBe(true)
    expect(isComposingKey({ isComposing: false, keyCode: 13, key: 'Enter' }, 1010, 1005), 'Safari：收尾窗口内也算组合').toBe(true)
    expect(isComposingKey({ isComposing: false, keyCode: 13, key: 'Enter' }, 1010, 1020), '出了窗口就放行').toBe(false)
    expect(isComposingKey({ isComposing: false, keyCode: 65, key: 'a' }, 0, 1000), '普通字母不算组合').toBe(false)
  })
})

/**
 * 回车动作判定的**纯函数判据**（迁移自 `packages/server/test/ui.test.ts` 判据 12；旧判据按
 * `ime-core` 标记切页面源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 三重判据各挡一类引擎：现代引擎、老引擎（无 isComposing 时发 keyCode 229）、Safari（收尾 keydown
 * 在 compositionend 之后）。其余姿态：Shift+Enter 换行、非回车键、按住回车。
 */
describe('composer：回车动作（enterAction）', () => {
  it('★ 判据 12：输入法组合中的按键不许被当成发送（中文用户的头号坑）', () => {
    const enter = enterAction as (e: Record<string, unknown>, until: number, now: number) => string
    const ev = (o: Record<string, unknown> = {}) => ({ key: 'Enter', ...o })
    // 三重判据各挡一类引擎：现代引擎、老引擎（无 isComposing 时发 keyCode 229）、Safari（收尾 keydown 在 compositionend 之后）
    expect(enter(ev({ isComposing: true }), 0, 1000)).toBe('ime')
    expect(enter(ev({ keyCode: 229 }), 0, 1000)).toBe('ime')
    expect(enter(ev(), 1010, 1005), 'compositionend（时刻 1000）之后 10ms 窗口内仍属输入法').toBe('ime')
    // 其余姿态：Shift+Enter 换行、非回车键、按住回车
    expect(enter(ev({ shiftKey: true }), 0, 1000)).toBe('pass')
    expect(enter({ key: 'a' }, 0, 1000)).toBe('pass')
    expect(enter(ev({ repeat: true }), 0, 1000)).toBe('ignore')
    // **阳性对照**：这条断言必须能红——普通回车（不组合、不在窗口内、没按住）**要**发出去
    expect(enter(ev(), 0, 1000)).toBe('send')
    expect(enter(ev(), 1000, 1000), '窗口边界：等于不加（不漏不误）').toBe('send')
  })
})
