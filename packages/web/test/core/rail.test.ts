import { describe, expect, it } from 'vitest'

import { activeTurnIndex, shouldShowToBottom } from '../../src/core/rail.ts'

/**
 * 回合导航条与「回到最新」浮标的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 判据 29；旧判据按 `rail-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 边界（**容差是刻意的**）：差 1px 之内算"到达了"——浏览器给的 rect 有子像素误差，严格比较会让
 * 某几格永远点不亮。
 */
describe('回合导航条：active 刻度与浮标（rail-core）', () => {
  it('★ 刻度按真实位置取 active（含 1px 容差）；浮标只在滚上去且有得滚时出现', () => {
    // 没有回合就没有 active（返回 -1，调用方据此不给任何刻度上色）
    expect(activeTurnIndex([], 0)).toBe(-1)
    const tops = [0, 100, 200]
    expect(activeTurnIndex(tops, 0)).toBe(0)
    expect(activeTurnIndex(tops, 98), '还差 2px 没到 ⇒ 仍是上一格').toBe(0)
    // 边界（**容差是刻意的**）：差 1px 之内算"到达了"——浏览器给的 rect 有子像素误差，
    // 严格比较会让某几格永远点不亮（第一版判据就是把这个容差当成了 bug，写反了期望）。
    expect(activeTurnIndex(tops, 99)).toBe(1)
    expect(activeTurnIndex(tops, 99.6)).toBe(1)
    expect(activeTurnIndex(tops, 100), '正好到第二轮的顶 ⇒ 第二格亮').toBe(1)
    expect(activeTurnIndex(tops, 250), '滚到最后 ⇒ 最后一格亮（不是越界）').toBe(2)

    // 浮标：没得滚不出现、已在底部不出现、滚上去了才出现
    expect(shouldShowToBottom(true, true)).toBe(false)
    expect(shouldShowToBottom(false, false)).toBe(false)
    expect(shouldShowToBottom(false, true)).toBe(true)
  })
})
