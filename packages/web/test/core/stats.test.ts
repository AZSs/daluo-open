import { describe, expect, it } from 'vitest'

import { fmtTokens, statPills } from '../../src/core/stats.ts'

/**
 * 会话统计行胶囊的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 判据 28；旧判据按 `stats-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 口径：空会话不画；两枚胶囊对齐 dsh StatsPills（左 = 轮/步，右 = tok + 缓存命中）；缺项不占位；
 * **不做 tok/s 是刻意的**（日志里没有 per-request 时间戳，编不出诚实的速率）。
 */
describe('会话统计行：胶囊与 token 读法（stats-core）', () => {
  it('★ 空会话不画 / 两枚胶囊 / 缺项不占位 / token 三档 / 不编速率', () => {
    // 空会话**不画**（没数据就别占地方——空壳红线）。
    // 注意要挑一个"能分辨"的输入：全 0 时就算没那条守卫，pills 也是空的、输出同样是 []（判据会假绿）。
    // 所以这里用「有 tokens 但没有轮也没有步」（比如从中段跳进来的视图）——那种状态没有可描述的意义。
    expect(statPills({ turns: 0, steps: 0, promptTokens: 0, completionTokens: 0, cachedTokens: null })).toEqual([])
    expect(statPills({ turns: 0, steps: 0, promptTokens: 100, completionTokens: 50, cachedTokens: null })).toEqual([])
    // 两枚胶囊（对齐 dsh StatsPills 的「1 turns 10 steps」「297K tok · Cache hit 87%」那种分法）：
    // 左 = 轮/步，右 = tok + 缓存命中
    expect(statPills({ turns: 3, steps: 12, promptTokens: 8000, completionTokens: 410, cachedTokens: 6960 })).toEqual([
      '3 轮 · 12 步',
      '8.4K tok · 缓存命中 87%',
    ])
    // **缺项不占位**：provider 没回 cachedTokens ⇒ 不写命中率（不编）；只有轮没有步 ⇒ 不写「0 步」
    expect(statPills({ turns: 1, steps: 0, promptTokens: 100, completionTokens: 20, cachedTokens: null })).toEqual(['1 轮', '120 tok'])
    // 人话 token 数三档 + 边界
    expect(fmtTokens(999)).toBe('999')
    expect(fmtTokens(1234)).toBe('1.2K')
    expect(fmtTokens(12345)).toBe('12K')
    expect(fmtTokens(2_000_000)).toBe('2.0M')
    expect(fmtTokens(0)).toBe('0')
    // **不做 tok/s 是刻意的**（日志里没有 per-request 时间戳，编不出诚实的速率）——
    // 判据用**行为**而不是扫源码：注释里就写着 "tok/s" 这个词，扫子串会误伤解释（同类坑：早先那条
    // 也栽在"注释里的 innerHTML"上）。这里给一个"最诱人算速率"的输入，断言输出里没有速率。
    expect(
      statPills({ turns: 5, steps: 20, promptTokens: 500_000, completionTokens: 20_000, cachedTokens: null }),
      '编不出诚实的速率就别写速率',
    ).not.toContain('tok/s')
  })
})
