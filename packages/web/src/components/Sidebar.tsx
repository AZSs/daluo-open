import { useEffect, useMemo, useRef, useState } from 'react'

import type { SessionGroupInfo, SessionRow } from '../api.ts'
import { labelsToRows, rowsToLabels, type LabelRow } from '../sessionAdmin.ts'
import { fetchAllWorkspaceSearch, type SearchHitData } from '../searchApi.ts'
import { 存偏好, 读偏好, 整理会话, type 分组方式, type 排序方式, type 筛选方式, type 视图偏好 } from '../sidebarView.ts'
import { groupRecent, rowTime } from '../time.ts'

interface SidebarProps {
  readonly groups: readonly SessionGroupInfo[]
  readonly activeName: string | null
  readonly loading: boolean
  readonly loadError: string | null
  readonly onNewChat: () => void
  /** 桌面独有：打开系统目录选择器选工作区（浏览器没有桌面桥 ⇒ 不传，按钮不出现）。 */
  readonly onOpenFolder?: () => void
  /** 模块 20 补丁：跨工作区的会话点开时，把所在分组一并交给 App（自动切根再打开）。 */
  readonly onSelect: (row: SessionRow, group: SessionGroupInfo) => void
  readonly onRename: (row: SessionRow, title: string) => Promise<void>
  readonly onDelete: (row: SessionRow) => Promise<void>
  readonly onPin: (row: SessionRow) => Promise<void>
  /** 归档 / 取回归档（`archived:false`）；日志不动，可逆。 */
  readonly onArchive: (row: SessionRow, archived: boolean) => Promise<void>
  /** 标签整份覆盖（`{}` = 清空）。 */
  readonly onLabels: (row: SessionRow, labels: Readonly<Record<string, string>>) => Promise<void>
  readonly onReload: () => void
  /** 打开设置页（整页视图，模块 7）。 */
  readonly onOpenSettings: () => void
  /** 模块 22：点开内容命中（App 负责切根 + 带 seq 打开）。 */
  readonly onOpenSearchHit?: (hit: SearchHitData) => void
}

/** 行身份：会话文件名只在单个工作目录内唯一，跨目录会重名（同一天两份拷贝就能撞）。 */
interface RowKey {
  readonly root: string
  readonly name: string
}

interface ActionError {
  readonly key: RowKey
  readonly message: string
}

const same = (left: RowKey | null, right: RowKey): boolean => left !== null && left.root === right.root && left.name === right.name

/** 标题命中高亮（搜索只搜标题，不搜消息内容）。 */
function Highlight({ text, query }: { readonly text: string; readonly query: string }) {
  if (query === '') return <>{text}</>
  const index = text.toLowerCase().indexOf(query.toLowerCase())
  if (index < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  )
}

/** 标签胶囊：键:值 一行一个，超长省略（放在行内第二行，不挤标题）。 */
function LabelChips({ labels }: { readonly labels: Readonly<Record<string, string>> }) {
  return (
    <span className="label-chips">
      {Object.entries(labels).map(([key, value]) => (
        <span className="label-chip" key={key} title={`${key}: ${value}`}>
          <span className="k">{key}</span>
          {value}
        </span>
      ))}
    </span>
  )
}

const 标签字典 = (row: SessionRow): Readonly<Record<string, string>> => row.labels ?? {}

/** 模块 21：视图菜单的三组选项（值 → 文案）。 */
const 分组选项: readonly (readonly [分组方式, string])[] = [['workspace', '按工作区'], ['tree', '按工作区树'], ['flat', '单列表']]
const 排序选项: readonly (readonly [排序方式, string])[] = [['manual', '手动排序'], ['recent', '最近更新']]
const 筛选选项: readonly (readonly [筛选方式, string])[] = [['active', '隐藏已归档'], ['all', '全部对话（显示已归档）'], ['archived', '仅显示已归档']]

/** 左栏：品牌 + 新会话 + 搜索 + 按工作目录分组 + 行操作（重命名 / 置顶 / 复制链接 / 标签 / 归档 / 删除）+ 已归档区。 */
export function Sidebar({ groups, activeName, loading, loadError, onNewChat, onOpenFolder, onSelect, onRename, onDelete, onPin, onArchive, onLabels, onReload, onOpenSettings, onOpenSearchHit }: SidebarProps) {
  const [query, setQuery] = useState('')
  /** 模块 22：跨工作区内容命中（标题过滤仍在本地；内容检索走 /search?all=1）。 */
  const [contentHits, setContentHits] = useState<readonly SearchHitData[]>([])
  const [contentLoading, setContentLoading] = useState(false)
  const [contentError, setContentError] = useState<string | null>(null)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [menuFor, setMenuFor] = useState<RowKey | null>(null)
  const [renaming, setRenaming] = useState<RowKey | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [confirming, setConfirming] = useState<RowKey | null>(null)
  const [archiving, setArchiving] = useState<RowKey | null>(null)
  const [actionError, setActionError] = useState<ActionError | null>(null)
  const [copied, setCopied] = useState<RowKey | null>(null)
  // 标签编辑弹层：整份字典覆盖，保存时 `rowsToLabels` 去空白 / 丢空键。
  const [labelsTarget, setLabelsTarget] = useState<{ readonly key: RowKey; readonly row: SessionRow } | null>(null)
  const [labelRows, setLabelRows] = useState<readonly LabelRow[]>([])
  const [labelError, setLabelError] = useState<string | null>(null)
  const [savingLabels, setSavingLabels] = useState(false)
  // 已归档区：底部可折叠（默认收起）；有归档会话才出现。
  const [archivedOpen, setArchivedOpen] = useState(false)
  /** 模块 21：分组/排序/筛选（UI 偏好，存 localStorage；手工顺序仍由服务端给）。 */
  const [view, setView] = useState<视图偏好>(() => 读偏好(typeof window === 'undefined' ? undefined : window.localStorage))
  const [viewMenu, setViewMenu] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const viewMenuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const 文本 = query.trim()
    if (文本 === '') {
      setContentHits([])
      setContentLoading(false)
      setContentError(null)
      return
    }
    let 取消 = false
    setContentLoading(true)
    setContentError(null)
    const id = window.setTimeout(() => {
      void fetchAllWorkspaceSearch(文本)
        .then((result) => {
          if (取消) return
          setContentHits(result.hits)
        })
        .catch((error: unknown) => {
          if (取消) return
          setContentHits([])
          setContentError(error instanceof Error ? error.message : String(error))
        })
        .finally(() => {
          if (!取消) setContentLoading(false)
        })
    }, 250)
    return () => {
      取消 = true
      window.clearTimeout(id)
    }
  }, [query])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  useEffect(() => {
    if (!viewMenu) return
    const 关闭 = (event: MouseEvent): void => {
      if (viewMenuRef.current !== null && !viewMenuRef.current.contains(event.target as Node)) setViewMenu(false)
    }
    const 键 = (event: KeyboardEvent): void => { if (event.key === 'Escape') setViewMenu(false) }
    document.addEventListener('mousedown', 关闭)
    document.addEventListener('keydown', 键)
    return () => {
      document.removeEventListener('mousedown', 关闭)
      document.removeEventListener('keydown', 键)
    }
  }, [viewMenu])

  useEffect(() => {
    if (copied === null) return
    const id = setTimeout(() => {
      setCopied(null)
    }, 1500)
    return () => {
      clearTimeout(id)
    }
  }, [copied])

  const model = useMemo(() => 整理会话(groups, view, query), [groups, view, query])
  const { sections, archivedRows, total } = model
  useEffect(() => {
    存偏好(view, typeof window === 'undefined' ? undefined : window.localStorage)
    if (view.filter === 'archived') setArchivedOpen(true)
  }, [view])

  const openMenu = (key: RowKey): void => {
    setMenuFor((current) => (same(current, key) ? null : key))
    setConfirming(null)
    setArchiving(null)
  }

  const startRename = (key: RowKey, row: SessionRow): void => {
    setMenuFor(null)
    setRenaming(key)
    setRenameValue(row.title ?? row.name)
    setActionError(null)
  }

  const submitRename = async (key: RowKey, row: SessionRow): Promise<void> => {
    const title = renameValue.trim()
    if (title === '') {
      setActionError({ key, message: '名字不能为空' })
      return
    }
    try {
      await onRename(row, title)
      setRenaming(null)
    } catch (error) {
      setActionError({ key, message: error instanceof Error ? error.message : String(error) })
    }
  }

  const copyLink = async (key: RowKey): Promise<void> => {
    setMenuFor(null)
    const link = `${location.origin}/?session=${encodeURIComponent(key.name)}`
    try {
      await navigator.clipboard.writeText(link)
      setCopied(key)
    } catch {
      setActionError({ key, message: `复制失败，手动复制：${link}` })
    }
  }

  const 打开标签编辑 = (key: RowKey, row: SessionRow): void => {
    setMenuFor(null)
    setLabelsTarget({ key, row })
    setLabelRows(labelsToRows(row.labels))
    setLabelError(null)
  }

  const 保存标签 = async (): Promise<void> => {
    if (labelsTarget === null || savingLabels) return
    setSavingLabels(true)
    setLabelError(null)
    try {
      await onLabels(labelsTarget.row, rowsToLabels(labelRows))
      setLabelsTarget(null)
    } catch (error) {
      setLabelError(error instanceof Error ? error.message : String(error))
    } finally {
      setSavingLabels(false)
    }
  }

  const 归档 = async (key: RowKey, row: SessionRow): Promise<void> => {
    setArchiving(null)
    setMenuFor(null)
    try {
      await onArchive(row, true)
    } catch (error) {
      setActionError({ key, message: error instanceof Error ? error.message : String(error) })
    }
  }

  return (
    <aside className="sidebar" data-dsh-surface="sidebar">
      <div className="brand">
        <div className="brand-mark" title="大罗 · 层天">
          ✦
        </div>
        <div>
          <div className="brand-name">大罗</div>
        </div>
        <div className="brand-sub">{(() => {
          // 模块 20 合并：宿主版本由服务端注入 `<meta name="daluo-version-label">`；不注入就空着。
          return document.querySelector('meta[name="daluo-version-label"]')?.getAttribute('content') ?? ''
        })()}</div>
        <button className="icon-btn" title="收起侧栏" aria-label="收起侧栏">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M9 4v16" />
          </svg>
        </button>
      </div>

      <button className="new-chat" data-dsh-part="new-session" onClick={onNewChat}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M12 5v14M5 12h14" />
        </svg>
        新会话
        <kbd>⌘N</kbd>
      </button>

      {onOpenFolder !== undefined ? (
        <button className="open-folder" data-dsh-part="open-folder" title="选择本机文件夹作为工作区（系统对话框）" onClick={onOpenFolder}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
          </svg>
          打开文件夹…
        </button>
      ) : null}

      <div className="search-line" ref={viewMenuRef}>
              <div className={query === '' ? 'search' : 'search searching'}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
          <input
          ref={searchRef}
          value={query}
          placeholder="搜索会话…"
          aria-label="搜索会话"
          onChange={(event) => {
            setQuery(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              setQuery('')
              event.currentTarget.blur()
            }
          }}
        />
          {query === '' ? (
          <kbd>⌘K</kbd>
        ) : (
          <button
            className="clear"
            title="清空 (Esc)"
            onClick={() => {
              setQuery('')
              searchRef.current?.focus()
            }}
          >
            ✕
          </button>
        )}
      </div>
        <button
          className={viewMenu ? 'sb-view-btn on' : 'sb-view-btn'}
          type="button"
          title="分组 / 排序 / 筛选"
          aria-label="分组 / 排序 / 筛选"
          onClick={() => { setViewMenu((open) => !open) }}
        >
          ⇅
        </button>
        {viewMenu ? (
          <div className="sb-view-menu">
            <div className="sb-menu-head">分组方式</div>
            {分组选项.map(([value, label]) => (
              <button key={value} className="sb-opt" type="button" onClick={() => { setView((prev) => ({ ...prev, grouping: value })); setViewMenu(false) }}>
                <span className="g">{view.grouping === value ? '✓' : ' '}</span>{label}
              </button>
            ))}
            <div className="sb-menu-head">排序方式</div>
            {排序选项.map(([value, label]) => (
              <button key={value} className="sb-opt" type="button" onClick={() => { setView((prev) => ({ ...prev, sorting: value })); setViewMenu(false) }}>
                <span className="g">{view.sorting === value ? '✓' : ' '}</span>{label}
              </button>
            ))}
            <div className="sb-menu-head">筛选会话</div>
            {筛选选项.map(([value, label]) => (
              <button key={value} className="sb-opt" type="button" onClick={() => { setView((prev) => ({ ...prev, filter: value })); setViewMenu(false) }}>
                <span className="g">{view.filter === value ? '✓' : ' '}</span>{label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="sessions">
        {query !== '' ? <div className="result-meta">{total} 个标题结果 · Esc 清空</div> : null}
        {query === '' || onOpenSearchHit === undefined ? null : (
          <div className="content-hits">
            <div className="content-hits-head">
              内容命中
              {contentLoading ? ' · 检索中…' : contentHits.length === 0 ? ' · 无' : ` · ${String(contentHits.length)}`}
            </div>
            {contentError === null ? null : <div className="content-hit-err">{contentError}</div>}
            {contentHits.map((hit) => (
              <button
                className="search-hit"
                key={`${hit.root}/${hit.file}/${String(hit.seq)}`}
                type="button"
                title={`${hit.workspace} · ${hit.file} · seq ${String(hit.seq)}`}
                onClick={() => { onOpenSearchHit(hit) }}
              >
                <div className="search-hit-meta">
                  <span className="ws">{hit.workspace}</span>
                  <span className="role">{hit.role === 'user' ? '你' : '大罗'}</span>
                  <span className="seq">#{String(hit.seq)}</span>
                  <span className="ts">{new Date(hit.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
                </div>
                <div className="search-hit-snippet">{hit.snippet}</div>
              </button>
            ))}
          </div>
        )}

        {loading && groups.length === 0 ? <div className="sessions-state">读取会话列表…</div> : null}
        {loadError === null ? null : (
          <div className="sessions-state">
            <span className="err">会话列表读不到：{loadError}</span>
            <button
              className="link-btn"
              onClick={() => {
                onReload()
              }}
            >
              重试
            </button>
          </div>
        )}

        {!loading && loadError === null && total === 0 && query !== '' ? (
          <div className="empty-result">
            <span className="big">◇</span>没有找到「{query}」<br />
            按 Esc 清空搜索
          </div>
        ) : null}

        {!loading && loadError === null && total === 0 && query === '' ? (
          <div className="empty-result">
            <span className="big">◇</span>
            {archivedRows.length === 0 ? (view.filter === 'archived' ? '还没有已归档会话' : '还没有会话') : (view.filter === 'archived' ? '' : '没有活跃会话')}
            <br />
            {archivedRows.length === 0 ? '点「新会话」开始' : (view.filter === 'archived' ? '这里只显示已归档会话' : `展开下面的「已归档 ${String(archivedRows.length)}」`)}
          </div>
        ) : null}

        {sections.map((section) => (
          <div key={section.key} className={`group${section.depth > 0 ? ' tree-child' : ''}`} data-open={!collapsed.has(section.key) || query !== ''}>
            <div
              className="group-label"
              title={section.root === '' ? section.title : section.root}
              style={section.depth > 0 ? { paddingLeft: '26px' } : undefined}
              onClick={() => {
                setCollapsed((current) => {
                  const next = new Set(current)
                  if (next.has(section.key)) next.delete(section.key)
                  else next.add(section.key)
                  return next
                })
              }}
            >
              <svg className="chev" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="m6 9 6 6 6-6" />
              </svg>
              <span className="g">▤</span>
              <span className="dir">{section.title}</span>
              {section.active ? <span className="here">当前</span> : null}
              <span className="recent">{section.rows.length === 0 ? '' : groupRecent(section.rows.map((item) => item.row))}</span>
              {section.rows.length === 0 ? null : <span className="count">{section.rows.length}</span>}
            </div>
            <div className="group-items">
              {section.rows.map(({ row, group }) => {
                const key: RowKey = { root: group.root, name: row.name }
                const title = row.title ?? row.name
                const 有标签 = Object.keys(标签字典(row)).length > 0
                return (
                  <div key={`${group.root}/${row.name}`} className="row-menu">
                    {same(renaming, key) ? (
                      <div className="session editing">
                        <span className="dot" />
                        <input
                          className="rename-input"
                          ref={(element) => {
                            // 行内改名别把滚动位置带跑：聚焦但不滚动
                            if (element !== null) {
                              element.focus({ preventScroll: true })
                              element.select()
                            }
                          }}
                          value={renameValue}
                          onChange={(event) => {
                            setRenameValue(event.target.value)
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              void submitRename(key, row)
                            } else if (event.key === 'Escape') {
                              setRenaming(null)
                              setActionError(null)
                            }
                          }}
                          onBlur={() => {
                            setRenaming(null)
                          }}
                        />
                      </div>
                    ) : (
                      <div
                        className={`session${row.name === activeName && group.active ? ' active' : ''}${same(menuFor, key) ? ' menu-open' : ''}${有标签 ? ' has-labels' : ''}`}
                        onClick={() => {
                          onSelect(row, group)
                        }}
                      >
                        <span className="dot" />
                        <span className="title">
                          <Highlight text={title} query={query} />
                        </span>
                        {row.forkedFrom === undefined ? null : (
                          <span className="fork-badge" title={`从 ${row.forkedFrom.file} 的 seq ${String(row.forkedFrom.seq)} 分叉`}>
                            分叉
                          </span>
                        )}
                        {same(copied, key) ? <span className="meta">已复制</span> : null}
                        {same(copied, key) ? null : row.waiting === true ? (
                          <span className="meta waiting">!</span>
                        ) : row.running === true ? (
                          <span className="meta running">●</span>
                        ) : (
                          <span className="meta">{rowTime(row.lastActiveMs)}</span>
                        )}
                        {group.active ? (
                          <button
                            className="more"
                            title="会话操作"
                            aria-label="会话操作"
                            onClick={(event) => {
                              event.stopPropagation()
                              openMenu(key)
                            }}
                          >
                            ⋯
                          </button>
                        ) : null}
                        {有标签 ? <LabelChips labels={标签字典(row)} /> : null}
                      </div>
                    )}

                    {same(menuFor, key) ? (
                      <div className="menu row-menu-pop">
                        <div className="menu-head">会话操作</div>
                        <button className="menu-item" onClick={() => { startRename(key, row) }}>
                          <span className="g">✎</span> 重命名<span className="key">F2</span>
                        </button>
                        <button
                          className="menu-item"
                          onClick={() => {
                            setMenuFor(null)
                            void onPin(row).catch((error: unknown) => {
                              setActionError({ key, message: error instanceof Error ? error.message : String(error) })
                            })
                          }}
                        >
                          <span className="g">↧</span> 置顶<span className="key" />
                        </button>
                        <button
                          className="menu-item"
                          onClick={() => {
                            void copyLink(key)
                          }}
                        >
                          <span className="g">⑂</span> 复制会话链接<span className="key" />
                        </button>
                        <div className="menu-sep" />
                        <button
                          className="menu-item"
                          onClick={() => {
                            打开标签编辑(key, row)
                          }}
                        >
                          <span className="g">⌁</span> 标签…<span className="key" />
                        </button>
                        <button
                          className="menu-item"
                          onClick={() => {
                            setMenuFor(null)
                            setArchiving(key)
                            setActionError(null)
                          }}
                        >
                          <span className="g">▣</span> 归档<span className="key" />
                        </button>
                        <div className="menu-sep" />
                        <button
                          className="menu-item danger"
                          onClick={() => {
                            setMenuFor(null)
                            setConfirming(key)
                            setActionError(null)
                          }}
                        >
                          <span className="g">✕</span> 删除会话<span className="key">⌫</span>
                        </button>
                      </div>
                    ) : null}

                    {same(archiving, key) ? (
                      <div className="confirm archived-confirm">
                        <div className="t">
                          归档会话 <b className="t-name">「{title}」</b>？
                          <br />
                          从主列表移到「已归档」，日志不动；随时可以恢复。
                        </div>
                        <div className="a">
                          <button className="btn" onClick={() => { setArchiving(null) }}>
                            取消
                          </button>
                          <button
                            className="btn primary"
                            onClick={() => {
                              void 归档(key, row)
                            }}
                          >
                            归档
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {same(confirming, key) ? (
                      <div className="confirm">
                        <div className="t">
                          删除会话 <b>「{title}」</b>？
                          <br />
                          会话日志会一起删除，不可恢复。
                        </div>
                        <div className="a">
                          <button className="btn" onClick={() => { setConfirming(null) }}>
                            取消
                          </button>
                          <button
                            className="btn danger-solid"
                            onClick={() => {
                              void onDelete(row).then(
                                () => { setConfirming(null) },
                                (error: unknown) => { setActionError({ key, message: error instanceof Error ? error.message : String(error) }) },
                              )
                            }}
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {actionError !== null && same(actionError.key, key) ? <div className="action-error">{actionError.message}</div> : null}
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      {archivedRows.length === 0 ? null : (
        <div className="archived" data-open={view.filter === 'archived' ? true : archivedOpen}>
          <button
            className="archived-toggle"
            aria-expanded={archivedOpen}
            onClick={() => {
              setArchivedOpen((open) => !open)
            }}
          >
            <span className="chev">{view.filter === 'archived' || archivedOpen ? '▾' : '▸'}</span> 已归档 <span className="count">{archivedRows.length}</span>
          </button>
          {archivedOpen || view.filter === 'archived' ? (
            <div className="archived-items">
              {archivedRows.map(({ group, row }) => {
                const key: RowKey = { root: group.root, name: row.name }
                const title = row.title ?? row.name
                return (
                  <div className="row-menu" key={`${group.root}/${row.name}`}>
                    <div
                      className="session archived-row"
                      title="点开查看；取消归档会把它放回主列表"
                      onClick={() => {
                        onSelect(row, group)
                      }}
                    >
                      <span className="dot" />
                      <span className="title">{title}</span>
                      <button
                        className="unarchive"
                        onClick={(event) => {
                          event.stopPropagation()
                          void onArchive(row, false).catch((error: unknown) => {
                            setActionError({ key, message: error instanceof Error ? error.message : String(error) })
                          })
                        }}
                      >
                        取消归档
                      </button>
                    </div>
                    {actionError !== null && same(actionError.key, key) ? <div className="action-error">{actionError.message}</div> : null}
                  </div>
                )
              })}
            </div>
          ) : null}
        </div>
      )}

      <div className="sidebar-foot">
        <button className="foot-item" onClick={onOpenSettings}>
          <span className="g" style={{ width: '15px', textAlign: 'center' }}>
            ⚙
          </span>
          设置
          <span className="spacer" />
          <kbd>⌘,</kbd>
        </button>
      </div>

      {labelsTarget === null ? null : (
        <div
          className="modal-backdrop label-backdrop"
          onClick={() => {
            if (!savingLabels) setLabelsTarget(null)
          }}
        >
          <div
            className="modal-card"
            role="dialog"
            aria-label="编辑标签"
            onClick={(event) => {
              event.stopPropagation()
            }}
          >
            <div className="modal-head">
              编辑标签 <span className="mut">{labelsTarget.row.title ?? labelsTarget.row.name}</span>
            </div>
            <div className="modal-body">
              <div className="label-rows">
                {labelRows.map((row, index) => (
                  <div className="label-row" key={index}>
                    <input
                      className="label-key"
                      value={row.key}
                      placeholder="键（如 run / pr / ticket）"
                      aria-label="标签键"
                      onChange={(event) => {
                        const next = event.target.value
                        setLabelRows((current) => current.map((item, i) => (i === index ? { ...item, key: next } : item)))
                      }}
                    />
                    <span className="sep">=</span>
                    <input
                      className="label-val"
                      value={row.value}
                      placeholder="值"
                      aria-label="标签值"
                      onChange={(event) => {
                        const next = event.target.value
                        setLabelRows((current) => current.map((item, i) => (i === index ? { ...item, value: next } : item)))
                      }}
                    />
                    <button
                      className="label-del"
                      title="删除"
                      onClick={() => {
                        setLabelRows((current) => current.filter((_, i) => i !== index))
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
              <button
                className="add-label"
                onClick={() => {
                  setLabelRows((current) => [...current, { key: '', value: '' }])
                }}
              >
                ＋ 添加标签
              </button>
              <div className="modal-note">
                标签写进日志（<code>session/labels</code>），只作关联标识、不进决策链；<b>键和值都是自由字符串</b>，
                <code>{'{}'}</code> 清空。会话在跑时改不了（日志归那一轮写，服务端 409）。
              </div>
              {labelError === null ? null : <div className="dialog-error">{labelError}</div>}
            </div>
            <div className="modal-foot">
              <button className="btn" disabled={savingLabels} onClick={() => { setLabelsTarget(null) }}>
                取消
              </button>
              <button className="btn primary" disabled={savingLabels} onClick={() => { void 保存标签() }}>
                保存标签
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  )
}
