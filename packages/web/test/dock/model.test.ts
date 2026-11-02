import { describe, expect, it } from 'vitest'

import {
  DOCK_KIND_TITLES,
  GUIDE_ENTRIES,
  canCloseTab,
  closeTab,
  guideEntriesDescribed,
  makeTab,
  neighborTab,
  openTab,
  replaceGuideTab,
  seedGuideTab,
  tabAt,
  tabTitleOf,
  workspaceLabel,
} from '../../src/dock/model.ts'
import type { DockTab } from '../../src/dock/types.ts'

/**
 * 标签表规则（底层是 `core/dock.ts` 的四条旧规则，已有判据；这里钉**页面侧包装**）：
 * - 页类型标签去重（再点「文件」只聚焦，不新开）；
 * - 资源标签按地址 reveal（同路径复用）；
 * - 关当前标签 ⇒ 右邻优先；关掉最后一枚 ⇒ 整栏收起；
 * - 引导页单独留着不可关；点引导入口 ⇒ 新页**占引导那一格**。
 */
function tabsOf(...specs: Array<[string, DockTab['kind'], string]>): DockTab[] {
  return specs.map(([id, kind, address]) => makeTab(id, kind, address))
}

describe('右栏标签表', () => {
  it('★ 标题：页类型用类型名，资源用路径末段', () => {
    expect(makeTab('d1', 'files')).toEqual({ id: 'd1', kind: 'files', address: '', title: '工作区文件' })
    expect(makeTab('d2', 'preview', 'src/a.md').title).toBe('a.md')
    expect(makeTab('d3', 'preview', 'README').title).toBe('README')
    expect(tabTitleOf('git', '')).toBe('变更')
    expect(tabTitleOf('guide', '')).toBe('开始')
    expect(DOCK_KIND_TITLES.diff).toBe('改动')
  })

  it('★ 页类型标签去重：已开 ⇒ 复用同一枚，不调 nextId', () => {
    const tabs = tabsOf(['d1', 'files', ''])
    let calls = 0
    const opened = openTab(tabs, 'files', '', () => {
      calls += 1
      return 'd9'
    })
    expect(opened.tab.id).toBe('d1')
    expect(opened.tabs).toBe(tabs)
    expect(calls).toBe(0)
    expect(tabAt(tabs, 'files', '')).not.toBeNull()
    expect(tabAt(tabs, 'git', '')).toBeNull()
  })

  it('★ 资源标签按地址 reveal：同路径复用、不同路径新开', () => {
    const tabs = tabsOf(['d1', 'preview', 'a.ts'])
    const again = openTab(tabs, 'preview', 'a.ts', () => 'd9')
    expect(again.tab.id).toBe('d1')
    expect(again.tabs).toBe(tabs)
    const fresh = openTab(tabs, 'preview', 'b.ts', () => 'd2')
    expect(fresh.tab.id).toBe('d2')
    expect(fresh.tabs.map((tab) => tab.address)).toEqual(['a.ts', 'b.ts'])
  })

  it('★ 关当前标签：焦点落到右邻，没有右邻落左邻', () => {
    const tabs = tabsOf(['d1', 'files', ''], ['d2', 'preview', 'a.ts'], ['d3', 'git', ''])
    expect(closeTab(tabs, 'd2', 'd2')).toEqual({ tabs: tabsOf(['d1', 'files', ''], ['d3', 'git', '']), cur: 'd3', collapse: false })
    expect(closeTab(tabs, 'd3', 'd3').cur, '关最后一枚 → 左邻').toBe('d2')
    expect(closeTab(tabs, 'd1', 'd1').cur, '关第一枚 → 右邻').toBe('d2')
    expect(closeTab(tabs, 'd1', 'd2').cur, '关的不是当前 → 焦点不动').toBe('d1')
  })

  it('★ 关掉最后一枚 ⇒ 整栏收起（collapse=true，cur 置空）', () => {
    const only = tabsOf(['d1', 'files', ''])
    expect(closeTab(only, 'd1', 'd1')).toEqual({ tabs: [], cur: '', collapse: true })
  })

  it('★ 键盘左右走：到头上绕回另一头', () => {
    const tabs = tabsOf(['d1', 'files', ''], ['d2', 'git', ''])
    expect(neighborTab(tabs, 'd1', 1)).toBe('d2')
    expect(neighborTab(tabs, 'd1', -1)).toBe('d2')
    expect(neighborTab(tabs, 'd2', 1)).toBe('d1')
    expect(neighborTab(tabs, 'd1', 0)).toBe('d1')
    expect(neighborTab([], 'd1', 1)).toBe('d1')
  })

  it('★ 引导页单独留着不可关（它是这栏的兜底页）', () => {
    const guideOnly = tabsOf(['d1', 'guide', ''])
    expect(canCloseTab(guideOnly, 'd1')).toBe(false)
    const withFiles = tabsOf(['d1', 'guide', ''], ['d2', 'files', ''])
    expect(canCloseTab(withFiles, 'd1')).toBe(true)
    expect(canCloseTab(withFiles, 'd2')).toBe(true)
    expect(canCloseTab(withFiles, 'nope')).toBe(false)
  })

  it('★ 引导入口与兜底页：两条入口都带描述；新页占引导那一格', () => {
    expect(GUIDE_ENTRIES.map((entry) => entry.kind)).toEqual(['files', 'git'])
    expect(GUIDE_ENTRIES.every((entry) => entry.desc !== '')).toBe(true)
    expect(guideEntriesDescribed()).toBe(true)
    const seed = seedGuideTab(() => 'd1')
    expect(seed).toEqual({ id: 'd1', kind: 'guide', address: '', title: '开始' })
    const tabs = [seed, makeTab('d2', 'files', '')]
    const git = makeTab('d3', 'git', '')
    expect(replaceGuideTab(tabs, 'd1', git)).toEqual([git, makeTab('d2', 'files', '')])
  })

  it('★ 文件页头上的工作区名：活动分组优先，拿不到再退回根的末段', () => {
    expect(
      workspaceLabel([{ name: '大罗', root: '/repo', active: true, sessions: [] }, { name: '别的', root: '/other', sessions: [] }], '/repo'),
    ).toBe('大罗')
    expect(workspaceLabel([{ name: '停的', root: '/other', sessions: [] }], '/repo')).toBe('repo')
    expect(workspaceLabel(undefined, '/x/y')).toBe('y')
    expect(workspaceLabel(undefined, '')).toBe('')
    expect(workspaceLabel([], null)).toBe('')
  })
})
