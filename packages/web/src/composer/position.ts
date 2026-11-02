/**
 * 浮层落点的 **DOM 侧**（纯计算在 `models.ts`，这里只负责读真实矩形与当前缩放）。
 *
 * 页面根有 `zoom: var(--ui-scale)`（`styles/page.css` 的 `:root`）：`getBoundingClientRect()` 给的是
 * **缩放后**的视觉坐标，而 `style.left/bottom` 写的是**布局空间**的 px —— 不除回缩放，`
 * zoom:1.5` 下菜单会偏出 1.5 倍（旧页 `page.js:76-85` 的注释就是这条实测）。
 */
import { modelMenuStyle, type MenuStyle } from './models.ts'

/** 当前生效的缩放（读 CSS 变量；取不到/非法 ⇒ 1）。 */
export function currentUiScale(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--ui-scale').trim()
  const value = Number(raw)
  return isFinite(value) && value > 0 ? value : 1
}

/** 模型芯片 → 菜单落点（向上开、宽度 320）。 */
export function modelMenuStyleFor(button: HTMLElement): MenuStyle {
  const rect = button.getBoundingClientRect()
  return modelMenuStyle(
    { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
    window.innerHeight,
    currentUiScale(),
  )
}
