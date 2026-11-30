import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Dock 页签布局回归（2026-11-30 用户截图：`面板` 页签的 `×` 掉到标签下面）。
 *
 * 根因是 `.dock-tab` 没有禁止收缩/换行：页签一多、标签一长，标签与关闭按钮就折成两行。
 * 这是纯 CSS 行为，用源码判据钉住三个关键字（DOM 里量几何需要真浏览器，不进单测）。
 */
describe('Dock 页签布局', () => {
  it('★ .dock-tab 横排、不换行、不被压缩', () => {
    const css = readFileSync(new URL('../src/styles/app-dock.css', import.meta.url), 'utf8')
    const 块 = css.slice(css.indexOf('.dock-tab {'))
    const 规则 = 块.slice(0, 块.indexOf('}'))
    expect(规则).toContain('display: inline-flex')
    expect(规则).toContain('white-space: nowrap')
    expect(规则).toContain('flex: 0 0 auto')
  })
})
