import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { FindingsCard, 卡片头Of, 发现们Of, 位置Of } from '../src/components/FindingsCard.tsx'
import { 工具行 } from '../src/components/Thread.tsx'

/**
 * [AC-10] 评审发现卡片（`spec/code-review.md` §3）。
 *
 * 判据：**只认 `data.findings`**（不解析散文）、每条带严重度与 `文件:行号`、最高严重度在卡头。
 */

const 数据 = {
  findings: [
    { severity: 'high', file: 'src/a.ts', line: 12, title: '缺 await 导致竞态', detail: '并发两次会写同一条状态' },
    { severity: 'medium', file: 'src/b.ts', title: '重复实现' },
  ],
}

describe('[AC-10] 发现卡片', () => {
  it('★ data.findings → 卡片：严重度徽标 + 文件:行号 + 标题，detail 也在', () => {
    const findings = 发现们Of(数据)
    expect(findings).toBeDefined()
    const html = renderToStaticMarkup(createElement(FindingsCard, { findings: findings! }))
    expect(html).toContain('fc-sev-high')
    expect(html).toContain('src/a.ts:12')
    expect(html).toContain('缺 await 导致竞态')
    expect(html).toContain('并发两次会写同一条状态')
    expect(html).toContain('2 条发现 · 最高 high')
  })

  it('★ 行号缺失只给文件；形状不对 ⇒ undefined（回落纯文本，不从 output 猜）', () => {
    expect(位置Of({ severity: 'low', file: 'src/c.ts', title: 'x' })).toBe('src/c.ts')
    expect(发现们Of({ findings: [{ severity: 'high', title: '没有文件' }] })).toBeUndefined()
    expect(发现们Of({ findings: [] })).toBeUndefined()
    expect(发现们Of(null)).toBeUndefined()
  })

  it('★ 卡头取最高严重度（critical > high > medium > low）', () => {
    expect(卡片头Of([{ severity: 'low', file: 'a', title: 'a' }, { severity: 'critical', file: 'b', title: 'b' }])).toBe(
      '2 条发现 · 最高 critical',
    )
  })
})

describe('[AC-10] 校验失败要看得见（卡片回落纯文本）', () => {
  it('★ 没有 data 的错误结果：工具行展开后显示错误原文，而不是静默什么都不画', () => {
    const html = renderToStaticMarkup(
      createElement(工具行, {
        call: {
          toolCallId: 'c1',
          toolName: 'report_findings',
          input: { findings: [] },
          output: 'report_findings: findings 为空——没有发现就不要调用',
          state: 'error',
        },
        在跑: false,
      }),
    )
    expect(html).toContain('findings 为空')
  })
})
