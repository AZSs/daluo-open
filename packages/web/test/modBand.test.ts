import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { ModBandView, 渲染mod树, type ModsFrame } from '../src/components/ModBand.tsx'

/**
 * **桌面端 mod 带**（`X-03` 演进，spec/mods.md）：把 `GET /mods` 的声明式树画成 DOM。
 *
 * 判据：①Box 的 row/column 真的影响布局方向；②Text 的颜色/加粗/暗淡落到样式；
 * ③坏 mod 的 `⚠` 行可见；④空帧不占位（与「没装 mod」逐字一致）。
 */
describe('mod 树渲染', () => {
  it('[AC-7] ★ Box row 用横向 flex，Text 文本都画出来', () => {
    const html = renderToStaticMarkup(
      渲染mod树({
        type: 'Box',
        flexDirection: 'row',
        children: [{ type: 'Text', text: '甲' }, { type: 'Text', text: '乙' }],
      }) as never,
    )
    expect(html).toContain('甲')
    expect(html).toContain('乙')
    expect(html).toContain('flex-direction:row')
  })

  it('★ 主题 token 映射到 CSS 变量；hex 原样用；bold 落字重', () => {
    const html = renderToStaticMarkup(
      createElement(
        'div',
        null,
        渲染mod树({ type: 'Text', text: '成功', color: '成功' }),
        渲染mod树({ type: 'Text', text: '红', color: '#ff0000' }),
        渲染mod树({ type: 'Text', text: '粗', bold: true }),
      ),
    )
    expect(html).toContain('var(--cc-color-success')
    expect(html).toContain('#ff0000')
    expect(html).toContain('font-weight:600')
  })

  it('[AC-8] ★ Progress / Code / Link 各自画出来（与 core 的校验对齐）', () => {
    const html = renderToStaticMarkup(
      createElement(
        'div',
        null,
        渲染mod树({ type: 'Progress', label: '下载', value: 1, max: 4 }),
        渲染mod树({ type: 'Code', source: 'diff --git a/x b/x', path: 'x.ts', format: 'diff' }),
        渲染mod树({ type: 'Link', href: 'https://example.com', label: '站点' }),
      ),
    )
    expect(html).toContain('下载')
    expect(html).toContain('25%')
    expect(html).toContain('diff --git')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain('站点')
  })

  it('[AC-9] ★ 面板里的 Button 画成真按钮（带 label），面板先于状态带', () => {
    const frame: ModsFrame = {
      revision: 1,
      items: [{ id: 'band.js', tree: { type: 'Text', text: '带' } }],
      panes: [{ id: 'panel.tsx', tree: { type: 'Box', children: [{ type: 'Button', key: 'go', label: '点我' }] } }],
      failed: [],
    }
    const html = renderToStaticMarkup(createElement(ModBandView, { frame }))
    expect(html).toContain('<button')
    expect(html).toContain('点我')
    expect(html.indexOf('点我')).toBeLessThan(html.indexOf('带'))
  })

  it('★ 老响应缺 panes 也不崩（向后兼容）', () => {
    const 老 = { revision: 1, items: [{ id: 'a.js', tree: { type: 'Text', text: '带' } }], failed: [] } as unknown as ModsFrame
    const html = renderToStaticMarkup(createElement(ModBandView, { frame: 老 }))
    expect(html).toContain('带')
  })

  it('★ 坏 mod 的 ⚠ 行可见；空帧不渲染', () => {
    const frame: ModsFrame = {
      revision: 2,
      items: [{ id: 'a.js', tree: { type: 'Text', text: '好' } }],
      panes: [],
      failed: [{ id: 'bad.js', reason: '炸了' }],
    }
    const html = renderToStaticMarkup(createElement(ModBandView, { frame }))
    expect(html).toContain('好')
    expect(html).toContain('⚠ mod bad.js 坏了：炸了')
    expect(renderToStaticMarkup(createElement(ModBandView, { frame: { revision: 0, items: [], panes: [], failed: [] } }))).toBe('')
    expect(renderToStaticMarkup(createElement(ModBandView, { frame: null }))).toBe('')
  })
})
