import { describe, expect, it } from 'vitest'

import { fmtDuration, shouldFold, turnSummary } from '../../src/core/fold.ts'

/**
 * 回合过程折叠口径的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 判据 14；旧判据按 `fold-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 三条口径都是「宁可摊开」的保守选择，**每一条都要能单独否决折叠**——否则折起来就会把「炸过」或
 * 「你刚跳过来的那一条」藏掉。
 */
describe('回合过程折叠：摘要 / 用时 / 折叠判定（fold-core）', () => {
  it('★ 回合过程折叠的口径（最少两个才折、失败不折、跳转命中不折）', () => {
    expect(turnSummary(3, 0, 0, 0)).toBe('3 个工具调用')
    expect(turnSummary(3, 1, 0, 0), '失败要点名（否则折起来把炸过藏了）').toBe('3 个工具调用（含 1 个失败）')
    // 补口径（对比清单第一梯队第 4 条，对齐 dsh 的「18 tool calls · 2 messages」）：消息数与用时
    expect(turnSummary(3, 0, 2, 0), '要报这个回合产出多少条消息').toBe('3 个工具调用 · 2 条消息')
    // 用时单位走 dsh 中文 locale（'{minutes}分{seconds}秒'）——2026-09-17 随动作行一起改的
    expect(turnSummary(3, 1, 2, 94000)).toBe('3 个工具调用 · 2 条消息（含 1 个失败） · 1分34秒')
    // **缺项不占位**：消息数为 0 不写「0 条消息」、用时太短不写「0s」（空话比没有更烦）
    expect(turnSummary(3, 0, 0, 900)).toBe('3 个工具调用')
    expect(turnSummary(0, 0, 5, 1000), '没有工具调用的回合不折，也就没有摘要').toBe('')
    // 用时的人话（三档，单位走 dsh 中文 locale：'{seconds}秒' / '{minutes}分{seconds}秒' / '{hours}小时…'；
    // 秒一律两位补零——dsh 的 pad2，'1分05秒' 而不是 '1分5秒'）
    expect(fmtDuration(12000)).toBe('12秒')
    expect(fmtDuration(94000)).toBe('1分34秒')
    expect(fmtDuration(120000)).toBe('2分00秒')
    expect(fmtDuration(3_840_000)).toBe('1小时04分00秒')
    expect(fmtDuration(0)).toBe('')
    // 折的三条口径
    expect(shouldFold(2, 0, false, 'fold')).toBe(true)
    expect(shouldFold(1, 0, false, 'fold'), '一个卡片本来就够紧凑，折了反而多一次点击').toBe(false)
    expect(shouldFold(0, 0, false, 'fold')).toBe(false)
    expect(shouldFold(2, 1, false, 'fold'), '有失败不折（错误就该吵）').toBe(false)
    expect(shouldFold(5, 0, true, 'fold'), '检索刚跳过来的那回合不折（折了等于没跳）').toBe(false)
    // 设置里选了「全摊开」⇒ 连失败都不折（用户明确要看过程，这是他的选择）
    expect(shouldFold(9, 3, true, 'expand')).toBe(false)
  })
})
