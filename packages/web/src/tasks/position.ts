/**
 * 菜单定位的**纯函数**：`#tasks` 钮的矩形（**视觉坐标**，`getBoundingClientRect()` 给的是缩放后的）
 * → `.taskmenu` 的 fixed 落点（**布局坐标**）。
 *
 * 与旧页 `openTaskMenu` 逐字同口径：`left = max(8, round(rect.left))`、`top = round(rect.bottom + 6)`，
 * 矩形先除回布局空间（页面根 `zoom: var(--ui-scale)`，决策 62）。
 */

import type { CSSProperties } from 'react'

export interface TaskMenuAnchorRect {
  left: number
  bottom: number
}

/** 锚点矩形（视觉坐标）+ 缩放 → 菜单样式（布局坐标）。 */
export function taskMenuStyle(rect: TaskMenuAnchorRect, scale: number): CSSProperties {
  const divisor = isFinite(scale) && scale > 0 ? scale : 1
  return {
    left: Math.max(8, Math.round(rect.left / divisor)),
    top: Math.round(rect.bottom / divisor + 6),
  }
}

/** 当前生效的缩放（页面根 CSS 变量；取不到/非法 ⇒ 1）。 */
function currentUiScale(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--ui-scale').trim()
  const value = Number(raw)
  return isFinite(value) && value > 0 ? value : 1
}

/** 钮元素 → 菜单样式（读真实矩形 + 当前缩放）。 */
export function taskMenuStyleFor(anchor: HTMLElement): CSSProperties {
  const rect = anchor.getBoundingClientRect()
  return taskMenuStyle({ left: rect.left, bottom: rect.bottom }, currentUiScale())
}
