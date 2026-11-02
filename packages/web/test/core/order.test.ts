import { describe, expect, it } from 'vitest'

import { reorderNames } from '../../src/core/order.ts'

/**
 * 侧栏拖拽排序「移动一格」的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 判据 37；旧判据按 `order-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 钉两条：向下拖插到目标之后、向上拖插到目标之前；**不许改原数组**（调用方要拿返回值发给服务端）。
 */
describe('侧栏拖拽排序：移动一格（order-core）', () => {
  it('★ 移动一格：往下插到目标之后 / 往上插到目标之前 / 自己身上没动 / 越界原样', () => {
    const base = ['a', 'b', 'c', 'd']
    expect(reorderNames(base, 0, 2), '往下拖：插到目标之后').toEqual(['b', 'c', 'a', 'd'])
    expect(reorderNames(base, 3, 0), '往上拖：插到目标之前').toEqual(['d', 'a', 'b', 'c'])
    expect(reorderNames(base, 1, 1), '拖到自己身上 = 没动（不该产生一次写）').toEqual(base)
    expect(reorderNames(base, -1, 2)).toEqual(base)
    expect(reorderNames(base, 0, 9)).toEqual(base)
    expect(base, '**不许改原数组**（调用方要拿返回值发给服务端）').toEqual(['a', 'b', 'c', 'd'])
  })
})
