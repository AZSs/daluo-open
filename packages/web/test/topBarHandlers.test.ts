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
 * **模块 23 改稿（2026-12-08）**：顶栏从「应用 / 编辑」分段控件改成**页面导航下划线 tab**
 * 「对话 / 轨迹」；「编辑」（右栏文件面板）降为右侧一枚可按下图标。
 *
 * 判据：① 没给 onTrajectory ⇒ 只有「对话」，不出现「轨迹」（空态没有会话就没有轨迹）；
 * ② 给了 ⇒ 两个 tab，且「对话」是选中态；③ 文件面板图标没给处理函数就不画，给了一阵
 * `aria-pressed` 跟右栏同源；④ 旧的分段控件 class 不再出现（防止两套导航并存）。
 */
describe('[模块 23] 顶栏页面导航 tab', () => {
  const 画 = (extra: Record<string, unknown>): string =>
    renderToStaticMarkup(createElement(TopBar, { onToggleTheme: () => undefined, ...extra }))

  it('★ 没给 onTrajectory ⇒ 只有「对话」一个 tab', () => {
    const html = 画({})
    expect(html).toContain('topbar-tabs')
    expect(html).toContain('aria-selected="true"')
    expect(html).toContain('对话')
    expect(html).not.toContain('轨迹')
  })

  it('★ 给了 ⇒ 「对话 / 轨迹」两个 tab，对话选中、轨迹未选中', () => {
    const html = 画({ onTrajectory: () => undefined })
    expect(html).toMatch(/aria-selected="true"[^>]*>\s*对话/)
    expect(html).toMatch(/aria-selected="false"[^>]*>\s*轨迹/)
  })

  it('★ 文件面板：没给 view/onView ⇒ 不画图标；给了一阵 aria-pressed', () => {
    expect(画({})).not.toContain('文件面板（编辑）')
    const 开 = 画({ view: '编辑', onView: () => undefined })
    expect(开).toContain('文件面板（编辑）')
    expect(开).toMatch(/aria-pressed="true"[^>]*title="文件面板（编辑）"|title="文件面板（编辑）"[^>]*aria-pressed="true"/)
    const 关 = 画({ view: '应用', onView: () => undefined })
    expect(关).toMatch(/aria-pressed="false"/)
  })

  it('★ 旧的分段控件不再出现（不并存两套导航）', () => {
    const html = 画({ view: '应用', onView: () => undefined, onTrajectory: () => undefined })
    expect(html).not.toContain('topbar-seg')
    expect(html).not.toContain('seg-item')
  })
})
