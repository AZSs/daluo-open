import { useState } from 'react'

import { sessionGroups } from '../data.ts'

interface SidebarProps {
  readonly activeId: string | null
  readonly onNewChat: () => void
  readonly onSelect: (id: string, title: string) => void
}

/** 左栏：品牌 + 新会话 + 搜索 + 分组会话列表 + 设置/账户。 */
export function Sidebar({ activeId, onNewChat, onSelect }: SidebarProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())

  const toggleGroup = (dir: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(dir)) next.delete(dir)
      else next.add(dir)
      return next
    })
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

      <div className="search">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        搜索会话…
        <kbd style={{ marginLeft: 'auto' }}>⌘K</kbd>
      </div>

      <div className="sessions">
        {sessionGroups.map((group) => (
          <div key={group.dir} className="group" data-open={!collapsed.has(group.dir)}>
            <div className="group-label" title={group.path} onClick={() => toggleGroup(group.dir)}>
              <svg className="chev" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="m6 9 6 6 6-6" />
              </svg>
              <span className="g">▤</span>
              <span className="dir">{group.dir}</span>
              {group.current === true ? <span className="here">当前</span> : null}
              {group.recent === undefined ? null : <span className="recent">{group.recent}</span>}
              <span className="count">{group.items.length}</span>
            </div>
            <div className="group-items">
              {group.items.map((item) => (
                <div
                  key={item.id}
                  className={activeId === item.id ? 'session active' : 'session'}
                  onClick={() => onSelect(item.id, item.title)}
                >
                  <span className="dot" />
                  <span className="title">{item.title}</span>
                  <span className={item.running === true ? 'meta running' : 'meta'}>
                    {item.running === true ? '●' : item.meta}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="sidebar-foot">
        <div className="foot-item">
          <span className="g" style={{ width: '15px', textAlign: 'center' }}>
            ⚙
          </span>
          设置
          <span className="spacer" />
          <kbd>⌘,</kbd>
        </div>
        <div className="foot-item">
          <div className="avatar">张</div>
          张 · 本地
          <span className="spacer" />
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </div>
      </div>
    </aside>
  )
}
