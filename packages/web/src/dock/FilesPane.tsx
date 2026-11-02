/**
 * 文件页（旧页 `makeFilesPage` / `tpl-files`，`spec/web-files.md` 呈现侧）：
 * **逐层懒展开**（不预取整树）+ 全量按名搜索 + 「错误/截断都如实说」。
 *
 * 只有这一个容器持有状态：目录的展开/载入状态（`DirMap`）、搜索框、正在搜索的结果、选中行。
 * 搜索有 150ms 去抖（旧页 `scheduleFileSearch`），并用递增序号丢弃迟到的旧响应
 * （旧页 `fileSeq`：迟到结果不覆盖新状态）。空词回树时树**不被销毁**——两个容器是兄弟，
 * 展开态与已载条目都还在（旧页同款）。
 */
import { Fragment, useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactElement } from 'react'

import { getJson } from '../lib/api.ts'

import { failureText } from './errors.ts'
import { SearchRows, TreeRows } from './FilesView.tsx'
import { browseRows, candidateRows, searchModeOf, splitBrowseQuery, type SearchRow } from './search.ts'
import {
  dirsCollapse,
  dirsExpand,
  dirsFailed,
  dirsLoaded,
  dirsLoadStart,
  flattenTree,
  normalizeListing,
  rootNote,
  rootTruncatedNote,
  type DirMap,
} from './tree.ts'
import type { DockDirListing, DockRefList } from './types.ts'

interface SearchState {
  phase: 'idle' | 'loading' | 'rows' | 'error'
  rows: readonly SearchRow[]
  failure: string | null
  truncated: string | null
}

const IDLE_SEARCH: SearchState = { phase: 'idle', rows: [], failure: null, truncated: null }

export function FilesPane({
  rootName,
  onOpenPreview,
}: {
  rootName: string
  onOpenPreview: (path: string) => void
}): ReactElement {
  const [dirs, setDirs] = useState<DirMap>(() => dirsLoadStart({}, ''))
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [search, setSearch] = useState<SearchState>(IDLE_SEARCH)
  const seq = useRef(0)

  const loadDir = useCallback((path: string): void => {
    setDirs((current) => dirsLoadStart(current, path))
    getJson<DockDirListing>(`/files?path=${encodeURIComponent(path)}`)
      .then((raw) => {
        setDirs((current) => dirsLoaded(current, path, normalizeListing(raw)))
      })
      .catch((error: unknown) => {
        setDirs((current) => dirsFailed(current, path, failureText('读不到目录', error)))
      })
  }, [])

  useEffect(() => {
    loadDir('')
  }, [loadDir])

  const toggleDir = (path: string): void => {
    const dir = dirs[path]
    if (dir?.expanded === true) {
      setDirs((current) => dirsCollapse(current, path))
      return
    }
    setDirs((current) => dirsExpand(current, path))
    if (dir?.loaded !== true) loadDir(path)
  }

  const runSearch = useCallback(async (q: string, my: number): Promise<void> => {
    setSearch({ phase: 'loading', rows: [], failure: null, truncated: null })
    const browse = searchModeOf(q) === 'browse'
    try {
      if (browse) {
        const { dir, fragment } = splitBrowseQuery(q)
        const raw = await getJson<DockDirListing>(`/files?path=${encodeURIComponent(dir)}`)
        if (my !== seq.current) return
        const listing = normalizeListing(raw)
        setSearch({
          phase: 'rows',
          rows: browseRows(listing.entries, dir, fragment),
          failure: null,
          truncated: listing.truncated ? '条目已截断：目录太大' : null,
        })
      } else {
        const raw = await getJson<DockRefList>(`/refs?query=${encodeURIComponent(q)}`)
        if (my !== seq.current) return
        const candidates = Array.isArray(raw.candidates) ? raw.candidates : []
        setSearch({
          phase: 'rows',
          rows: candidateRows(candidates),
          failure: null,
          truncated: raw.truncated === true ? '扫描已截断：工作区太大，结果不全' : null,
        })
      }
    } catch (error) {
      if (my !== seq.current) return
      setSearch({
        phase: 'error',
        rows: [],
        failure: failureText(browse ? '列不了目录' : '搜不到', error),
        truncated: null,
      })
    }
  }, [])

  useEffect(() => {
    const q = query.trim()
    seq.current += 1
    if (q === '') {
      setSearch(IDLE_SEARCH)
      return undefined
    }
    const my = seq.current
    const timer = window.setTimeout(() => {
      void runSearch(q, my)
    }, 150)
    return () => {
      window.clearTimeout(timer)
    }
  }, [query, runSearch])

  const openFile = (path: string): void => {
    setSelected(path)
    onOpenPreview(path)
  }

  const searching = query.trim() !== ''
  const root = rootNote(dirs)
  const rootTruncated = rootTruncatedNote(dirs)

  return (
    <Fragment>
      <div className="fhead">
        <span className="ftitle">工作区文件</span>
        <input
          className="ffilter"
          type="search"
          placeholder="搜整个工作区：文件名（@ 引用同款引擎）"
          aria-label="按名字搜索整个工作区"
          value={query}
          onChange={(event: ChangeEvent<HTMLInputElement>) => setQuery(event.target.value)}
        />
        <span className="fnote froot">{rootName}</span>
      </div>
      <div className="ftree" hidden={searching}>
        {root === null ? null : root.tone === 'error' ? (
          <div className="ferr">{root.text}</div>
        ) : (
          <div className="fnote">{root.text}</div>
        )}
        <TreeRows rows={flattenTree(dirs)} selected={selected} onToggle={toggleDir} onOpen={openFile} />
        {rootTruncated === null ? null : <div className="fnote">{rootTruncated}</div>}
      </div>
      <div className="fsearch" hidden={!searching}>
        {search.phase === 'loading' ? <div className="fnote">搜索中…</div> : null}
        {search.phase === 'error' && search.failure !== null ? <div className="ferr">{search.failure}</div> : null}
        {search.phase === 'rows' && search.rows.length === 0 ? <div className="fnote">没有命中</div> : null}
        <SearchRows rows={search.rows} selected={selected} onDrill={(drill) => setQuery(drill)} onOpen={openFile} />
        {search.truncated === null ? null : <div className="fnote">{search.truncated}</div>}
      </div>
    </Fragment>
  )
}
