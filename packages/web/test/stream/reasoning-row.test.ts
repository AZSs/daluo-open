/**
 * dsh `ReasoningRow`（本仓 `dsh-ui/ReasoningRow.tsx`）的呈现判据：
 * 摘要口径（dsh 的 firstLine / latestCompletedParagraphFirstLine）、展开态正文挂载、
 * 收起/展开的前置图标（icon → chevron-up）、`data-preview` 的显示语义。
 *
 * 证据口径：断言只对**结构/文字**，样式交给 `dsh-ui/styles/reasoning-row.css`（逐字搬运）
 * 与真浏览器对账（`.scratch/dsh-web-style/spec.mjs`）。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { ReasoningRow } from '../../src/dsh-ui/ReasoningRow.tsx'

function render(props: Parameters<typeof ReasoningRow>[0]): string {
  return renderToStaticMarkup(createElement(ReasoningRow, props))
}

describe('dsh ReasoningRow', () => {
  it('收起态：首行摘要 + 分隔点 + 图标；正文不挂载', () => {
    const html = render({ text: '第一行\n第二行', running: false, expanded: false, onToggle: () => {} })
    expect(html).toContain('class="dsh-think-root"')
    expect(html).toContain('data-preview="true"')
    expect(html).toContain('class="dsh-think-separator"')
    expect(html).toContain('>第一行<')
    expect(html).not.toContain('第二行')
    expect(html).not.toContain('dsh-think-thinkBody')
    // 收起态前置是 think 图标（circle+dot 的 path），不是 chevron
    expect(html).toContain('M10.2854 5.71481')
  })

  it('展开态：正文挂载（thinkBody）、前置换向上 chevron、data-open', () => {
    const html = render({
      text: '想法',
      running: false,
      expanded: true,
      onToggle: () => {},
      children: createElement('div', { className: 'md' }, '正文'),
    })
    expect(html).toContain('data-open="true"')
    expect(html).toContain('class="dsh-think-thinkBody"')
    expect(html).toContain('>正文<')
    expect(html).toContain('M12 10L8.70711 6.70711')
    expect(html).not.toContain('data-preview="true"')
  })

  it('流式摘要取「最近完成段落」的第一行，不跟着正在写的那行抖', () => {
    const html = render({
      text: '第一段第一行\n第一段第二行\n\n第二段第一行\n第二段还在写',
      running: true,
      expanded: false,
      onToggle: () => {},
    })
    // 已完成的行 = 第二段第一行（换行已收到）；还在写的那行不当摘要
    expect(html).toContain('>第二段第一行<')
    expect(html).not.toContain('第二段还在写')
    // 流式 ⇒ 有扫光装饰副本
    expect(html).toContain('class="dsh-shimmer-decoration"')
  })

  it('推理文本为空 ⇒ 只有「思考」，没有分隔点/摘要的 preview', () => {
    const html = render({ text: '', running: true, expanded: false, onToggle: () => {} })
    expect(html).not.toContain('data-preview="true"')
    expect(html).toContain('>思考<')
  })

  it('hidden ⇒ 整行不渲染（dsh 的空推理语义）', () => {
    expect(render({ text: 'x', running: false, expanded: false, onToggle: () => {}, hidden: true })).toBe('')
  })
})
