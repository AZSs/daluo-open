// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `ui-scale-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/** 设计参照视口：dsh 并排比对时用的窗口（spec/web-ui.md 决策 57/62 的同一组数）。 */
export var UI_SCALE_REF_W = 1280
export var UI_SCALE_REF_H = 800
/** 自动档会落到的档位（比手动档少一档 1.25：自动是**保守推断**，不猜中间值）。 */
export var UI_SCALE_AUTO_STEPS = [1, 1.5, 2]
/** 归一化偏好值：'auto' 或档位内数字，其余 → 'auto'（与服务端 core 的 normalizeUiScale 同口径）。 */
export function normalizeUiScale(v) {
  if (v === 'auto') return 'auto'
  var n = Number(v)
  if (!isFinite(n)) return 'auto'
  for (var i = 0; i < UI_SCALE_AUTO_STEPS.length; i += 1) if (UI_SCALE_AUTO_STEPS[i] === n) return n
  if (n === 1.25) return n
  return 'auto'
}
/**
 * 解算真正生效的缩放（**纯函数**：偏好 + 窗口尺寸 → 倍率）。
 *
 * 自动档只取「宽高比里**更小**的那个」——只看宽会让 2560×800 这种又宽又扁的窗口放大到装不下
 * （竖向溢出）。参照视口是 1280×800，所以 2560×1271 ⇒ min(2, 1.59) = 1.59 ⇒ 1.5；
 * 1280×800 及更小 ⇒ 1（**参照视口上行为与改前逐字一致**，既有 dsh 比对结论不受影响）。
 */
export function resolveUiScale(pref, winW, winH) {
  var p = normalizeUiScale(pref)
  if (p !== 'auto') return p
  var ratio = Math.min(winW / UI_SCALE_REF_W, winH / UI_SCALE_REF_H)
  var pick = 1
  for (var i = 0; i < UI_SCALE_AUTO_STEPS.length; i += 1) if (ratio >= UI_SCALE_AUTO_STEPS[i]) pick = UI_SCALE_AUTO_STEPS[i]
  return pick
}
