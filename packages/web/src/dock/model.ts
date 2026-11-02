/**
 * dock 标签表的**页面侧规则**（纯函数）：在 `core/dock.ts` 的标签表规则之上包一层，
 * 补上「页类型 → 标题 / 描述 / 引导入口」与「开一枚要新 id」这些只跟本组件有关的决定。
 *
 * 底层的四条规则逐字来自旧页 `dock-core`（`page.js:5148-5211`）：页类型去重、资源按地址
 * reveal、引导页单独留着不可关、关掉最后一枚 = 收起整栏；这里**不复制**它们，只调用。
 */
import {
  GUIDE_KIND,
  dockCanClose as dockCanCloseRaw,
  dockClose as dockCloseRaw,
  dockIndexOf as dockIndexOfRaw,
  dockNeighbor as dockNeighborRaw,
  dockOpen as dockOpenRaw,
  dockReplace as dockReplaceRaw,
  guideShowsDesc as guideShowsDescRaw,
} from '../core/dock.ts'

import type { SessionGroup } from '../lib/types.ts'
import type { DockKind, DockTab } from './types.ts'

type TabList = DockTab[]
type OpenResult = { tabs: TabList; tab: DockTab }
type CloseResult = { tabs: TabList; cur: string; collapse: boolean }

// 抽出的纯函数模块保持 @ts-nocheck；调用侧补签名，避免 any 渗进来。
const dockCanClose = dockCanCloseRaw as (tabs: TabList, id: string) => boolean
const dockClose = dockCloseRaw as (tabs: TabList, id: string, cur: string) => CloseResult
const dockIndexOf = dockIndexOfRaw as (tabs: TabList, kind: string, address: string) => number
const dockNeighbor = dockNeighborRaw as (tabs: TabList, id: string, step: number) => string
const dockOpen = dockOpenRaw as (tabs: TabList, tab: DockTab) => TabList
const dockReplace = dockReplaceRaw as (tabs: TabList, id: string, tab: DockTab) => TabList
const guideShowsDesc = guideShowsDescRaw as (count: number) => boolean

/** 各页类型的默认标题（旧页 `DOCK_KINDS` 的 `kindTitle`；这里只收 task-8 的几种）。 */
export const DOCK_KIND_TITLES: Record<DockKind, string> = {
  files: '工作区文件',
  preview: '文本预览',
  git: '变更',
  diff: '改动',
  guide: '开始',
}

/** 页类型标签的标题（资源标签用路径末段，页类型标签用类型标题）。 */
export function tabTitleOf(kind: DockKind, address: string): string {
  if (address !== '') {
    const cut = address.lastIndexOf('/')
    return cut >= 0 ? address.slice(cut + 1) : address
  }
  return DOCK_KIND_TITLES[kind]
}

export function makeTab(id: string, kind: DockKind, address = ''): DockTab {
  return { id, kind, address, title: tabTitleOf(kind, address) }
}

/** 同类型的标签：页类型只比类型，资源比类型 + 地址（`core/dock.ts` 的规则①/②）。 */
export function tabAt(tabs: readonly DockTab[], kind: DockKind, address: string): DockTab | null {
  const at = dockIndexOf(tabs as TabList, kind, address)
  const found = at >= 0 ? tabs[at] : undefined
  return found ?? null
}

/**
 * 开一枚标签：已开（同类型 / 同地址）就**复用**它（调用方只需聚焦），否则用 `nextId()` 造新 id
 * 再追加。返回的 `tab` 永远是「该聚焦的那一枚」。
 */
export function openTab(
  tabs: readonly DockTab[],
  kind: DockKind,
  address: string,
  nextId: () => string,
): OpenResult {
  const existing = tabAt(tabs, kind, address)
  if (existing !== null) return { tabs: tabs as TabList, tab: existing }
  const tab = makeTab(nextId(), kind, address)
  return { tabs: dockOpen(tabs as TabList, tab), tab }
}

/** 关一枚：关掉当前标签则聚焦右邻/左邻；表空 ⇒ 整栏收起（旧页同一条规则）。 */
export function closeTab(tabs: readonly DockTab[], cur: string, id: string): CloseResult {
  return dockClose(tabs as TabList, id, cur)
}

/** 键盘在标签之间走：到头上绕回另一头。 */
export function neighborTab(tabs: readonly DockTab[], id: string, step: number): string {
  return dockNeighbor(tabs as TabList, id, step)
}

/** 引导页单独留着时不可关（它是这栏的兜底页）。 */
export function canCloseTab(tabs: readonly DockTab[], id: string): boolean {
  return dockCanClose(tabs as TabList, id)
}

/**
 * ＋菜单的页类型（旧页 `renderDockMenu`：注册表里 `page=true` 的全部类型 = 文件 / 终端 / 变更 / 开始）。
 * 终端不在 task-8 范围，所以这里只摆文件 / 变更 / 开始；菜单项的顺序与旧页一致（引导殿后）。
 */
export const DOCK_MENU_KINDS: readonly DockKind[] = ['files', 'git', 'guide']

/** 引导页的一枚入口（旧页 `dockGuideEntries`：注册表里 page=true、有描述、且不是引导自己）。 */
export interface GuideEntry {
  kind: DockKind
  title: string
  desc: string
}

export const GUIDE_ENTRIES: readonly GuideEntry[] = [
  { kind: 'files', title: DOCK_KIND_TITLES.files, desc: '浏览会话工作区的文件' },
  { kind: 'git', title: DOCK_KIND_TITLES.git, desc: '看这个工作区的 git 变更' },
]

/** 至多四条带描述（dsh `GuideBody` 的 `MAX_DESCRIBED_ENTRIES = 4`）。 */
export function guideEntriesDescribed(): boolean {
  return guideShowsDesc(GUIDE_ENTRIES.length)
}

/** 空栏展开时的兜底页（旧页 `seedDock`）。 */
export function seedGuideTab(nextId: () => string): DockTab {
  return makeTab(nextId(), GUIDE_KIND as DockKind, '')
}

/** 引导页那道门：新页**占引导那一格**（`dockReplace` 的 replaceTab 语义）。 */
export function replaceGuideTab(tabs: readonly DockTab[], guideId: string, tab: DockTab): DockTab[] {
  return dockReplace(tabs as TabList, guideId, tab)
}

/**
 * 右栏文件页头上那个工作区名（旧页 `workspaceName()`：取工作区分组名的最后一段）。
 * 分组列表还没到时退回活动根的末段；都没有就是空串（不编造名字）。
 */
export function workspaceLabel(groups: readonly SessionGroup[] | undefined, activeRoot: string | null): string {
  if (groups !== undefined) {
    for (const group of groups) {
      if (group.active === true) return group.name
    }
  }
  if (activeRoot === null || activeRoot === '') return ''
  const parts = activeRoot.split('/').filter((part) => part !== '')
  return parts[parts.length - 1] ?? ''
}
