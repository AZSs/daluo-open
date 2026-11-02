// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `dockw-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/** 右栏能窄到多少（再窄读不了）。 */
export var DOCK_MIN_WIDTH = 240
/** 对话列的底线（右栏再宽也不许把它压到这以下；与 CSS 的 --dock-chat-floor 同值）。 */
export var DOCK_CHAT_FLOOR = 320
/** 没存过宽度时的缺省（22rem，与 CSS 的 var(--dock-w,22rem) 同值）。 */
export var DOCK_DEFAULT_WIDTH = 352
/**
 * 右栏**展示形态**（spec/web-ui.md 决策 24 + 用户实测）：
 * · docked：窗口装得下「左栏 + 右栏 + 对话列底线」⇒ 并排，宽度夹进 [240, min(窗口 60%, 可用 − 底线)]；
 * · fullscreen：装不下 ⇒ **占满**（dsh 的 autoFullscreen 同义），对话列被推出去。
 * 为什么要第三条路：只夹宽度的话，620px 窗口 + 280 左栏只剩 20px 给右栏——那条缝不算面板，
 * 而"都并排塞进来"必然让某一列被压破（用户实测：对话列 0 宽，它里面的东西画到右栏上）。
 */
export function dockPresentation(winW, railW, wantedPx) {
  var rail = typeof railW === 'number' && railW > 0 ? railW : 0
  var avail = Math.round(winW - rail)
  if (avail < DOCK_MIN_WIDTH + DOCK_CHAT_FLOOR) return { mode: 'fullscreen', width: Math.max(DOCK_MIN_WIDTH, avail) }
  var byFloor = avail - DOCK_CHAT_FLOOR
  var max = Math.max(DOCK_MIN_WIDTH, Math.min(Math.round(winW * 0.6), byFloor))
  var want = wantedPx > 0 ? Math.round(wantedPx) : DOCK_DEFAULT_WIDTH
  return { mode: 'docked', width: Math.min(Math.max(want, DOCK_MIN_WIDTH), max) }
}
/** 只问宽度（拖拽/键盘用；形态由 applyDockLayout 统一决定）。 */
export function clampDockWidth(px, winW, railW) {
  return dockPresentation(winW, railW, px).width
}
/** 左栏此刻占多宽（收起 56 / 展开 280，与 CSS 的 --rail-w 同源）。
 *  用 offsetWidth 而不是 gBCR：**gBCR 是缩放后的坐标**（决策 62），而这里的宽度要跟
 *  `--dock-w`、`window.innerWidth` 这些**布局空间**的数一起算。 */
export function railWidthNow() {
  var aside = document.querySelector('aside')
  if (aside === null) return 280
  return Math.round(aside.offsetWidth)
}
