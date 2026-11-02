import { describe, expect, it } from 'vitest'

import { dockMenuPos } from '../../src/core/dock-menu.ts'

/**
 * 右栏 dock 「＋ 菜单」落点的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `dock-menu-core` 标记切 `page.js`
 * 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 钳制规则：顶上留 6px（bottom 30 ⇒ top 36）；右越界贴右缘、左越界贴 0。
 */
describe('右栏 dock：＋ 菜单落点（视口坐标 + 右缘夹取）', () => {
  it('★ 落点纯函数：视口坐标 + 左/右越界夹取（右边留 8px 菜单自身宽）', () => {
    expect(dockMenuPos({ left: 100, bottom: 30 }, 180, 1600)).toEqual({ left: 100, top: 36 })
    expect(dockMenuPos({ left: 1500, bottom: 30 }, 180, 1600), '右边越界就贴右缘').toEqual({ left: 1412, top: 36 })
    expect(dockMenuPos({ left: -20, bottom: 30 }, 180, 1600), '左越界贴 0').toEqual({ left: 0, top: 36 })
  })
})
