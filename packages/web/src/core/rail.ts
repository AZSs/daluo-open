// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `rail-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 当前"在哪一轮"：给每轮用户消息相对滚动容器的顶坐标，返回最后一条**已经滚到视口顶之上**的轮次下标。
 * 空数组 → -1（没有回合就不该有 active）；滚到最顶 → 0；滚过最后一轮 → 最后一轮的下标。
 * 为什么按"顶"而不是"可见"：刻度表示的是**读到这里了**，与 dsh 的"active mark 自居中"同一语义。
 * 那个 +1 是给浏览器子像素取整留的余量（严格小于等于 scrollTop 在 0.4px 误差下会漏一格）。
 */
export function activeTurnIndex(tops, scrollTop) {
  if (!tops || tops.length === 0) return -1
  var i = 0
  while (i + 1 < tops.length && tops[i + 1] <= scrollTop + 1) i += 1
  return i
}
/** 回到底部那颗浮标要不要出现：**没得滚**（内容没溢出）或**已经在底部**都不出现。 */
export function shouldShowToBottom(atBottomNow, hasOverflow) {
  return hasOverflow === true && atBottomNow !== true
}
