// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `pref-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 字号步进：**夹在区间内**（手改坏一个 999 或按到边界外，都不该把页面搞崩）。
 * 非数字 → 缺省（与 core 的 clampFontSize 同口径，这里不重复实现「读数字」那半）。
 */
export function stepFont(current, delta) {
  var n = Number(current)
  if (!isFinite(n)) n = 14
  var next = Math.round(n) + delta
  if (next < 12) return 12
  if (next > 18) return 18
  return next
}
/** 跑着的时候，主键做哪一档、副键做哪一档（两者**必须互补**：同一件事不该有两个按钮）。 */
export function busyActions(mode) {
  var main = mode === 'steering' ? 'steering' : 'queued'
  return { main: main, alt: main === 'queued' ? 'steering' : 'queued' }
}
