import type { ReactNode } from 'react'

import { Icon } from '../icons.tsx'
import { NavTabs } from './NavTabs.tsx'

/** 右栏文件面板的两态（对齐 dsh）：**应用 = 只看会话**，**编辑 = 右栏文件面板展开**（决策 103）。 */
export type 顶栏视图 = '应用' | '编辑'

interface TopBarProps {
  /**
   * 右栏文件面板状态。**不给就不画那枚图标** —— 顶栏拿不到切换处理函数时，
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
  /** 页面导航的「轨迹」tab（只有会话页给；空态没有会话，也就没有轨迹可看）。 */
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
 * 顶栏（模块 23 帧 02 / 2026-12-08 用户改稿）：左侧是**页面导航下划线 tab**
 * 「对话 / 轨迹」，右侧一排图标按钮。
 *
 * 与决策 103 那版的三处差别：
 * - **「应用 / 编辑」分段控件拆开**：页面导航（对话 / 轨迹）用 tab；「编辑」是右栏文件面板的
 *   开关，不是页面 —— 移到右侧一枚可按下（`aria-pressed`）的图标，语义才对。
 * - **不再显示会话标题与「就绪」chip**：标题在左栏列表与页签里都有；运行中由输入卡下方的
 *   `ComposerStatus` 说（有秒数、能停），顶栏不重复。
 * - **不显示模型名**：模型选择在输入卡里（真 `/models` 数据）。
 *
 * 高度 36px，贴在 `SessionTabs` 下面成一条细带。
 */
export function TopBar({ view, onView, onToggleTheme, panels, onTrajectory, onSideChat, onMore, onShare }: TopBarProps) {
  const 文件面板 = view === undefined || onView === undefined ? null : (
    <button
      className={view === '编辑' ? 'icon-btn on' : 'icon-btn'}
      type="button"
      aria-pressed={view === '编辑'}
      title="文件面板（编辑）"
      aria-label="切换文件面板"
      onClick={() => { onView(view === '编辑' ? '应用' : '编辑') }}
    >
      <Icon name="dockExpand" />
    </button>
  )

  return (
    <header className="topbar">
      <NavTabs 当前="对话" {...(onTrajectory === undefined ? {} : { on轨迹: onTrajectory })} />
      {panels}
      <div className="grow" />
      {文件面板}
      {onSideChat === undefined ? null : (
        <button className="icon-btn" title="旁路对话（不影响主会话）" aria-label="打开旁路对话" onClick={onSideChat}>
          <Icon name="sidechat" />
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
