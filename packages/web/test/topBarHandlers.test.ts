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
    renderToStaticMarkup(createElement(TopBar, { title: 't', running: false, onToggleTheme: () => undefined, ...extra }))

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
})
