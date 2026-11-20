import type { ReactNode } from 'react'

interface TopBarProps {
  readonly title: string
  readonly running: boolean
  readonly onToggleTheme: () => void
  /**
   * 顶栏中段的**读数/入口**插槽（模块 13：团队按钮 + 子智能体/后台任务 chip）。
   * 为什么是插槽而不是给 TopBar 传三份数据：空态页没有团队（无会话），TopBar 不该知道这些概念。
   */
  readonly panels?: ReactNode
  /** 空态只有「主题 / 更多」两个按钮（原型口径）；会话页多一个分享。 */
  readonly showShare?: boolean
  /** 打开整页轨迹（`▤` 按钮；只有会话页给）。 */
  readonly onTrajectory?: () => void
  /** 打开旁路对话面板（P1-73 SideChat；只有会话页给）。 */
  readonly onSideChat?: () => void
}

/**
 * 顶栏：标题 + 状态 chip + 右侧字形按钮（TUI 字形：◐ 主题 / ↗ 分享 / ⋯ 更多）。
 *
 * **不显示模型名**（2026-11-20 用户口径）：模型选择在输入卡里（真 `/models` 数据），顶栏那个
 * 写死的 `deepseek-v4` chip 既过时又重复。
 */
export function TopBar({ title, running, onToggleTheme, panels, showShare = false, onTrajectory, onSideChat }: TopBarProps) {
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
      {panels}
      <div className="grow" />
      {onSideChat === undefined ? null : (
        <button className="icon-btn g" title="旁路对话（不影响主会话）" aria-label="打开旁路对话" onClick={onSideChat}>
          ⧉
        </button>
      )}
      {onTrajectory === undefined ? null : (
        <button className="icon-btn g" title="轨迹" aria-label="打开轨迹" onClick={onTrajectory}>
          ▤
        </button>
      )}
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
