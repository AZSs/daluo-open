import { describe, expect, it } from 'vitest'

import { clipTerminalOutput, TERMINAL_TOOL_MAX_RESULT_CHARS } from '../../src/agent/tools/terminal.ts'

/**
 * 终端输出的裁剪口径（`G2-67`，spec/result-budget.md 的「首尾已保留」）。
 *
 * 为什么单测它而不是只靠 PTY 端到端：这段是**唯一的**结果整形点（三条返回路径都过它），
 * 而它的缺陷恰好是「丢了哪一端」—— 用一条超限输入直接判端点，比真跑 32KB 输出更稳更准。
 */
describe('terminal 输出裁剪：头尾都要留', () => {
  it('未超限 → 逐字不变（不引入任何标记）', () => {
    expect(clipTerminalOutput('hello\n')).toBe('hello\n')
    expect(clipTerminalOutput('x'.repeat(TERMINAL_TOOL_MAX_RESULT_CHARS))).toHaveLength(TERMINAL_TOOL_MAX_RESULT_CHARS)
  })

  it('★ 超限 → 尾部（最新输出）必须保留 + 头部保留 + 如实报省略量 + 不超上限', () => {
    const text = `HEAD-MARK\n${'x'.repeat(TERMINAL_TOOL_MAX_RESULT_CHARS * 2)}\nTAIL-MARK`
    const out = clipTerminalOutput(text)
    expect(out.startsWith('HEAD-MARK')).toBe(true)
    expect(out.endsWith('TAIL-MARK')).toBe(true)
    expect(out).toContain('中段省略')
    expect(out).toContain(`${text.length} 字符`) // 原文总长如实报出
    expect(out).toContain('action=read') // 给出可行动的下一步（分页重读）
    expect(out.length).toBeLessThanOrEqual(TERMINAL_TOOL_MAX_RESULT_CHARS)
  })
})
