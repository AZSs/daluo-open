import { describe, expect, it } from 'vitest'

import { todoProgress } from '../../src/core/todo.ts'

/**
 * 任务清单进度计数的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `todo-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 钉两条：①三态齐全时三段都用 U+2002 + '·' + U+2002 连（ASCII 空格连写会被 HTML 吃掉——dsh 原文）；
 * ②零的一项不写（dsh progressLabel：a non-empty list keeps at least one）。
 */
describe('任务面板：进度计数（todoProgress）', () => {
  it('★ 纯函数：进度计数（零项不写、U+2002 分隔）', () => {
    // 三态齐全：三段都用 U+2002 + '·' + U+2002 连（ASCII 空格连写会被 HTML 吃掉——dsh 原文）
    expect(todoProgress([{ status: 'completed' }, { status: 'in_progress' }, { status: 'pending' }])).toBe('1 已完成\u2002·\u20021 进行中\u2002·\u20021 待处理')
    // 零的一项不写（dsh progressLabel：a non-empty list keeps at least one）
    expect(todoProgress([{ status: 'completed' }, { status: 'completed' }])).toBe('2 已完成')
    expect(todoProgress([{ status: 'pending' }])).toBe('1 待处理')
    expect(todoProgress([])).toBe('')
  })
})
