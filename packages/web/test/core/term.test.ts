import { describe, expect, it } from 'vitest'

import { TERM_PAGE_MAX_CHARS, termPinned, termTrimLength } from '../../src/core/term.ts'

/**
 * 终端面两条呈现规则的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `term-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 */
describe('终端面板：两条呈现规则（钉底判定 / 页面侧上限）', () => {
  it('★ 两条呈现规则跑真输入：钉底判定 / 页面侧上限', () => {
    // 钉底：差 8px 内算「在底部」（用户往上翻了就别抢他的滚动位置）
    expect(termPinned(700, 100, 800)).toBe(true)
    expect(termPinned(693, 100, 800), '差 7px：还算在底部').toBe(true)
    expect(termPinned(600, 100, 800), '往上翻了 100px：不抢').toBe(false)
    // 页面侧上限：超了从头丢，没超就是 0
    expect(termTrimLength('abc', 10)).toBe(0)
    expect(termTrimLength('abcdef', 4)).toBe(2)
    expect(TERM_PAGE_MAX_CHARS, '上限是两三百 KB 量级（服务端的回滚才是真相）').toBeGreaterThan(64 * 1024)
  })
})
