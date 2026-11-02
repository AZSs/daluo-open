import { describe, expect, it } from 'vitest'

import { flatRows } from '../../src/core/sidebar-view.ts'

/**
 * 侧栏「会话」平铺视图的行序（spec/web-ui.md 决策 63）的**纯函数判据**：直接 import 页面用的
 * 同一份模块（迁移自 `packages/server/test/ui-sidebar.test.ts`；旧判据按
 * `sidebar-view-core` 标记切 `page.js` 源码再 `new Function` 求值——断言与输入一字未改）。
 */
describe('侧栏布局：视图页签（两档都是真视图，同一份数据）', () => {
  it('★ `flatRows` 纯函数：跨组拉直 + **按创建时间倒序**（活跃变了也不跳）+ 坏值不乱插队', () => {
    const groups = [
      { name: '甲', root: '/r/a', active: true, sessions: [{ name: 'a1', createdAtMs: 100, lastActiveMs: 9_999 }, { name: 'a2', createdAtMs: 900, lastActiveMs: 1 }] },
      { name: '乙', root: '/r/b', active: false, sessions: [{ name: 'b1', createdAtMs: 500, lastActiveMs: 7 }, { name: 'b2' }] },
    ]
    // ★ 注意 a1 的**活跃时间最大**（9999）却排在最后：缺省排序键是创建时间（G3-23），活跃不再让行跳
    expect(flatRows(groups).map((e: { row: { name: string } }) => e.row.name), '按创建时间倒序，没有时间的排最后').toEqual(['a2', 'b1', 'a1', 'b2'])
    // ★ 并列时按文件名码点序（确定性：同输入同输出，刷新不换序）
    const 并列 = [
      { name: 'w', root: '/r/w', active: false, sessions: [{ name: 'b', createdAtMs: 5 }, { name: 'a', createdAtMs: 5 }] },
    ]
    expect(flatRows(并列).map((e: { row: { name: string } }) => e.row.name)).toEqual(['a', 'b'])
    expect(flatRows(groups)[0]!.wsname, '行里带着它属于哪个工作区').toBe('甲')
    expect(flatRows(groups)[0]!.active, '活动根的标记跟着行走').toBe(true)
    // 坏输入不炸（服务端字段缺失时页面不该白屏）
    expect(flatRows([])).toEqual([])
    expect(flatRows([{ name: 'x', root: '/r/x', sessions: null }])).toEqual([])
    expect(flatRows(undefined)).toEqual([])
  })
})
