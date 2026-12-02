import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { ModBandView, ModPaneView, 下次重拉毫秒, 渲染mod树, type ModsFrame } from '../src/components/ModBand.tsx'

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
    expect(html).toContain('mod-row') // 横向布局由 CSS 类承载（样式不再内联）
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
    expect(html).toContain('font-weight:650')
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

  it('[AC-7] ★ 桌面形态：状态带只画 items，面板归右侧 Dock（不在输入框上方）', () => {
    const frame: ModsFrame = {
      revision: 1,
      items: [{ id: 'band.js', tree: { type: 'Text', text: '带' } }],
      panes: [{ id: 'panel.tsx', tree: { type: 'Box', children: [{ type: 'Button', key: 'go', label: '点我' }] } }],
      failed: [],
    }
    const 带 = renderToStaticMarkup(createElement(ModBandView, { frame }))
    expect(带).toContain('带')
    expect(带, '面板不该出现在输入框上方').not.toContain('点我')

    const 面板 = renderToStaticMarkup(createElement(ModPaneView, { frame }))
    expect(面板).toContain('<button')
    expect(面板).toContain('点我')
  })

  it('[AC-7] ★ 没有面板时 ModPaneView 返回空；有面板时按顺序画', () => {
    expect(renderToStaticMarkup(createElement(ModPaneView, { frame: { revision: 0, items: [], panes: [], failed: [] } }))).toBe('')
    const frame: ModsFrame = {
      revision: 1,
      items: [],
      panes: [
        { id: 'a.tsx', tree: { type: 'Text', text: '甲面板' } },
        { id: 'b.tsx', tree: { type: 'Text', text: '乙面板' } },
      ],
      failed: [],
    }
    const html = renderToStaticMarkup(createElement(ModPaneView, { frame }))
    expect(html).toContain('甲面板')
    expect(html).toContain('乙面板')
  })

  it('★ 老响应缺 panes 也不崩（向后兼容）', () => {
    const 老 = { revision: 1, items: [{ id: 'a.js', tree: { type: 'Text', text: '带' } }], failed: [] } as unknown as ModsFrame
    const html = renderToStaticMarkup(createElement(ModBandView, { frame: 老 }))
    expect(html).toContain('带')
  })

  it('[AC-17] ★ 状态行画在状态带之后', () => {
    const frame: ModsFrame = {
      revision: 1,
      items: [{ id: 'a.js', tree: { type: 'Text', text: '带' } }],
      panes: [],
      status: ['进度 1/3'],
      failed: [],
    }
    const html = renderToStaticMarkup(createElement(ModBandView, { frame }))
    expect(html).toContain('进度 1/3')
    expect(html.indexOf('带')).toBeLessThan(html.indexOf('进度 1/3'))
  })

  it('[AC-18] ★ toast 画在 status 之前', () => {
    const frame: ModsFrame = {
      revision: 1, items: [], panes: [],
      status: ['常驻状态'], toasts: ['保存了'], failed: [],
    }
    const html = renderToStaticMarkup(createElement(ModBandView, { frame }))
    expect(html).toContain('保存了')
    expect(html.indexOf('保存了')).toBeLessThan(html.indexOf('常驻状态'))
    // 桌面没有推送：按最早 expiresAt 主动重拉，否则 toast 会挂到下次交互
    expect(下次重拉毫秒([1000, 2000], 900)).toBe(180)
    expect(下次重拉毫秒([950], 1000)).toBe(50)
  })

  it('[AC-23] ★ Raster 在桌面回退成等宽文本', () => {
    const html = renderToStaticMarkup(createElement(ModPaneView, {
      frame: { revision: 1, items: [], panes: [{ id: 'r.js', tree: { type: 'Raster', cells: 'abcd', columns: 2, rows: 2 } }], failed: [] },
    }))
    expect(html).toContain('<pre')
    expect(html).toContain('ab')
    expect(html).toContain('cd')
  })

  it('[AC-13] ★ Input / Select 画成真控件', () => {
    const html = renderToStaticMarkup(
      createElement(ModPaneView, {
        frame: {
          revision: 1,
          items: [],
          panes: [{
            id: 'form.tsx',
            tree: {
              type: 'Box',
              flexDirection: 'column',
              children: [
                { type: 'Input', key: 'name', label: '名字', placeholder: '输入' },
                { type: 'Select', key: 'pick', label: '选', options: [{ value: 'a', label: 'A' }, { value: 'b' }] },
              ],
            },
          }],
          failed: [],
        },
      }),
    )
    expect(html).toContain('<input')
    expect(html).toContain('<select')
    expect(html).toContain('value="a"')
    expect(html).toContain('>A</option>')
  })

  it('[AC-14] ★ Svg 走 data URL img（不内联脚本），Markdown 纯文本且转义', () => {
    const html = renderToStaticMarkup(
      createElement(ModPaneView, {
        frame: {
          revision: 1,
          items: [],
          panes: [{
            id: 'media.tsx',
            tree: {
              type: 'Box',
              flexDirection: 'column',
              children: [
                { type: 'Svg', source: '<svg><script>alert(1)</script></svg>', alt: '示意图' },
                { type: 'Markdown', text: '<img src=x onerror=alert(1)>' },
              ],
            },
          }],
          failed: [],
        },
      }),
    )
    expect(html).toContain('data:image/svg+xml')
    expect(html).toContain('alt="示意图"')
    expect(html, 'SVG 在 img 上下文里，不内联 script').not.toContain('<script>')
    expect(html, 'Markdown 先纯文本、React 转义 HTML').toContain('&lt;img')
  })

  it('[AC-7] ★ 状态带最多 2 行、⚠ 优先，其余折叠（与 TUI 对齐）', () => {
    const frame: ModsFrame = {
      revision: 1,
      items: [
        { id: 'a.js', tree: { type: 'Text', text: 'A' } },
        { id: 'b.js', tree: { type: 'Text', text: 'B' } },
        { id: 'c.js', tree: { type: 'Text', text: 'C' } },
      ],
      panes: [],
      failed: [{ id: 'bad.js', reason: '炸了' }],
    }
    const html = renderToStaticMarkup(createElement(ModBandView, { frame }))
    expect(html).toContain('⚠ mod bad.js 坏了')
    expect(html).toContain('A')
    expect(html).not.toContain('C')
    expect(html).toContain('另有 2 条')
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

  it('[AC-47] ★ mod Text 的 markdown 是 opt-in：声明才解析，未声明逐字；无原始 HTML', () => {
    const 渲染 = (tree: Parameters<typeof 渲染mod树>[0]): string =>
      renderToStaticMarkup(createElement('div', null, 渲染mod树(tree)))
    const 开: unknown = { type: 'Text', text: '**粗** 和 `code`', markdown: true }
    const 关: unknown = { type: 'Text', text: '**粗** 和 `code`' }
    expect(渲染(开 as never)).toContain('<strong>粗</strong>')
    expect(渲染(开 as never)).toContain('<code>code</code>')
    expect(渲染(关 as never)).toContain('**粗**')
    expect(渲染(关 as never)).not.toContain('<strong>')
    // 原始 HTML 不执行：只以文本出现
    const 坏: unknown = { type: 'Text', text: '<script>alert(1)</script>', markdown: true }
    const 输出 = 渲染(坏 as never)
    expect(输出).not.toContain('<script>')
    expect(输出).toContain('&lt;script&gt;')
  })
})
