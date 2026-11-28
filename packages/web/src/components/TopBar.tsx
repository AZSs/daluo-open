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
  /** 空态只有「主题 / 更多」两个按钮（原型口径）；会话页多一个分享（= 导出，见 `onShare`）。 */
  /** 打开整页轨迹（`▤` 按钮；只有会话页给）。 */
  readonly onTrajectory?: () => void
  /** 打开旁路对话面板（P1-73 SideChat；只有会话页给）。 */
  readonly onSideChat?: () => void
  /**
   * **更多**（`D-26`）：菜单/命令面板。
   *
   * 为什么做成「没给就不渲染」而不是「渲染了但没绑定」：之前 `↗ 分享` 与 `⋯ 更多` 两枚按钮
   * **有 onClick 也无 title 之外的动作**，点下去什么都不发生 —— 空壳按钮比没按钮更糟
   * （用户会以为功能坏了）。现在**没有处理函数就根本不画**，判据直接断言这一点。
   */
  readonly onMore?: () => void
  /** **分享/导出会话**（`D-26`）：下载当前会话的 JSONL。 */
  readonly onShare?: () => void
}

/**
 * 顶栏：标题 + 状态 chip + 右侧字形按钮（TUI 字形：◐ 主题 / ↗ 分享 / ⋯ 更多）。
 *
 * **不显示模型名**（2026-11-20 用户口径）：模型选择在输入卡里（真 `/models` 数据），顶栏那个
 * 写死的 `deepseek-v4` chip 既过时又重复。
 */
export function TopBar({ title, running, onToggleTheme, panels, onTrajectory, onSideChat, onMore, onShare }: TopBarProps) {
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
      {/* 分享 = 导出会话 JSONL（端点 `/sessions/export` 早就有，之前只是没接线） */}
      {onShare === undefined ? null : (
        <button className="icon-btn g" type="button" title="导出会话（下载 JSONL）" aria-label="导出会话" onClick={onShare}>
          ↗
        </button>
      )}
      {/* 更多 = 命令面板（复用已有的 ⌘K 面板，不另造一个菜单） */}
      {onMore === undefined ? null : (
        <button className="icon-btn g" type="button" title="更多（命令面板）" aria-label="更多" onClick={onMore}>
          ⋯
        </button>
      )}
    </header>
  )
}
