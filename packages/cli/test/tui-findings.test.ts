import { describe, expect, it } from 'vitest'

import { createReportFindingsTool } from '@daluo/core/internal'
import { contentLines, foldRows, TOOL_FOLD_LINES } from '../src/tui/tool-card.ts'

/**
 * [AC-9] 评审发现在 TUI 工具卡里的呈现（`spec/code-review.md` §3）。
 *
 * TUI 的工具卡画的就是 `output` 正文（`contentLines` → `foldRows`），所以判据钉这两件事：
 * 每条形如 `[severity] 文件:行号 — 标题`；`detail` 跟着该条（缩进），折叠时按既有规则留头尾。
 */

const 发现 = [
  { severity: 'high', file: 'src/a.ts', line: 12, title: '缺 await 导致竞态', detail: '并发两次会写同一条状态' },
  { severity: 'medium', file: 'src/b.ts', title: '重复实现' },
  { severity: 'low', file: 'src/c.ts', line: 3, title: '命名不一致' },
] as const

describe('[AC-9] TUI 发现行', () => {
  it('★ 每条形如 [severity] 文件:行号 — 标题；detail 缩进跟在后面', async () => {
    const 结果 = await createReportFindingsTool().run({ findings: 发现 })
    expect(结果.kind).toBe('success')
    if (结果.kind !== 'success') return
    const 行s = contentLines(String(结果.output))
    expect(行s).toContain('[high] src/a.ts:12 — 缺 await 导致竞态')
    expect(行s).toContain('[medium] src/b.ts — 重复实现')
    expect(行s).toContain('[low] src/c.ts:3 — 命名不一致')
    expect(行s).toContain('  并发两次会写同一条状态')
  })

  it('★ 展开可见全部行；超过折叠阈值时按既有规则留头尾并如实报「还有几行」', async () => {
    // 折叠阈值是 5 行：给 7 条发现（7 行）才真的越过它
    const 很多 = Array.from({ length: 7 }, (_, i) => ({ severity: 'low', file: `src/f${String(i)}.ts`, title: `发现 ${String(i)}` }))
    const 结果 = await createReportFindingsTool().run({ findings: 很多 })
    if (结果.kind !== 'success') throw new Error('预期 success')
    const 行s = contentLines(String(结果.output))
    expect(foldRows(行s, true, TOOL_FOLD_LINES)).toEqual(行s)
    const 折叠 = foldRows(行s, false, TOOL_FOLD_LINES)
    expect(折叠.some((l) => l.includes('还有'))).toBe(true)
    expect(折叠.length).toBeLessThanOrEqual(TOOL_FOLD_LINES + 1)
  })
})

