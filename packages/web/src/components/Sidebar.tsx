import { useEffect, useMemo, useRef, useState } from 'react'

import type { SessionGroupInfo, SessionRow } from '../api.ts'
import { groupRecent, rowTime } from '../time.ts'

interface SidebarProps {
  readonly groups: readonly SessionGroupInfo[]
  readonly activeName: string | null
  readonly loading: boolean
  readonly loadError: string | null
  readonly onNewChat: () => void
  readonly onSelect: (row: SessionRow) => void
  readonly onRename: (row: SessionRow, title: string) => Promise<void>
  readonly onDelete: (row: SessionRow) => Promise<void>
  readonly onPin: (row: SessionRow) => Promise<void>
  readonly onReload: () => void
  /** 打开设置页（整页视图，模块 7）。 */
  readonly onOpenSettings: () => void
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

/** 左栏：品牌 + 新会话 + 搜索 + 按工作目录分组 + 行操作（重命名 / 置顶 / 复制链接 / 删除）。 */
export function Sidebar({ groups, activeName, loading, loadError, onNewChat, onSelect, onRename, onDelete, onPin, onReload, onOpenSettings }: SidebarProps) {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [menuFor, setMenuFor] = useState<RowKey | null>(null)
  const [renaming, setRenaming] = useState<RowKey | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [confirming, setConfirming] = useState<RowKey | null>(null)
  const [actionError, setActionError] = useState<ActionError | null>(null)
  const [copied, setCopied] = useState<RowKey | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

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
    if (copied === null) return
    const id = setTimeout(() => {
      setCopied(null)
    }, 1500)
    return () => {
      clearTimeout(id)
    }
  }, [copied])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return groups
      .map((group) => ({
        group,
        sessions: group.sessions.filter((row) => needle === '' || (row.title ?? row.name).toLowerCase().includes(needle)),
      }))
      .filter((entry) => entry.sessions.length > 0)
  }, [groups, query])

  const total = filtered.reduce((sum, entry) => sum + entry.sessions.length, 0)

  const openMenu = (key: RowKey): void => {
    setMenuFor((current) => (same(current, key) ? null : key))
    setConfirming(null)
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

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark" title="大罗 · 层天">
          ✦
        </div>
        <div>
          <div className="brand-name">大罗</div>
        </div>
        <div className="brand-sub">v0.1</div>
        <button className="icon-btn" title="收起侧栏" aria-label="收起侧栏">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M9 4v16" />
          </svg>
        </button>
      </div>

      <button className="new-chat" onClick={onNewChat}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M12 5v14M5 12h14" />
        </svg>
        新会话
        <kbd>⌘N</kbd>
      </button>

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

      <div className="sessions">
        {query !== '' ? <div className="result-meta">{total} 个结果 · Esc 清空</div> : null}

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
            <span className="big">◇</span>还没有会话
            <br />
            点「新会话」开始
          </div>
        ) : null}

        {filtered.map(({ group, sessions }) => (
          <div key={group.root} className="group" data-open={!collapsed.has(group.root) || query !== ''}>
            <div
              className="group-label"
              title={group.root}
              onClick={() => {
                setCollapsed((current) => {
                  const next = new Set(current)
                  if (next.has(group.root)) next.delete(group.root)
                  else next.add(group.root)
                  return next
                })
              }}
            >
              <svg className="chev" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="m6 9 6 6 6-6" />
              </svg>
              <span className="g">▤</span>
              <span className="dir">{group.name}</span>
              {group.active ? <span className="here">当前</span> : null}
              <span className="recent">{groupRecent(sessions)}</span>
              <span className="count">{sessions.length}</span>
            </div>
            <div className="group-items">
              {sessions.map((row) => {
                const key: RowKey = { root: group.root, name: row.name }
                const title = row.title ?? row.name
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
                        className={`session${row.name === activeName && group.active ? ' active' : ''}${same(menuFor, key) ? ' menu-open' : ''}`}
                        onClick={() => {
                          onSelect(row)
                        }}
                      >
                        <span className="dot" />
                        <span className="title">
                          <Highlight text={title} query={query} />
                        </span>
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
    </aside>
  )
}
