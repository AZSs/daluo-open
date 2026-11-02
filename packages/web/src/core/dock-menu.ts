// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `dock-menu-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
export function dockMenuPos(btnRect, menuWidth, viewportWidth) {
  var left = Math.min(Math.round(btnRect.left), Math.max(0, viewportWidth - menuWidth - 8))
  return { left: Math.max(0, left), top: Math.round(btnRect.bottom + 6) }
}
