import type { ReactNode } from 'react'

import { Icon } from '../icons.tsx'

/** 顶栏的两态（对齐 dsh 顶部栏）：**应用 = 只看会话**，**编辑 = 右栏文件面板展开**（决策 103）。 */
export type 顶栏视图 = '应用' | '编辑'

interface TopBarProps {
  /**
   * 当前视图。**不给就不画分段控件** —— 顶栏拿不到「切到文件」的处理函数时，
   * 宁可少一个控件（同 `D-26` 的「空壳按钮比没按钮更糟」）。
   */
  readonly view?: 顶栏视图
  readonly onView?: (next: 顶栏视图) => void
  readonly onToggleTheme: () => void
  /**
   * 顶栏中段的**读数/入口**插槽（模块 13：团队按钮 + 子智能体/后台任务 chip）。
   * 为什么是插槽而不是给 TopBar 传三份数据：空态页没有团队（无会话），TopBar 不该知道这些概念。
   */
  readonly panels?: ReactNode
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
 * 顶栏（决策 103，照 dsh 的顶部栏改）：左边一个**分段控件**「应用 / 编辑」，右边一排字形按钮。
 *
 * 与旧版的三处差别：
 * - **不再显示会话标题**：标题在左栏会话列表与页签里都有；那行被标题 +「就绪」chip 占掉一半，
 *   视觉重心落在了一个重复的信息上（dsh 那条栏只留切换器）。
 * - **不再显示「就绪」chip**：常态不需要播报；**运行中**由输入卡下方的 `ComposerStatus` 说
 *   （那里有秒数、能停），顶栏不必再说了第二遍。
 * - 高度 52px → 36px，贴在 `SessionTabs` 下面成一条细带。
 *
 * **不显示模型名**（2026-11-20 用户口径）：模型选择在输入卡里（真 `/models` 数据），
 * 顶栏那个写死的 `deepseek-v4` chip 既过时又重复。
 */
export function TopBar({ view, onView, onToggleTheme, panels, onTrajectory, onSideChat, onMore, onShare }: TopBarProps) {
  const 分段 = view === undefined || onView === undefined ? null : (
    <div className="topbar-seg" role="tablist" aria-label="视图切换">
      <button
        type="button"
        role="tab"
        className="seg-item"
        aria-selected={view === '应用'}
        title="应用：只看会话"
        onClick={() => { onView('应用') }}
      >
        <svg className="ico sm" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2.2" y="3" width="11.6" height="10" rx="1.8" />
          <path d="M2.2 6.2h11.6" />
        </svg>
        应用
      </button>
      <button
        type="button"
        role="tab"
        className="seg-item"
        aria-selected={view === '编辑'}
        title="编辑：打开右栏文件面板"
        onClick={() => { onView('编辑') }}
      >
        编辑
      </button>
    </div>
  )

  return (
    <header className="topbar">
      {分段}
      {panels}
      <div className="grow" />
      {onSideChat === undefined ? null : (
        <button className="icon-btn" title="旁路对话（不影响主会话）" aria-label="打开旁路对话" onClick={onSideChat}>
          <Icon name="sidechat" />
        </button>
      )}
      {onTrajectory === undefined ? null : (
        <button className="icon-btn" title="轨迹" aria-label="打开轨迹" onClick={onTrajectory}>
          <Icon name="trajectory" />
        </button>
      )}
      <button className="icon-btn theme-toggle" title="主题切换" aria-label="切换明暗主题" onClick={onToggleTheme}>
        <Icon name="theme" />
      </button>
      {/* 分享 = 导出会话 JSONL（端点 `/sessions/export` 早就有，之前只是没接线） */}
      {onShare === undefined ? null : (
        <button className="icon-btn" type="button" title="导出会话（下载 JSONL）" aria-label="导出会话" onClick={onShare}>
          <Icon name="share" />
        </button>
      )}
      {/* 更多 = 命令面板（复用已有的 ⌘K 面板，不另造一个菜单） */}
      {onMore === undefined ? null : (
        <button className="icon-btn" type="button" title="更多（命令面板）" aria-label="更多" onClick={onMore}>
          <Icon name="more" />
        </button>
      )}
    </header>
  )
}
