// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `order-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 把 names[from] 挪到 to 位置，返回**新数组**（不改原数组——调用方要拿它发给服务端）。
 * from/to 越界或相等时返回原样的副本（拖到自己身上就是没动，不该产生一次写）。
 */
export function reorderNames(names, from, to) {
  var out = names.slice()
  if (from < 0 || to < 0 || from >= out.length || to >= out.length || from === to) return out
  var moved = out.splice(from, 1)[0]
  out.splice(to, 0, moved)
  return out
}
