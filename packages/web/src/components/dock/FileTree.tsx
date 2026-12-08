import { useCallback, useEffect, useRef, useState } from 'react'

import { listDir, type DirListing } from '../../api.ts'
import { 文件类型 } from '../../dock.ts'
import { Icon, type 图标名 } from '../../icons.tsx'

export const joinPath = (base: string, name: string): string => (base === '' ? name : `${base}/${name}`)

/**
 * 树上**不显示**的目录：依赖/版本库/构建产物（按名字）+ 所有点开头目录。
 * 理由与「筛选不进去」同一条：用户找的是源码；把 node_modules 铺在树第一屏只会把信号埋掉。
 * 点**文件**（`.gitignore` / `.env.example`）仍然显示——它们常是要看的内容。
 */
export const 不显示目录 = (name: string): boolean => name.startsWith('.') || SKIP_DIRS.has(name)

/** 筛选遍历时不进的目录：它们是「工具产物/依赖」，进去只会把预算烧光，且用户找的是源码。 */
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'target', 'venv', '.venv', '__pycache__', '.next', '.cache', '.turbo'])

interface FileTreeProps {
  readonly selected: string | null
  readonly onSelect: (path: string) => void
  /** git 里改过的文件（树上打 M/A/D 标记；`?` = 未跟踪）。 */
  readonly changed: ReadonlyMap<string, string>
  /** 搜索框在树上方（FilesTab 拥有输入状态，这里只吃 q）。 */
  readonly q: string
  /** 刷新信号：变了就清空缓存重读根目录（外部点「刷新」时用）。 */
  readonly refreshKey: number
  /** 右键文件：把路径和坐标交给上层弹菜单（P1）。 */
  readonly onMenu?: (path: string, x: number, y: number) => void
}

function FileIcon({ path }: { readonly path: string }) {
  const type = 文件类型(path)
  if (type === 'image') {
    return (
      <svg className="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <circle cx="9" cy="10" r="1.6" />
        <path d="m4 18 5-4 4 3 3-2 4 3" />
      </svg>
    )
  }
  if (type === 'markdown') {
    return (
      <svg className="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <rect x="3" y="5" width="18" height="14" rx="2" />
        <path d="M7 15V9l2.5 3L12 9v6M16 9v6M14.5 13.5 16 15l1.5-1.5" />
      </svg>
    )
  }
  return (
    <svg className="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
    </svg>
  )
}

/** 文件树：懒加载目录、筛选时**有界**遍历（最多 300 个目录）、git 状态标记。 */
export function FileTree({ selected, onSelect, changed, q, refreshKey, onMenu }: FileTreeProps) {
  const [dirs, setDirs] = useState<Readonly<Record<string, DirListing | undefined>>>({})
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(['']))
  const [error, setError] = useState<string | null>(null)
  const [walk, setWalk] = useState<{ state: 'idle' | 'walking' | 'done' | 'capped'; dirs: number }>({ state: 'idle', dirs: 0 })
  const dirsRef = useRef<Readonly<Record<string, DirListing | undefined>>>({})

  dirsRef.current = dirs

  const loadDir = useCallback(async (path: string): Promise<void> => {
    try {
      const listing = await listDir(path)
      setDirs((current) => ({ ...current, [path]: listing }))
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    if (dirs[''] !== undefined) return
    void loadDir('')
  }, [dirs, loadDir])

  useEffect(() => {
    if (refreshKey === 0) return
    setDirs({})
    setExpanded(new Set(['']))
    void loadDir('')
  }, [refreshKey, loadDir])

  // 筛选时把树有界读进来：否则只能命中「已经展开过」的目录
  useEffect(() => {
    if (q === '') {
      setWalk({ state: 'idle', dirs: 0 })
      return
    }
    let cancelled = false
    const run = async (): Promise<void> => {
      setWalk({ state: 'walking', dirs: 0 })
      const seen = new Set<string>()
      const queue = ['']
      let count = 0
      while (queue.length > 0 && count < 300 && !cancelled) {
        const dir = queue.shift() as string
        if (seen.has(dir)) continue
        seen.add(dir)
        count += 1
        let listing = dirsRef.current[dir]
        if (listing === undefined) {
          try {
            listing = await listDir(dir)
          } catch {
            continue
          }
          if (cancelled) return
          setDirs((current) => ({ ...current, [dir]: listing }))
        }
        for (const entry of listing.entries) {
          if (entry.type === 'directory' && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) {
            queue.push(joinPath(dir, entry.name))
          }
        }
      }
      if (!cancelled) setWalk({ state: queue.length > 0 ? 'capped' : 'done', dirs: count })
    }
    const timer = setTimeout(() => { void run() }, 180)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [q])

  const toggleDir = (path: string): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
    if (dirs[path] === undefined) void loadDir(path)
  }

  const fileMatches = (path: string): boolean => q === '' || path.toLowerCase().includes(q)
  const dirMatches = (path: string): boolean => {
    if (q === '') return true
    const listing = dirs[path]
    if (listing === undefined) return false
    return listing.entries.some((entry) => {
      const child = joinPath(path, entry.name)
      return entry.type === 'directory' ? dirMatches(child) : fileMatches(child)
    })
  }

  const renderDir = (path: string, depth: number): React.ReactNode => {
    const listing = dirs[path]
    if (listing === undefined) {
      return expanded.has(path) ? (
        <div key={`loading-${path}`} className="tree-hint" style={{ paddingLeft: `${String(8 + depth * 16)}px` }}>读取中…</div>
      ) : null
    }
    const rows: React.ReactNode[] = []
    for (const entry of listing.entries) {
      const child = joinPath(path, entry.name)
      const pad = 8 + depth * 16
      if (entry.type === 'directory') {
        if (不显示目录(entry.name)) continue
        if (!dirMatches(child)) continue
        const open = expanded.has(child) || q !== ''
        rows.push(
          <div className="tree-item dir" key={child} style={{ paddingLeft: `${String(pad)}px` }} onClick={() => { toggleDir(child) }} title={child}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ transform: open ? 'none' : 'rotate(-90deg)', flex: '0 0 auto' }}>
              <path d="m6 9 6 6 6-6" />
            </svg>
            <svg className="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            </svg>
            <span className="nm">{entry.name}</span>
          </div>,
        )
        if (open) rows.push(renderDir(child, depth + 1))
      } else if (entry.type === 'file' && fileMatches(child)) {
        const tag = changed.get(child)
        rows.push(
          <div
            className={selected === child ? 'tree-item sel' : 'tree-item'}
            key={child}
            style={{ paddingLeft: `${String(pad)}px` }}
            onClick={() => { onSelect(child) }}
            onContextMenu={(event) => {
              event.preventDefault()
              onMenu?.(child, event.clientX, event.clientY)
            }}
            title={child}
          >
            <FileIcon path={child} />
            <span className="nm">{entry.name}</span>
            {tag === undefined ? null : <span className={`tag ${tag}`}>{tag}</span>}
          </div>,
        )
      }
    }
    return <div key={`dir-${path}`}>{rows}</div>
  }

  return (
    <>
      {error === null ? null : <div className="dock-empty">目录读不到：{error}</div>}
      {q !== '' ? (
        <div className="tree-hint">
          {walk.state === 'walking' ? '搜索中…' : walk.state === 'capped' ? '已搜 300 个目录（到上限，可先展开目录再筛）' : `已搜 ${String(walk.dirs)} 个目录`}
        </div>
      ) : null}
      <div className="tree">{renderDir('', 0)}</div>
    </>
  )
}
