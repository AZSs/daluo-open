// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `usage-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * token 数的紧凑读法：'18200 → 18.2K'、'950 → 950'、'1500000 → 1.5M'。
 * 对齐 dsh 的动作行（它写 'Usage 18.2K tok'）——四位以上还写全数字会把这一行撑长，
 * 而这一行是"扫一眼"用的，不是精确账面（精确值在统计行里）。
 */
export function compactTokens(n) {
  var v = Number(n)
  if (!isFinite(v) || v <= 0) return '0'
  if (v < 1000) return String(Math.round(v))
  if (v < 100000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'K'
  if (v < 1000000) return Math.round(v / 1000) + 'K'
  return (v / 1000000).toFixed(1).replace(/\.0$/, '') + 'M'
}
