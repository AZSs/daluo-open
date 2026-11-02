import { describe, expect, it } from 'vitest'

import { detailTabsOf } from '../../src/core/trajdetail.ts'

/**
 * 轨迹详情页签集的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `trajdetail-core` 标记切 `page.js`
 * 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 钉「按格类型给页签，且**没有数据的页签不给**」（dsh detailTabs 的裁剪版）：点了空壳比不给更坏。
 */
describe('轨迹区续：详情面板页签（dsh detailTabs 的裁剪版）', () => {
  it('★ 详情页签集按格类型给，且**没有数据的页签不给**（dsh detailTabs 的裁剪版）', () => {
    const ids = (r: { kind: string; hasInput?: boolean; hasOutput?: boolean; text: string }) => detailTabsOf(r).map((t: { id: string }) => t.id)
    // 工具往返：概述 / 参数 / 结果 / 计时（有入参出参才给对应页签）
    expect(ids({ kind: 'tool-call', hasInput: true, hasOutput: true, text: '' })).toEqual(['overview', 'input', 'output', 'timing'])
    expect(ids({ kind: 'tool-call', hasInput: true, hasOutput: false, text: '' }), '还没结果 ⇒ 不给「结果」空壳').toEqual(['overview', 'input', 'timing'])
    expect(ids({ kind: 'tool-call', hasInput: false, hasOutput: false, text: '' })).toEqual(['overview', 'timing'])
    // 文本与元数据：概述 / 预览（有正文才给）/ 原始内容
    expect(ids({ kind: 'assistant-text', text: '正文' })).toEqual(['overview', 'rendered', 'raw'])
    expect(ids({ kind: 'user', text: '你说了什么' })).toEqual(['overview', 'rendered', 'raw'])
    expect(ids({ kind: 'todo', text: '' }), '没有正文 ⇒ 不给「预览」').toEqual(['overview', 'raw'])
    expect(ids({ kind: 'event', text: 'x' })).toEqual(['overview', 'rendered', 'raw'])
    // **边界**：dsh 还有 Schema / 来源 / 差异三个页签——我们的投影不带工具 schema、不带注入来源，
    // 所以一律不给（点了就是空壳）；这条断言把边界钉在判据里，不是靠注释。
    expect(ids({ kind: 'tool-call', hasInput: true, hasOutput: true, text: 'x' })).not.toContain('schema')
    expect(ids({ kind: 'assistant-text', text: 'x' })).not.toContain('source')
    expect(ids({ kind: 'compaction', text: 'x' })).not.toContain('diff')
  })
})
