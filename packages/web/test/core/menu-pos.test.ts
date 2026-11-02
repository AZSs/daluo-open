import { describe, expect, it } from 'vitest'

import { menuOffset, menuOffsetUp } from '../../src/core/menu-pos.ts'

/**
 * 浮层落点的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 的两条 —— 「用其他应用打开」菜单与权限档菜单；
 * 旧判据按 `menu-pos-core` 标记切 `page.js` 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 两条都是「参照物」的坑：①落点相对**定位祖先**（不是视口）——第一版拿视口坐标设 left/top，
 * 菜单整块被推出屏幕；②向上开的菜单是 **fixed ⇒ 视口坐标**，且第一版给它的定位祖先是页面顶部
 * 那行 ⇒ 菜单被摆到视口上方（实测 y=-171）。
 */
describe('浮层落点：相对定位祖先 / 向上开（menu-pos-core）', () => {
  it('★ menuOffset：相对定位祖先 + 左缘夹取（不是视口坐标）', () => {
    // 钮在视口 x=1202（祖先左缘 1120）⇒ left 必须是相对祖先的 1202+14-1120-200 = -104 ⇒ 夹到 0
    expect(menuOffset({ right: 1216, bottom: 39 }, { left: 1120, top: 12 }, 200)).toEqual({ left: 0, top: 33 })
    // 祖先就在视口原点时，两者等价（对照组：说明差别只在"参照物"）
    expect(menuOffset({ right: 1216, bottom: 39 }, { left: 0, top: 0 }, 200)).toEqual({ left: 1016, top: 45 })
  })

  it('★ menuOffsetUp：向上开用视口坐标（底边贴钮上方 6px、左缘夹取、宽取内容宽）', () => {
    // 芯片在 (400, 743)、视口高 800 ⇒ 菜单左缘贴芯片左缘、底边在芯片上方 6px
    expect(menuOffsetUp({ left: 400, top: 743 }, 800, 208)).toEqual({ left: 400, bottom: 63, width: 208 })
  })
})
