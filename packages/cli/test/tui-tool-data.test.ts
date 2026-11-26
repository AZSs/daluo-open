import { describe, expect, it } from 'vitest'

import { toolCardRows } from '../src/tui/tool-card.ts'
import { 字节文本, 数据摘要 } from '../src/tui/tool-data.ts'

/**
 * **工具结果的结构化摘要**（`X-01`，spec/tool-result-data.md）。
 *
 * 钉三件事：①三种契约形状各给一行可读摘要；②**认不出 ⇒ `undefined`**（渲染层回落文本，零回归）；
 * ③工具卡有摘要就先铺它、没有就**逐字**与改动前一致。
 */
describe('数据摘要（X-01）', () => {
  it('[AC-4] ★ bash 形状：退出码 + 行数（+ 截断标记）', () => {
    expect(数据摘要({ code: 0, lines: 42 })).toBe('exit 0 · 42 行输出')
    expect(数据摘要({ code: 1, lines: 3, truncated: true })).toBe('exit 1 · 3 行输出（已截断）')
  })

  it('[AC-3] ★ read_file 形状：路径 + 字节 + 行数（+ 片段标记）', () => {
    expect(数据摘要({ path: 'a.ts', bytes: 2048, lines: 120 })).toBe('a.ts · 2.0 KB · 120 行')
    expect(数据摘要({ path: 'a.ts', bytes: 10, lines: 1, partial: true })).toBe('a.ts · 10 B · 1 行（片段）')
  })

  it('[AC-3] ★ grep 形状：模式 + 命中数 + 文件数（+ 截断标记）', () => {
    expect(数据摘要({ pattern: 'foo', hits: 12, files: 5 })).toBe('/foo/ · 12 处 / 5 个文件')
    expect(数据摘要({ pattern: 'x', hits: 1, files: 1, truncated: true })).toBe('/x/ · 1 处 / 1 个文件（已截断）')
  })

  it('[AC-4] ★ 认不出的形状 ⇒ `undefined`（**不猜**：错误摘要比没有摘要更坏）', () => {
    expect(数据摘要(undefined)).toBeUndefined()
    expect(数据摘要(null)).toBeUndefined()
    expect(数据摘要('text')).toBeUndefined()
    expect(数据摘要({})).toBeUndefined()
    expect(数据摘要({ code: '0', lines: 42 }), '类型不对也不认').toBeUndefined()
    expect(数据摘要({ path: 'a', bytes: Number.NaN, lines: 1 })).toBeUndefined()
    // 多出来的字段不影响判定（工具可以加字段，不必同步改渲染层）
    expect(数据摘要({ code: 0, lines: 1, 额外: true })).toBe('exit 0 · 1 行输出')
  })

  it('★ 字节换算三档（与 send_file 同一套口径）', () => {
    expect(字节文本(512)).toBe('512 B')
    expect(字节文本(2048)).toBe('2.0 KB')
    expect(字节文本(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(字节文本(Number.NaN)).toBe('未知大小')
  })
})

describe('工具卡上的摘要行（X-01 AC-5）', () => {
  it('[AC-5] ★ 有摘要 ⇒ 先铺「· 摘要」一行，正文照旧折行', () => {
    const 行 = toolCardRows('第一行内容\n第二行内容', false, 'exit 0 · 2 行输出')
    expect(行[0]!.text).toBe('· exit 0 · 2 行输出')
    expect(行.slice(1).map((r) => r.text)).toEqual(['第一行内容', '第二行内容'])
  })

  it('[AC-5] ★ 没有摘要 ⇒ **逐字**与改动前一致（零回归）', () => {
    const 无 = toolCardRows('正文', false)
    const 空 = toolCardRows('正文', false, '')
    expect(空).toEqual(无)
    expect(无[0]!.text).toBe('正文')
  })
})

/** 第二轮审查 P1-3：摘要行在**展开态**也要在（展开正文不该把它挤掉）。 */
describe('摘要行与展开（X-01）', () => {
  it('★ `expanded=true` ⇒ 摘要行仍在最前，正文全展开', () => {
    const 多行 = Array.from({ length: 20 }, (_, i) => `第 ${String(i + 1)} 行`).join('\n')
    const 折 = toolCardRows(多行, false, 'exit 0 · 20 行输出')
    const 展 = toolCardRows(多行, true, 'exit 0 · 20 行输出')
    expect(折[0]!.text).toBe('· exit 0 · 20 行输出')
    expect(展[0]!.text, '展开态也要有摘要行').toBe('· exit 0 · 20 行输出')
    expect(展.length, '展开后正文行数应多于折叠').toBeGreaterThan(折.length)
  })
})
