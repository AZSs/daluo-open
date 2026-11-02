import { describe, expect, it } from 'vitest'

import { busyActions, stepFont } from '../../src/core/pref.ts'

/**
 * 设置面板纯函数夹取的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 判据 18；旧判据按 `pref-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 钉两条：①字号步进夹在区间内、非数字回落缺省；②忙时两档必须互补（主键做一档、副键就做另一档）。
 */
describe('设置面板：字号步进与忙时两档（pref-core）', () => {
  it('★ 字号步进夹取 + 忙时两档互补', () => {
    expect(stepFont(14, 1)).toBe(15)
    expect(stepFont(18, 1), '上界夹住').toBe(18)
    expect(stepFont(12, -1), '下界夹住').toBe(12)
    expect(stepFont('乱写', 1), '非数字回落缺省').toBe(15)
    // **两档必须互补**（主键做一档、副键就做另一档；同一件事不该有两个按钮）
    expect(busyActions('queued')).toEqual({ main: 'queued', alt: 'steering' })
    expect(busyActions('steering')).toEqual({ main: 'steering', alt: 'queued' })
    expect(busyActions('乱写'), '乱写回落不打断').toEqual({ main: 'queued', alt: 'steering' })
  })
})
