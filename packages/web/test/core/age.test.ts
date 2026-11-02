import { describe, expect, it } from 'vitest'

import { age } from '../../src/core/age.ts'

/**
 * 相对时间的**纯函数判据**（与 dsh 并排看出来的样式差，2026-09-18）：直接 import 页面用的同一份
 * 模块（迁移自 `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `age-core` 标记切 `page.js`
 * 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 对齐 dsh `ui-reference/src/client/locales.ts` 的 time.* 六档：刚刚 / N分钟 / N小时 / N天 / N个月 / N年
 * （改前是 4h / 1d 这种拉丁短单位）。
 */
describe('与 dsh 并排的样式差：相对时间读法', () => {
  it('★ 相对时间是中文阶梯：刚刚 / N分钟 / N小时 / N天 / N个月 / N年（改前是 4h / 1d）', () => {
    const now = Date.now()
    const ago = (ms: number): string => age(now - ms)
    expect(ago(30_000), '不到一分半：刚刚').toBe('刚刚')
    expect(ago(8 * 60_000)).toBe('8分钟')
    expect(ago(5 * 3600_000)).toBe('5小时')
    expect(ago(2 * 86400_000)).toBe('2天')
    expect(ago(70 * 86400_000)).toBe('2个月')
    expect(ago(400 * 86400_000)).toBe('1年')
    // 反面：不许再出现拉丁短单位（那正是「并排看不像」的地方）
    for (const v of ['8分钟', '5小时', '2天', '2个月', '1年']) {
      expect(v, '中文档位里不许混进 h/d/mo').not.toMatch(/[hd]|mo/)
    }
  })
})
