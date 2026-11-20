/** 会话页签条（P1-73 子项）：打开过的会话一栏切换，可关闭；状态与规则在 `sessionTabs.ts`。 */

interface SessionTabsProps {
  readonly tabs: readonly string[]
  readonly active: string | null
  readonly titles: ReadonlyMap<string, string>
  readonly onSelect: (name: string) => void
  readonly onClose: (name: string) => void
  readonly onNew: () => void
}

export function SessionTabs({ tabs, active, titles, onSelect, onClose, onNew }: SessionTabsProps) {
  if (tabs.length === 0) return null
  return (
    <div className="session-tabs" role="tablist" aria-label="打开的会话">
      {tabs.map((name) => {
        const title = titles.get(name) ?? name
        return (
          <span key={name} className={name === active ? 'session-tab active' : 'session-tab'}>
            <button
              role="tab"
              aria-selected={name === active}
              title={title}
              className="session-tab-label"
              onClick={() => { onSelect(name) }}
            >
              {title}
            </button>
            <button
              className="session-tab-x"
              title="关闭页签"
              aria-label={`关闭 ${title}`}
              onClick={(event) => {
                event.stopPropagation()
                onClose(name)
              }}
            >×</button>
          </span>
        )
      })}
      <button className="session-tab add" title="新建会话" aria-label="新建会话" onClick={onNew}>＋</button>
    </div>
  )
}
