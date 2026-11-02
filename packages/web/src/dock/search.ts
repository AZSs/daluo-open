/**
 * 文件页的按名搜索（纯行拆解）：旧页 `page.js:6980-7060` 的两条通道——
 *
 * ① 查询**不含斜杠** ⇒ `GET /refs?query=`（与 `@` 引用同一引擎：BFS 扫盘 + 打分排序）；
 * ② 查询**含斜杠** ⇒ `GET /files?path=<前缀目录>` 单层列出 + 客户端片段过滤（旧 `browseDir`），
 *    点目录行把查询改成「目录/」继续下钻。
 *
 * 排序与高亮规则只有一处来源：`core/search.ts` 的 `searchRowOf`（候选 → 名字 / 目录前缀 /
 * 是否目录 / 下钻词；`dir` 就是行尾那段 dim 呈现）。另外浏览通道的「目录在前、名字序」
 * 复用旧页同一个比较器。**客户端不再重排 /refs 的结果**——那是服务端打分排序的事。
 */
import { searchRowOf } from '../core/search.ts'

import type { DockDirEntry, DockRefCandidate } from './types.ts'

type SearchRowCore = { name: string; dir: string; isDir: boolean; drill: string }
const rowOf = searchRowOf as (candidate: { path?: string; kind?: string }) => SearchRowCore

/** 一条搜索结果显示行。`dirPrefix` 是行尾 dim 呈现的目录前缀（旧页 `.fspath`）。 */
export interface SearchRow {
  /** 完整相对路径（点文件时开预览的地址、`title`）。 */
  path: string
  /** 行上显示的名字（目录已带尾斜杠，旧页同款）。 */
  name: string
  isDir: boolean
  dirPrefix: string
  /** 点目录行时替换查询的下钻词（文件为 ''）。 */
  drill: string
}

export type SearchMode = 'tree' | 'refs' | 'browse'

/** 查询 → 走哪条通道（空词回树、含斜杠走单层浏览、其余走 /refs）。 */
export function searchModeOf(query: string): SearchMode {
  const trimmed = query.trim()
  if (trimmed === '') return 'tree'
  return trimmed.lastIndexOf('/') >= 0 ? 'browse' : 'refs'
}

/** `a/b/c` → `{ dir: 'a/b', fragment: 'c' }`（旧 `browseDir(q.slice(0, slash), q.slice(slash + 1))`）。 */
export function splitBrowseQuery(query: string): { dir: string; fragment: string } {
  const slash = query.lastIndexOf('/')
  if (slash < 0) return { dir: '', fragment: query }
  return { dir: query.slice(0, slash), fragment: query.slice(slash + 1) }
}

/** `/refs` 候选 → 显示行（顺序**保持服务端给的**，不在客户端重排）。 */
export function candidateRows(candidates: readonly DockRefCandidate[]): SearchRow[] {
  const rows: SearchRow[] = []
  for (const candidate of candidates) {
    const path = String(candidate.path ?? '')
    const row = rowOf(candidate)
    rows.push({
      path,
      name: row.isDir ? `${row.name}/` : row.name,
      isDir: row.isDir,
      dirPrefix: row.dir,
      drill: row.drill,
    })
  }
  return rows
}

/**
 * 浏览通道：单层条目 → 显示行。片段过滤大小写不敏感（名字包含），目录在前、名字序
 * ——与树同一呈现排序（旧 `browseDir` 同款）。
 */
export function browseRows(entries: readonly DockDirEntry[], dir: string, fragment: string): SearchRow[] {
  const needle = fragment.toLowerCase()
  const matched = entries.filter(
    (entry) => needle === '' || String(entry.name).toLowerCase().indexOf(needle) >= 0,
  )
  const sorted = [...matched].sort((a, b) => {
    const aDir = a.type === 'directory'
    const bDir = b.type === 'directory'
    if (aDir !== bDir) return aDir ? -1 : 1
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  })
  return sorted.map((entry) => {
    const isDir = entry.type === 'directory'
    const path = dir === '' ? entry.name : `${dir}/${entry.name}`
    return {
      path,
      name: isDir ? `${entry.name}/` : entry.name,
      isDir,
      dirPrefix: dir === '' ? '' : `${dir}/`,
      drill: isDir ? `${path}/` : '',
    }
  })
}
