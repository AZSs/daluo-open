import { useCallback, useEffect, useRef, useState } from 'react'

import { stripAnsi } from '../term.ts'
import {
  closeTerminal,
  fetchGitDiff,
  fetchGitFacts,
  fetchTerminals,
  listDir,
  openTerminal,
  readTerminal,
  sendTerminal,
  type DirListing,
  type GitFacts,
  type TerminalInfo,
} from '../api.ts'

type DockTab = 'files' | 'term' | 'diff'

interface DockProps {
  readonly collapsed: boolean
  readonly onToggle: () => void
}

const tabs: readonly { id: DockTab; label: string }[] = [
  { id: 'files', label: '文件' },
  { id: 'term', label: '终端' },
  { id: 'diff', label: '改动' },
]

const joinPath = (base: string, name: string): string => (base === '' ? name : `${base}/${name}`)

/** 筛选遍历时不进的目录：它们是"工具产物/依赖"，进去只会把预算烧光，且用户找的是源码。 */
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'target', 'venv', '.venv', '__pycache__', '.next', '.cache', '.turbo'])

function TabIcon({ tab }: { readonly tab: DockTab }) {
  if (tab === 'files') {
    return (
      <svg className="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6" />
      </svg>
    )
  }
  if (tab === 'term') {
    return (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="m4 17 6-6-6-6" />
        <path d="M12 19h8" />
      </svg>
    )
  }
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M12 3v18" />
      <path d="M5 8h14" />
      <path d="M5 16h14" />
    </svg>
  )
}

/** 收起后的 44px rail：tab 图标常驻，点哪个就带哪个 tab 展开。 */
function Rail({ tab, onExpand }: { readonly tab: DockTab; readonly onExpand: (tab: DockTab) => void }) {
  return (
    <aside className="dock rail">
      {tabs.map((item) => (
        <button key={item.id} className={item.id === tab ? 'rbtn active' : 'rbtn'} title={item.label} onClick={() => { onExpand(item.id) }}>
          <TabIcon tab={item.id} />
        </button>
      ))}
      <span className="spacer" />
      <button className="rbtn" title="展开面板" onClick={() => { onExpand(tab) }}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M15 4v16" />
        </svg>
      </button>
    </aside>
  )
}

/** 右栏：文件树（真目录）/ 终端（真 PTY）/ 改动（真 git），收起后成 rail。 */
export function Dock({ collapsed, onToggle }: DockProps) {
  const [tab, setTab] = useState<DockTab>('files')

  const [dirs, setDirs] = useState<Readonly<Record<string, DirListing | undefined>>>({})
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(['']))
  const [selected, setSelected] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [filesError, setFilesError] = useState<string | null>(null)
  const [walk, setWalk] = useState<{ state: 'idle' | 'walking' | 'done' | 'capped'; dirs: number }>({ state: 'idle', dirs: 0 })
  const dirsRef = useRef<Readonly<Record<string, DirListing | undefined>>>({})
  const q = filter.trim().toLowerCase()

  const [facts, setFacts] = useState<GitFacts | null>(null)
  const [gitError, setGitError] = useState<string | null>(null)
  const [diffPath, setDiffPath] = useState<string | null>(null)
  const [diffText, setDiffText] = useState('')
  const [diffTruncated, setDiffTruncated] = useState(false)
  const [changeFilter, setChangeFilter] = useState('')
  const [diffExpanded, setDiffExpanded] = useState(false)

  const [terminals, setTerminals] = useState<readonly TerminalInfo[]>([])
  const [activeTerm, setActiveTerm] = useState<string | null>(null)
  const [termText, setTermText] = useState('')
  const [termInput, setTermInput] = useState('')
  const [termError, setTermError] = useState<string | null>(null)
  const terminalPane = useRef<HTMLPreElement>(null)

  const loadDir = useCallback(async (path: string): Promise<void> => {
    try {
      const listing = await listDir(path)
      setDirs((current) => ({ ...current, [path]: listing }))
      setFilesError(null)
    } catch (error) {
      setFilesError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  dirsRef.current = dirs

  useEffect(() => {
    if (tab !== 'files' || dirs[''] !== undefined) return
    void loadDir('')
  }, [tab, dirs, loadDir])

  /** 筛选时**有界地**把树读进来（最多 120 个目录，跳过依赖/构建目录）——否则筛选只能命中"已展开过"的目录。 */
  useEffect(() => {
    if (tab !== 'files' || q === '') {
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
    return () => { cancelled = true; clearTimeout(timer) }
  }, [q, tab, loadDir])

  useEffect(() => {
    if (tab !== 'diff') return
    void fetchGitFacts().then(setFacts, (error: unknown) => { setGitError(error instanceof Error ? error.message : String(error)) })
  }, [tab])

  const refreshTerminals = useCallback(async (): Promise<void> => {
    try {
      const result = await fetchTerminals()
      setTerminals(result.terminals)
      setTermError(null)
    } catch (error) {
      setTermError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    if (tab !== 'term') return
    void refreshTerminals()
  }, [tab, refreshTerminals])

  const loadTerminal = useCallback(async (id: string): Promise<void> => {
    try {
      const result = await readTerminal(id)
      setTermText(result.text)
    } catch (error) {
      setTermError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  useEffect(() => {
    if (tab !== 'term' || activeTerm === null) return
    void loadTerminal(activeTerm)
    const timer = setInterval(() => { void loadTerminal(activeTerm) }, 1200)
    return () => { clearInterval(timer) }
  }, [tab, activeTerm, loadTerminal])

  useEffect(() => {
    const el = terminalPane.current
    if (el !== null) el.scrollTop = el.scrollHeight
  }, [termText])

  const toggleDir = (path: string): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
    if (dirs[path] === undefined) void loadDir(path)
  }

  const openDiff = async (path: string): Promise<void> => {
    setDiffPath(path)
    setDiffText('')
    try {
      const result = await fetchGitDiff(path)
      setDiffText(result.diff)
      setDiffTruncated(result.truncated)
    } catch (error) {
      setGitError(error instanceof Error ? error.message : String(error))
    }
  }

  // 默认就展示 diff（用户定稿「希望默认展示 diff，但可以展开」）：进「改动」tab 自动选中第一个文件
  useEffect(() => {
    if (tab !== 'diff' || facts === null || facts.changed.length === 0 || diffPath !== null) return
    void openDiff(facts.changed[0]?.path ?? '')
  }, [tab, facts, diffPath])

  const startTerminal = async (): Promise<void> => {
    try {
      const opened = await openTerminal()
      await refreshTerminals()
      setActiveTerm(opened.id)
      setTermText(opened.motd)
    } catch (error) {
      setTermError(error instanceof Error ? error.message : String(error))
    }
  }

  const submitCommand = async (): Promise<void> => {
    if (activeTerm === null || termInput.trim() === '') return
    const text = termInput
    setTermInput('')
    try {
      await sendTerminal(activeTerm, text)
      await loadTerminal(activeTerm)
    } catch (error) {
      setTermError(error instanceof Error ? error.message : String(error))
    }
  }

  if (collapsed) {
    return <Rail tab={tab} onExpand={(next) => { setTab(next); onToggle() }} />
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
      return expanded.has(path) ? <div key={`loading-${path}`} className="tree-hint" style={{ paddingLeft: `${String(8 + depth * 16)}px` }}>读取中…</div> : null
    }
    const rows: React.ReactNode[] = []
    for (const entry of listing.entries) {
      const child = joinPath(path, entry.name)
      const pad = 8 + depth * 16
      if (entry.type === 'directory') {
        if (!dirMatches(child)) continue
        const open = expanded.has(child) || q !== ''
        rows.push(
          <div className="item dir" key={child} style={{ paddingLeft: `${String(pad)}px` }} onClick={() => { toggleDir(child) }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ transform: open ? 'none' : 'rotate(-90deg)' }}>
              <path d="m6 9 6 6 6-6" />
            </svg>
            <svg className="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7">
              <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            </svg>
            {entry.name}
          </div>,
        )
        if (open) rows.push(renderDir(child, depth + 1))
      } else if (entry.type === 'file' && fileMatches(child)) {
        rows.push(
          <div className={selected === child ? 'item sel' : 'item'} key={child} style={{ paddingLeft: `${String(pad)}px` }} onClick={() => { setSelected(child) }} title={child}>
            <TabIcon tab="files" />
            {entry.name}
          </div>,
        )
      }
    }
    return <div key={`dir-${path}`}>{rows}</div>
  }

  const changeLetter = (file: { index: string; worktree: string }): string => {
    const raw = file.worktree.trim() !== '' && file.worktree !== '?' ? file.worktree : file.index
    if (raw === '?' || raw === 'A') return 'A'
    if (raw === 'D') return 'D'
    if (raw === 'R' || raw === 'C') return 'R'
    if (raw !== '' && raw !== ' ') return 'M'
    return '?'
  }

  return (
    <aside className="dock">
      <div className="dock-tabs">
        {tabs.map((item) => (
          <button key={item.id} className={tab === item.id ? 'dock-tab active' : 'dock-tab'} onClick={() => { setTab(item.id) }}>
            {item.label}
          </button>
        ))}
        <span className="grow" />
        <button className="icon-btn" title="收起面板" aria-label="收起面板" onClick={onToggle}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M15 4v16" />
          </svg>
        </button>
      </div>

      {tab === 'files' ? (
        <div className="dock-body">
          <div className={q === '' ? 'dock-search' : 'dock-search searching'}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              value={filter}
              placeholder="筛选文件…"
              aria-label="筛选文件"
              onChange={(event) => { setFilter(event.target.value) }}
              onKeyDown={(event) => { if (event.key === 'Escape') setFilter('') }}
            />
            {q === '' ? <kbd>⌘P</kbd> : <button className="clear" title="清空 (Esc)" onClick={() => { setFilter('') }}>✕</button>}
          </div>
          {filesError === null ? null : <div className="dock-empty">目录读不到：{filesError}</div>}
          {q !== '' ? (
            <div className="tree-hint">
              {walk.state === 'walking' ? '搜索中…' : `${walk.state === 'capped' ? '已搜 300 个目录（到上限，可先展开目录再筛）' : `已搜 ${String(walk.dirs)} 个目录`}`}
            </div>
          ) : selected === null ? null : <div className="tree-hint">{selected}</div>}
          <div className="tree">{renderDir('', 0)}</div>
        </div>
      ) : null}

      {tab === 'term' ? (
        <div className="dock-body">
          <div className="mini-tabs">
            {terminals.map((item) => (
              <button key={item.id} className={item.id === activeTerm ? 'mini-tab active' : 'mini-tab'} onClick={() => { setActiveTerm(item.id) }}>
                {item.id} {item.status.kind === 'running' ? '●' : '✓'}
              </button>
            ))}
            <button className="mini-tab add" title="新建终端" onClick={() => { void startTerminal() }}>＋</button>
            {activeTerm === null ? null : (
              <button className="mini-tab close" title="关闭终端" onClick={() => {
                void closeTerminal(activeTerm).then(async () => { setActiveTerm(null); setTermText(''); await refreshTerminals() })
              }}>✕</button>
            )}
          </div>
          {termError === null ? null : <div className="dock-empty">{termError}</div>}
          {activeTerm === null ? (
            <div className="dock-empty">
              还没有终端。点 ＋ 新建一个（真 PTY，工作区根目录）。
            </div>
          ) : (
            <>
              <pre className="term-out" ref={terminalPane}>{stripAnsi(termText)}</pre>
              <div className="term-input">
                <span className="$">$</span>
                <input
                  value={termInput}
                  placeholder="输入命令，Enter 执行…"
                  aria-label="终端命令"
                  onChange={(event) => { setTermInput(event.target.value) }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      void submitCommand()
                    }
                  }}
                />
                <span className="g">⏎</span>
              </div>
            </>
          )}
        </div>
      ) : null}

      {tab === 'diff' ? (
        <div className="dock-body">
          {gitError === null ? null : <div className="dock-empty">{gitError}</div>}
          {facts === null ? (
            <div className="dock-empty">读取 git 状态…</div>
          ) : !facts.isRepo ? (
            <div className="dock-empty">这个工作区不是 git 仓库（或读不到 git）。</div>
          ) : facts.changed.length === 0 ? (
            <div className="dock-empty">
              <span className="big">◇</span>
              本轮还没有改动
              <br />
              编辑文件或跑工具后会出现在这里
            </div>
          ) : (
            <>
              <div className="changes-head">
                <span>{facts.branch ?? 'HEAD'}</span>
                <span className="sum">{facts.changed.length} 个文件</span>
              </div>
              <div className="dock-search" style={{ margin: '0 0 6px' }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.5-3.5" />
                </svg>
                <input
                  value={changeFilter}
                  placeholder="筛选改动文件…"
                  aria-label="筛选改动文件"
                  onChange={(event) => { setChangeFilter(event.target.value) }}
                  onKeyDown={(event) => { if (event.key === 'Escape') setChangeFilter('') }}
                />
                {changeFilter === '' ? null : <button className="clear" title="清空 (Esc)" onClick={() => { setChangeFilter('') }}>✕</button>}
              </div>
              {diffExpanded ? null : <div className="changes-list">
                {facts.changed
                  .filter((file) => changeFilter.trim() === '' || file.path.toLowerCase().includes(changeFilter.trim().toLowerCase()))
                  .map((file) => {
                    const letter = changeLetter(file)
                    return (
                      <div
                        key={file.path}
                        className={diffPath === file.path ? 'change sel' : 'change'}
                        title={file.path}
                        onClick={() => { void openDiff(file.path) }}
                      >
                        <span className={`st ${letter}`}>{letter}</span>
                        <span className="p" title={file.path}>{file.path}</span>
                      </div>
                    )
                  })}
              </div>}
              {diffPath === null ? null : (
                <div className={diffExpanded ? 'diff expanded' : 'diff'}>
                  <div className="diff-head">
                    <span className="path" title={diffPath}>{diffPath}</span>
                    <button className="link-btn" onClick={() => { setDiffExpanded((open) => !open) }}>
                      {diffExpanded ? '收起' : '展开'}
                    </button>
                  </div>
                  {diffTruncated ? <div className="hunk">（diff 太大，已截断）</div> : null}
                  {diffText === '' ? <div className="hunk">（无 diff 内容）</div> : null}
                  {diffText.split('\n').map((line, index) => (
                    <span key={`${String(index)}-${line.slice(0, 12)}`} className={`l ${line.startsWith('+') ? 'plus' : line.startsWith('-') ? 'minus' : line.startsWith('@@') ? 'hunk' : 'ctx'}`}>
                      {line}
                    </span>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      ) : null}

      <div className="dock-footer">
        <span className="status-line">
          <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--green)', display: 'inline-block' }} />
          {facts?.branch === undefined ? '工作区已连接' : facts.branch}
        </span>
        <span style={{ marginLeft: 'auto' }}>{terminals.filter((item) => item.status.kind === 'running').length} 个终端运行中</span>
      </div>
    </aside>
  )
}
