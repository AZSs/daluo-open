import { describe, expect, it } from 'vitest'

import { 数据摘要, 数据摘要简短, 字节文本 } from '../../src/agent/tool-data-summary.ts'

/** 工具结果摘要（X-01，spec/tool-result-data.md AC-4）：两套口径共用形状判定，认不出就不给。 */
describe('工具结果摘要', () => {
  it('[AC-4] ★ 三种契约形状各给一行；认不出形状 ⇒ undefined（回落文本）', () => {
    expect(数据摘要({ code: 0, lines: 12 })).toBe('exit 0 · 12 行输出')
    expect(数据摘要({ path: 'a.ts', bytes: 2048, lines: 120 })).toBe('a.ts · 2.0 KB · 120 行')
    expect(数据摘要({ pattern: 'TODO', hits: 12, files: 5 })).toBe('/TODO/ · 12 处 / 5 个文件')
    expect(数据摘要({ 未来形状: 1 })).toBeUndefined()
    expect(数据摘要(null)).toBeUndefined()
    expect(数据摘要('x')).toBeUndefined()
    expect(字节文本(-1)).toBe('未知大小')
  })

  it('[AC-4] ★ 网页口径不带 path/pattern（工具行已有 target，不重复同一事实）', () => {
    expect(数据摘要简短({ path: 'a.ts', bytes: 2048, lines: 120 })).toBe('2.0 KB · 120 行')
    expect(数据摘要简短({ pattern: 'TODO', hits: 12, files: 5 })).toBe('12 处 / 5 个文件')
    // bash 两种口径相同（命令已在 target 里，但退出码/行数只有 data 知道）
    expect(数据摘要简短({ code: 1, lines: 3 })).toBe('exit 1 · 3 行输出')
    expect(数据摘要简短({ 未来形状: 1 })).toBeUndefined()
  })
})
