/**
 * 权限档菜单的落点：**向上开**（开在芯片上方，否则会盖住输入框）。
 *
 * 旧页 `toggleAccessMenu`（`page.js:4710-4718`）原话：菜单是 `position:fixed`，所以坐标是视口坐标；
 * 但页面根有 `zoom: var(--ui-scale)` ⇒ 芯片矩形与**视口高**都得先除回布局空间（决策 62），
 * 否则 `zoom:1.5` 下菜单位置偏 1.5 倍、实测整块跑到视口外。
 */

import { menuOffsetUp } from '../core/menu-pos.ts'

/** 菜单宽度（旧页写死的 208 = 13rem；与 CSS `.accessmenu{min-width:13rem}` 同源）。 */
export const ACCESS_MENU_WIDTH = 208

export interface AccessMenuStyle {
  left: number
  bottom: number
  top: 'auto'
}

export interface AccessChipRect {
  left: number
  top: number
}

/** 芯片矩形（视觉坐标）+ 视口高（视觉） + 缩放 → fixed 落点（布局坐标）。 */
export function accessMenuStyle(rect: AccessChipRect, viewportHeight: number, scale: number): AccessMenuStyle {
  const divisor = isFinite(scale) && scale > 0 ? scale : 1
  const height = isFinite(viewportHeight) ? viewportHeight : 0
  const offset = menuOffsetUp(
    { left: rect.left / divisor, top: rect.top / divisor },
    height / divisor,
    ACCESS_MENU_WIDTH,
  ) as { left: number; bottom: number }
  return { left: offset.left, bottom: offset.bottom, top: 'auto' }
}

/** 当前生效的缩放（页面根 CSS 变量；取不到/非法 ⇒ 1）。 */
function currentUiScale(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--ui-scale').trim()
  const value = Number(raw)
  return isFinite(value) && value > 0 ? value : 1
}

/** 芯片元素 → 菜单样式（读真实矩形 + 视口 + 当前缩放）。 */
export function accessMenuStyleFor(chip: HTMLElement): AccessMenuStyle {
  const rect = chip.getBoundingClientRect()
  return accessMenuStyle({ left: rect.left, top: rect.top }, window.innerHeight, currentUiScale())
}
