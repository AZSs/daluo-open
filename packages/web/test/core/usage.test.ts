import { describe, expect, it } from 'vitest'

import { compactTokens } from '../../src/core/usage.ts'

/**
 * 动作行用量「紧凑读法」的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `usage-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。对齐 dsh 的 Usage pill：950 / 18.2K / 1K / 150K / 1.5M。
 */
describe('动作行：用量紧凑读法（compactTokens）', () => {
  it('★ 用量（紧凑读法）：千以下原样、1K 起缩写、负值归零', () => {
    expect(compactTokens(950)).toBe('950')
    expect(compactTokens(18200), 'dsh 写 18.2K').toBe('18.2K')
    expect(compactTokens(1000)).toBe('1K')
    expect(compactTokens(150000)).toBe('150K')
    expect(compactTokens(1500000)).toBe('1.5M')
    expect(compactTokens(0)).toBe('0')
    expect(compactTokens(-5)).toBe('0')
  })
})
