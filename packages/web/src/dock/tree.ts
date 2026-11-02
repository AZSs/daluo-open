/**
 * 文件树的**呈现侧纯逻辑**：懒展开的目录状态、条目排序、可见行扁平化、空/截断/错误的说明行。
 *
 * 旧页（`page.js:7039-7240`）是「DOM 即状态」：每层目录一个 `.fchildren` 容器、展开态靠
 * `data-open`、重取时按容器重建。React 版把状态收成 `DirMap`（按目录路径索引），可见行由
 * `flattenTree` 一次算出——渲染层只画数组，树的一切规则都能直接单测。
 *
 * 三条呈现纪律沿用旧页：①**目录在前只是呈现排序**（服务端只保证稳定的名字序）；②加载中 /
 * 空目录 / 截断 / 读不到都**说出来**（不装成看全了）；③展开态与已载条目在**切标签后保留**
 * （状态挂在 FilesPane 上，不随重渲染丢）。
 */
import type { DockDirEntry, DockDirListing } from './types.ts'

/** 一个目录的懒加载状态（`dirs['']` 是工作区根）。 */
export interface DirState {
  entries: readonly DockDirEntry[]
  expanded: boolean
  /** 成功载入过一次（已载入的目录再展开**不重取**——旧页同款）。 */
  loaded: boolean
  loading: boolean
  /** 已格式化的错误文案（含服务端 code）；null = 没出错。 */
  error: string | null
  truncated: boolean
}

export type DirMap = Readonly<Record<string, DirState>>

export interface NormalizedListing {
  entries: readonly DockDirEntry[]
  truncated: boolean
}

/** 说明行的语义档：普通说明 / 服务端错误（后者用 `.ferr` 的红）。 */
export interface TreeNodeNote {
  tone: 'note' | 'error'
  text: string
}

const EMPTY_DIR: DirState = {
  entries: [],
  expanded: false,
  loaded: false,
  loading: false,
  error: null,
  truncated: false,
}

/** 目录路径拼接（根为 `''`，不产生前导斜杠）。 */
export function joinPath(dir: string, name: string): string {
  return dir === '' ? name : `${dir}/${name}`
}

/** 目录在前、其余按名字序（与旧页 `entries.sort` 同一个比较器，不引 locale 差异）。 */
export function sortEntries(entries: readonly DockDirEntry[]): DockDirEntry[] {
  return [...entries].sort((a, b) => {
    const aDir = a.type === 'directory'
    const bDir = b.type === 'directory'
    if (aDir !== bDir) return aDir ? -1 : 1
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  })
}

/** `/files` 的响应 → 可直接画的状态（坏形状一律当空目录，不把 undefined 画出来）。 */
export function normalizeListing(raw: DockDirListing | null | undefined): NormalizedListing {
  const list = raw?.entries
  const entries: DockDirEntry[] = []
  if (Array.isArray(list)) {
    for (const item of list) {
      if (typeof item?.name !== 'string') continue
      const type = item.type === 'directory' || item.type === 'file' ? item.type : 'other'
      entries.push(typeof item.size === 'number' ? { name: item.name, type, size: item.size } : { name: item.name, type })
    }
  }
  return { entries: sortEntries(entries), truncated: raw?.truncated === true }
}

function replaceDir(dirs: DirMap, path: string, state: DirState): DirMap {
  return { ...dirs, [path]: state }
}

/** 展开一个目录（不改变已载条目；要载入由调用方随后 `dirsLoadStart`）。 */
export function dirsExpand(dirs: DirMap, path: string): DirMap {
  const prev = dirs[path] ?? EMPTY_DIR
  return replaceDir(dirs, path, { ...prev, expanded: true })
}

export function dirsCollapse(dirs: DirMap, path: string): DirMap {
  const prev = dirs[path]
  if (prev === undefined) return dirs
  return replaceDir(dirs, path, { ...prev, expanded: false })
}

/**
 * 开始载入某层：保留已载条目（重取时先显示旧的，失败才清空）。
 * **不动展开态**：展开/收起是用户动作（点击先 `dirsExpand`），应答晚到时不能把用户刚收起的那层又撑开。
 */
export function dirsLoadStart(dirs: DirMap, path: string): DirMap {
  const prev = dirs[path] ?? EMPTY_DIR
  return replaceDir(dirs, path, { ...prev, loading: true, error: null })
}

export function dirsLoaded(dirs: DirMap, path: string, listing: NormalizedListing): DirMap {
  const prev = dirs[path] ?? EMPTY_DIR
  return replaceDir(dirs, path, {
    ...prev,
    entries: listing.entries,
    loaded: true,
    loading: false,
    error: null,
    truncated: listing.truncated,
  })
}

/** 载入失败：条目清掉、保留展开（让错误说明停在用户点开的那一格）。 */
export function dirsFailed(dirs: DirMap, path: string, error: string): DirMap {
  const prev = dirs[path] ?? EMPTY_DIR
  return replaceDir(dirs, path, {
    ...prev,
    entries: [],
    loaded: false,
    loading: false,
    error,
    truncated: false,
  })
}

/** 一行条目（文件 / 目录 / 其它）。 */
export interface TreeEntryRow {
  kind: 'entry'
  path: string
  name: string
  type: 'file' | 'directory' | 'other'
  depth: number
  size?: number
  /** 只有目录用：这一刻是否展开（画 `▸/▾` 与 `data-open`）。 */
  expanded: boolean
}

/** 一条说明行（读取中 / 空目录 / 截断 / 读不到）。 */
export interface TreeNoteRow {
  kind: 'note'
  tone: 'note' | 'error'
  text: string
  depth: number
}

export type TreeRow = TreeEntryRow | TreeNoteRow

/**
 * 把 `DirMap` 扁平化成按显示顺序排列的行：DFS，只下钻已展开的目录。
 * 说明行紧跟在它说明的那一格后面：读取中/错误在目录行之后（子项之前），空目录/截断在子项之后
 * ——与旧页嵌套容器的视觉位置一致。
 */
export function flattenTree(dirs: DirMap): TreeRow[] {
  const rows: TreeRow[] = []

  const visit = (parent: string, depth: number): void => {
    const dir = dirs[parent]
    if (dir === undefined) return
    for (const entry of dir.entries) {
      const path = joinPath(parent, entry.name)
      if (entry.type !== 'directory') {
        rows.push(
          entry.size === undefined
            ? { kind: 'entry', path, name: entry.name, type: entry.type, depth, expanded: false }
            : { kind: 'entry', path, name: entry.name, type: entry.type, depth, size: entry.size, expanded: false },
        )
        continue
      }
      const child = dirs[path]
      const expanded = child?.expanded === true
      rows.push({ kind: 'entry', path, name: entry.name, type: 'directory', depth, expanded })
      if (!expanded || child === undefined) continue
      if (child.loading) {
        rows.push({ kind: 'note', tone: 'note', text: '读取中…', depth: depth + 1 })
        continue
      }
      if (child.error !== null) {
        rows.push({ kind: 'note', tone: 'error', text: child.error, depth: depth + 1 })
        continue
      }
      if (child.loaded && child.entries.length === 0) {
        rows.push({ kind: 'note', tone: 'note', text: '（空目录）', depth: depth + 1 })
        continue
      }
      visit(path, depth + 1)
      if (child.loaded && child.truncated) {
        rows.push({ kind: 'note', tone: 'note', text: truncatedNote(child.entries.length), depth: depth + 1 })
      }
    }
  }

  visit('', 0)
  return rows
}

/** 根目录的说明行（行首）：还没载入/正在载 / 空目录 / 读不到。 */
export function rootNote(dirs: DirMap): TreeNodeNote | null {
  const root = dirs['']
  if (root === undefined || root.loading) return { tone: 'note', text: '读取中…' }
  if (root.error !== null) return { tone: 'error', text: root.error }
  if (root.loaded && root.entries.length === 0) return { tone: 'note', text: '（空目录）' }
  return null
}

/**
 * 当前**可见**的已展开目录（含恒在的根 `''`）——变更订阅要重取的层（旧页 `展开目录们`，
 * `page.js:7258-7263`：`''` + 所有 `data-open="1"` 的目录行）。
 *
 * 「可见」是关键：父层收起了，子层的 `expanded` 还留着（旧页也留着 `data-open`），但它这时
 * 不在 DOM 里、也不该为一条变更付一次 `/files`。只沿**展开**的链往下走，顺序与 `flattenTree` 一致。
 */
export function expandedDirs(dirs: DirMap): string[] {
  const out: string[] = ['']
  const visit = (parent: string): void => {
    const dir = dirs[parent]
    if (dir === undefined) return
    for (const entry of dir.entries) {
      if (entry.type !== 'directory') continue
      const path = joinPath(parent, entry.name)
      if (dirs[path]?.expanded !== true) continue
      out.push(path)
      visit(path)
    }
  }
  visit('')
  return out
}

/** 根目录条目被截断的说明（放在所有行之后，与旧页的顺序一致）。 */
export function rootTruncatedNote(dirs: DirMap): string | null {
  const root = dirs['']
  if (root === undefined || !root.loaded || !root.truncated) return null
  return truncatedNote(root.entries.length)
}

function truncatedNote(count: number): string {
  return `（条目已截断：服务端只回了前 ${count} 个）`
}

/** 树行缩进：旧页 `paddingLeft = 10 + depth * 18` px。 */
export function treeIndent(depth: number): string {
  return `${10 + depth * 18}px`
}
