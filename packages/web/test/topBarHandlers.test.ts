import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { TopBar } from '../src/components/TopBar.tsx'

/**
 * **[AC-62] 顶栏不许有空壳按钮（`D-26`）**：`↗ 分享` 与 `⋯ 更多` 曾经**有图标有 title、点了没反应**。
 * 现在改成「没给处理函数就**根本不渲染**」—— 结构上不可能再出现空壳，判据直接断言这一点。
 */
describe('[AC-62] 顶栏按钮必须有动作', () => {
  const 画 = (extra: Record<string, unknown>): string =>
    renderToStaticMarkup(createElement(TopBar, { onToggleTheme: () => undefined, ...extra }))

  it('★ 没给 onMore / onShare ⇒ 这两枚**不出现**', () => {
    const html = 画({})
    expect(html).not.toContain('更多')
    expect(html).not.toContain('导出会话')
    expect(html, '主题切换始终在').toContain('主题切换')
  })

  it('★ 给了 ⇒ 出现，且各自带明确 title', () => {
    const html = 画({ onMore: () => undefined, onShare: () => undefined })
    expect(html).toContain('更多（命令面板）')
    expect(html).toContain('导出会话（下载 JSONL）')
  })

  it('★ 只给一个 ⇒ 只出现一个（不连带另一个）', () => {
    const html = 画({ onShare: () => undefined })
    expect(html).toContain('导出会话')
    expect(html).not.toContain('更多（命令面板）')
  })

  it('★ 顶栏不再显示会话标题与「就绪」chip（决策 103）', () => {
    const html = 画({ view: '应用', onView: () => undefined })
    expect(html).not.toContain('就绪')
    expect(html).not.toContain('class="title"')
  })
})

/**
 * **决策 103**：顶栏左侧学 dsh，换成「应用 / 编辑」分段控件。两态与右栏同源
 * （应用 = 只看会话，编辑 = 右栏文件面板展开），所以**没给处理函数时整块不画**。
 */
describe('[决策 103] 顶栏分段控件', () => {
  const 画 = (extra: Record<string, unknown>): string =>
    renderToStaticMarkup(createElement(TopBar, { onToggleTheme: () => undefined, ...extra }))

  it('★ 没给 view / onView ⇒ 分段控件不出现', () => {
    const html = 画({})
    expect(html).not.toContain('topbar-seg')
  })

  it('★ view=应用 ⇒ 「应用」亮、「编辑」灭', () => {
    const html = 画({ view: '应用', onView: () => undefined })
    expect(html).toContain('topbar-seg')
    expect(html).toMatch(/aria-selected="true"[^>]*>(?:<svg[\s\S]*?<\/svg>)?\s*应用/)
    expect(html).toMatch(/aria-selected="false"(?:[^>]*)>\s*编辑/)
  })

  it('★ view=编辑 ⇒ 反过来', () => {
    const html = 画({ view: '编辑', onView: () => undefined })
    expect(html).toMatch(/aria-selected="false"[^>]*>(?:<svg[\s\S]*?<\/svg>)?\s*应用/)
    expect(html).toMatch(/aria-selected="true"[^>]*>\s*编辑/)
  })
})
