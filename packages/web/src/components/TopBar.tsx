interface TopBarProps {
  readonly title: string
  readonly running: boolean
  readonly onToggleTheme: () => void
  /** 空态只有「主题 / 更多」两个按钮（原型口径）；会话页多一个分享。 */
  readonly showShare?: boolean
}

/** 顶栏：标题 + 状态 chip + 右侧字形按钮（TUI 字形：◐ 主题 / ↗ 分享 / ⋯ 更多）。 */
export function TopBar({ title, running, onToggleTheme, showShare = false }: TopBarProps) {
  return (
    <header className="topbar">
      <div className="title" id="conv-title">
        {title}
      </div>
      {running ? (
        <span className="chip live">
          <span className="pulse" />运行中
        </span>
      ) : (
        <span className="chip">就绪</span>
      )}
      <span className="chip">deepseek-v4</span>
      <div className="grow" />
      <button className="icon-btn g theme-toggle" title="主题切换" aria-label="切换明暗主题" onClick={onToggleTheme}>
        ◐
      </button>
      {showShare ? (
        <button className="icon-btn g" title="分享" aria-label="分享">
          ↗
        </button>
      ) : null}
      <button className="icon-btn g" title="更多" aria-label="更多">
        ⋯
      </button>
    </header>
  )
}
