/**
 * 侧栏视图选项（模块 21）：分组方式 / 排序方式 / 筛选会话 —— 纯函数 + localStorage 偏好。
 *
 * 只做**呈现**（不改会话列表接口、不另存真相）：输入永远是 `GET /sessions?grouped=1` 的 groups，
 * 输出给 Sidebar 的 sections / archivedRows。用户偏好（分组/排序/筛选）是 UI 偏好，存 localStorage；
 * 手工顺序仍由服务端 `ui.sessionOrder` 决定（manual = 服务端给的顺序原样用）。
 */
import type { SessionGroupInfo, SessionRow } from './api.ts'

export type 分组方式 = 'workspace' | 'tree' | 'flat'
export type 排序方式 = 'manual' | 'recent'
export type 筛选方式 = 'active' | 'all' | 'archived'

export interface 视图偏好 {
  readonly grouping: 分组方式
  readonly sorting: 排序方式
  readonly filter: 筛选方式
}

export const 默认偏好: 视图偏好 = { grouping: 'workspace', sorting: 'recent', filter: 'all' }

const 偏好键 = 'daluo.sidebar.view'
const 分组们: readonly 分组方式[] = ['workspace', 'tree', 'flat']
const 排序们: readonly 排序方式[] = ['manual', 'recent']
const 筛选们: readonly 筛选方式[] = ['active', 'all', 'archived']

/** 读偏好：坏值/旧版本一律回落缺省（不因 localStorage 坏了让侧栏打不开）。 */
export function 读偏好(storage?: Pick<Storage, 'getItem'>): 视图偏好 {
  try {
    const raw = storage?.getItem(偏好键)
    if (raw === undefined || raw === null) return 默认偏好
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return 默认偏好
    const record = parsed as Record<string, unknown>
    return {
      grouping: 分组们.includes(record.grouping as 分组方式) ? (record.grouping as 分组方式) : 默认偏好.grouping,
      sorting: 排序们.includes(record.sorting as 排序方式) ? (record.sorting as 排序方式) : 默认偏好.sorting,
      filter: 筛选们.includes(record.filter as 筛选方式) ? (record.filter as 筛选方式) : 默认偏好.filter,
    }
  } catch {
    return 默认偏好
  }
}

export function 存偏好(偏好: 视图偏好, storage?: Pick<Storage, 'setItem'>): void {
  try {
    storage?.setItem(偏好键, JSON.stringify(偏好))
  } catch {
    // 存不上不影响本次使用（隐私模式/配额满）：只是下次打开回到缺省。
  }
}

export interface 视图行 {
  readonly row: SessionRow
  readonly group: SessionGroupInfo
}

export interface 视图分组 {
  /** 稳定 key（折叠状态用它）。 */
  readonly key: string
  readonly title: string
  readonly depth: number
  /** 目录完整路径（悬停 title / 树节点 title）。 */
  readonly root: string
  readonly active: boolean
  readonly rows: readonly 视图行[]
}

export interface 视图模型 {
  readonly sections: readonly 视图分组[]
  readonly archivedRows: readonly 视图行[]
  /** 当前筛选下主列表的行数（空态判据）。 */
  readonly total: number
}

const 命中 = (row: SessionRow, needle: string): boolean => needle === '' || (row.title ?? row.name).toLowerCase().includes(needle)

const 最近 = (rows: readonly 视图行[]): number => rows.reduce((max, item) => Math.max(max, item.row.lastActiveMs), 0)

function 排序行(rows: 视图行[], sorting: 排序方式): 视图行[] {
  if (sorting === 'manual') return rows
  return [...rows].sort((a, b) => b.row.lastActiveMs - a.row.lastActiveMs)
}

function 父目录(root: string): string {
  const index = root.lastIndexOf('/')
  return index > 0 ? root.slice(0, index) : '/'
}

/** 把 groups 整理成页面要画的分组（含空分组过滤、排序、查询过滤、归档三态）。 */
export function 整理会话(groups: readonly SessionGroupInfo[], 偏好: 视图偏好, query = ''): 视图模型 {
  const needle = query.trim().toLowerCase()
  const activeRows: 视图行[] = []
  const archivedRows: 视图行[] = []
  for (const group of groups) {
    for (const row of group.sessions) {
      if (!命中(row, needle)) continue
      if (row.archived) archivedRows.push({ row, group })
      else activeRows.push({ row, group })
    }
  }

  if (偏好.filter === 'archived') {
    const rows = 排序行(archivedRows, 偏好.sorting)
    return { sections: [], archivedRows: rows, total: 0 }
  }
  if (偏好.filter === 'active' && archivedRows.length > 0) {
    // 隐藏已归档：底部归档区也不画
    return { sections: 整理主列表(groups, 偏好, needle), archivedRows: [], total: 数行(整理主列表(groups, 偏好, needle)) }
  }
  const sections = 整理主列表(groups, 偏好, needle)
  return { sections, archivedRows: 偏好.sorting === 'manual' ? archivedRows : 排序行(archivedRows, 偏好.sorting), total: 数行(sections) }
}

function 数行(sections: readonly 视图分组[]): number {
  return sections.reduce((sum, section) => sum + section.rows.length, 0)
}

function 整理主列表(groups: readonly SessionGroupInfo[], 偏好: 视图偏好, needle: string): 视图分组[] {
  const rowsOf = (group: SessionGroupInfo): 视图行[] => 排序行(
    group.sessions.filter((row) => !row.archived && 命中(row, needle)).map((row) => ({ row, group })),
    偏好.sorting,
  )

  if (偏好.grouping === 'flat') {
    const rows: 视图行[] = []
    for (const group of groups) rows.push(...rowsOf(group))
    const sorted = 偏好.sorting === 'manual' ? rows : 排序行(rows, 偏好.sorting)
    return sorted.length === 0 ? [] : [{ key: 'flat', title: '全部会话', depth: 0, root: '', active: false, rows: sorted }]
  }

  if (偏好.grouping === 'tree') {
    // 两级树：父目录（不可点）→ 工作区分组（带会话行）。同父目录的工作区归到一个父节点下。
    const byParent = new Map<string, 视图分组[]>()
    for (const group of groups) {
      const rows = rowsOf(group)
      if (rows.length === 0) continue
      const parent = 父目录(group.root)
      const child: 视图分组 = { key: group.root, title: group.name, depth: 1, root: group.root, active: group.active, rows }
      byParent.set(parent, [...(byParent.get(parent) ?? []), child])
    }
    const parents = [...byParent.keys()]
    if (偏好.sorting === 'recent') {
      parents.sort((a, b) => 最近(byParent.get(b)!.flatMap((child) => child.rows)) - 最近(byParent.get(a)!.flatMap((child) => child.rows)))
    }
    const sections: 视图分组[] = []
    for (const parent of parents) {
      const children = byParent.get(parent)!
      if (偏好.sorting === 'recent') children.sort((a, b) => 最近(b.rows) - 最近(a.rows))
      sections.push({ key: `tree:${parent}`, title: parent.split('/').filter(Boolean).at(-1) ?? parent, depth: 0, root: parent, active: false, rows: [] })
      sections.push(...children)
    }
    return sections
  }

  const sections: 视图分组[] = []
  for (const group of groups) {
    const rows = rowsOf(group)
    if (rows.length === 0) continue
    sections.push({ key: group.root, title: group.name, depth: 0, root: group.root, active: group.active, rows })
  }
  if (偏好.sorting === 'recent') sections.sort((a, b) => 最近(b.rows) - 最近(a.rows))
  return sections
}
