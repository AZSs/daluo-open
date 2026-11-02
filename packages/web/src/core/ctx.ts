// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `ctx-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 上下文占用百分比：**分子是最近一次请求的 prompt tokens**（那才是"这次送出去的上下文有多大"），
 * 分母是 provider 声明的窗口。取不到任一个 → null（**不画**，不猜一个数出来）。
 * 夹在 0–100：窗口配小了（或模型实际送了更多）时如实封顶，别印 137%。
 */
export function ctxPercent(used, window) {
  // **只吃数字**：Number(null) 是 0，拿 Number() 兜会把"没有窗口"变成"0% 占用"（判据当场抓到）
  if (typeof used !== 'number' || typeof window !== 'number') return null
  if (!isFinite(used) || !isFinite(window) || window <= 0 || used < 0) return null
  return Math.min(100, Math.round((used / window) * 100))
}
