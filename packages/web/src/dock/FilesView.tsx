/**
 * 文件树 / 搜索结果的**纯呈现组件**（只画数据，不取数）：把 `tree.ts` 算出的行与 `search.ts`
 * 算出的行变成旧页同样的 DOM（`.frow` / `.fsrow` / `.fcaret` / `.fficon` / `.fname` / `.fsize` /
 * `.fspath` / `.fnote` / `.ferr`），class 与旧 `page.js` 逐字一致。
 *
 * 组件本身不碰 fetch / localStorage / 定时器：这些都在 `FilesPane`（有状态容器）里，
 * 于是这张 DOM 可以直接 `renderToStaticMarkup` 判。
 */
import { Fragment, type ReactElement } from 'react'

import { FileIcon } from './FileIcon.tsx'
import { humanSize } from './preview.ts'
import type { SearchRow } from './search.ts'
import { treeIndent, type TreeRow } from './tree.ts'

/** 文件树的行（含目录说明行）。目录行点击 = 展开/收起；文件行点击 = 开预览。 */
export function TreeRows({
  rows,
  selected,
  onToggle,
  onOpen,
}: {
  rows: readonly TreeRow[]
  selected: string
  onToggle: (path: string) => void
  onOpen: (path: string) => void
}): ReactElement {
  return (
    <Fragment>
      {rows.map((row) => {
        if (row.kind === 'note') {
          return (
            <div key={`note:${row.depth}:${row.text}`} className={row.tone === 'error' ? 'ferr' : 'fnote'}>
              {row.text}
            </div>
          )
        }
        if (row.type === 'directory') {
          return (
            <div
              key={row.path}
              className="frow dir"
              style={{ paddingLeft: treeIndent(row.depth) }}
              data-path={row.path}
              data-open={row.expanded ? '1' : undefined}
              onClick={() => onToggle(row.path)}
            >
              <span className="fcaret">{row.expanded ? '▾' : '▸'}</span>
              <span className="fficon">
                <FileIcon name={row.name} isDir />
              </span>
              <span className="fname">{row.name}/</span>
            </div>
          )
        }
        if (row.type === 'file') {
          return (
            <div
              key={row.path}
              className={selected === row.path ? 'frow sel' : 'frow'}
              style={{ paddingLeft: treeIndent(row.depth) }}
              data-path={row.path}
              onClick={() => onOpen(row.path)}
            >
              <span className="fficon">
                <FileIcon name={row.name} />
              </span>
              <span className="fname">{row.name}</span>
              {row.size === undefined ? null : <span className="fsize">{humanSize(row.size)}</span>}
            </div>
          )
        }
        return (
          <div key={row.path} className="frow other" style={{ paddingLeft: treeIndent(row.depth) }}>
            <span className="fficon">
              <FileIcon name={row.name} />
            </span>
            <span className="fname">{row.name}</span>
          </div>
        )
      })}
    </Fragment>
  )
}

/** 搜索结果的行：点目录 = 下钻（把查询换成该目录前缀），点文件 = 开预览。 */
export function SearchRows({
  rows,
  selected,
  onDrill,
  onOpen,
}: {
  rows: readonly SearchRow[]
  selected: string
  onDrill: (drill: string) => void
  onOpen: (path: string) => void
}): ReactElement {
  return (
    <Fragment>
      {rows.map((row) => (
        <div
          key={row.path}
          className={selected === row.path ? 'fsrow sel' : 'fsrow'}
          title={row.path}
          onClick={() => {
            if (row.isDir) onDrill(row.drill)
            else onOpen(row.path)
          }}
        >
          <span className="fficon">
            <FileIcon name={row.name} isDir={row.isDir} />
          </span>
          <span className="fname">{row.name}</span>
          {row.dirPrefix === '' ? null : <span className="fspath">{row.dirPrefix}</span>}
        </div>
      ))}
    </Fragment>
  )
}
