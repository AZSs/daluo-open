import { describe, expect, it } from 'vitest'

import { ctxPercent } from '../../src/core/ctx.ts'

/**
 * 上下文用量百分比的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 的「百分比是纯函数」那一条；旧判据按 `ctx-core` 标记切
 * `page.js` 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 分子=最近一次请求、夹 0–100、取不到就给 null（不猜数）。
 */
describe('上下文用量芯片：百分比（ctx-core）', () => {
  it('★ 百分比是纯函数：分子=最近一次请求、夹 0–100、取不到就给 null（不猜数）', () => {
    expect(ctxPercent(26800, 128000)).toBe(21)
    expect(ctxPercent(128000, 128000)).toBe(100)
    expect(ctxPercent(200000, 128000), '超了就封顶 100，不印 156%').toBe(100)
    expect(ctxPercent(0, 128000)).toBe(0)
    // **取不到就不猜**：窗口缺/为 0/非法、分子缺 → null（页面据此整枚不画）
    for (const [u, w] of [[null, 128000], [26800, null], [26800, 0], [26800, ''], ['x', 128000], [26800, 'abc'], [-1, 128000]] as const) {
      expect(ctxPercent(u, w), `(${String(u)},${String(w)}) 要给 null`).toBe(null)
    }
  })
})
