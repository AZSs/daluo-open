// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `menu-pos-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 浮动菜单的落点：**相对定位祖先**（left/top 的参照物是它，不是视口）。
 *
 * 第一版直接拿 getBoundingClientRect() 的视口坐标去设 left/top ⇒ 菜单被推到屏幕外
 * （活体实测：98 条候选渲染出来了，但整块在可视区右边看不见）。判据用真数字钉住这个坐标差。
 * 贴右对齐（菜单右缘对着钮右缘）、下方 6px；不许出左边（left >= 0）。
 */
export function menuOffset(btnRect, hostRect, menuWidth) {
  var left = Math.round(btnRect.right - hostRect.left - menuWidth)
  return { left: Math.max(0, left), top: Math.round(btnRect.bottom - hostRect.top + 6) }
}
/**
 * **向上开**的菜单落点（composer 上的芯片：菜单得开在它上方，否则会盖住输入框）。
 * 用 position:fixed ⇒ 坐标就是**视口坐标**，跟父级是不是定位上下文无关。
 * 这条是踩出来的：第一版给这个菜单设 bottom，而它的定位祖先是**页面顶部那行**（headerUtilities），
 * 于是菜单被摆到视口上方（实测 rect y = -171，整块看不见）。
 */
export function menuOffsetUp(btnRect, viewportHeight, menuWidth) {
  return { left: Math.max(0, Math.round(btnRect.left)), bottom: Math.round(viewportHeight - btnRect.top + 6), width: menuWidth }
}
