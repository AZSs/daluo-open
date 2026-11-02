import { describe, expect, it } from 'vitest'

import { taskElapsed, taskStatusLabel } from '../../src/core/jobs.ts'

/**
 * 后台任务浮层的**纯函数判据**（spec/web-jobs.md）：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `jobs-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 钉两条：①认不出的状态也给词（行不许空白）；②坏时间给空串而不是 NaN。
 */
describe('后台任务浮层：状态词与用时', () => {
  it('★ 状态词与用时（纯函数跑真输入）：认不出的状态也给词、坏时间不画 NaN', () => {
    expect(taskStatusLabel('running')).toBe('运行中')
    expect(taskStatusLabel('completed')).toBe('已完成')
    expect(taskStatusLabel('stopped')).toBe('已停止')
    expect(taskStatusLabel('error')).toBe('失败')
    expect(taskStatusLabel('什么鬼'), '认不出的状态也要给词（行不许空白）').toBe('未知')
    const now = Date.parse('2026-09-18T10:00:30.000Z')
    expect(taskElapsed('2026-09-18T10:00:00.000Z', now)).toBe('30s')
    expect(taskElapsed('2026-09-18T09:50:00.000Z', now), '10 分 30 秒 ⇒ 四舍五入到 11m（分钟档）').toBe('11m')
    expect(taskElapsed('2026-09-18T07:00:00.000Z', now)).toBe('3h')
    expect(taskElapsed('不是时间', now), '坏时间给空串而不是 NaN').toBe('')
  })
})
