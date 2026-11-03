import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { renderMarkdown } from '../src/markdown.tsx'

const html = (source: string): string =>
  renderToStaticMarkup(createElement(Fragment, null, renderMarkdown(source)))

describe('renderMarkdown', () => {
  it('渲染标题 / 粗体 / 行内代码 / 列表 / 表格（GFM）', () => {
    const out = html(['## 验收小节', '', '含 `code` 与 **粗体**。', '', '- 条目一', '- 条目二', '', '| 列 A | 列 B |', '| --- | --- |', '| 1 | 2 |'].join('\n'))
    expect(out).toContain('<h2>验收小节</h2>')
    expect(out).toContain('<strong>粗体</strong>')
    expect(out).toContain('<code>code</code>')
    expect(out).toContain('<li>条目一</li>')
    expect(out).toContain('<table>')
    expect(out).toContain('<th>列 A</th>')
  })

  it('代码围栏走 <pre class="md-pre">，语言标记不泄漏到文本', () => {
    const out = html(['```ts', 'const a = 1', '```'].join('\n'))
    expect(out).toContain('class="md-pre"')
    expect(out).toContain('const a = 1')
    expect(out).not.toContain('```')
  })

  it('外链新窗口 + 图标；非 http(s) 的链接只当文本', () => {
    const ok = html('[文档](https://example.com/a)')
    expect(ok).toContain('href="https://example.com/a"')
    expect(ok).toContain('target="_blank"')
    expect(ok).toContain('🌐')
    const bad = html('[点我](javascript:alert(1))')
    expect(bad).not.toContain('href="javascript')
    expect(bad).toContain('点我')
  })

  it('原始 HTML 不执行：script 标签只显示成文本（React 转义）', () => {
    const out = html('<script>alert(1)</script>')
    expect(out).not.toContain('<script>')
    expect(out).toContain('&lt;script&gt;')
  })

  it('空串返回 null（不占位）', () => {
    expect(renderMarkdown('   ')).toBeNull()
  })
})
