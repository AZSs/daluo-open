// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `stats-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/** 人话 token 数（对齐 dsh 的 297K 那种读法；小于 1000 给原数）。 */
export function fmtTokens(n) {
  if (!(n > 0)) return '0'
  if (n < 1000) return String(n)
  if (n < 1000000) return (n / 1000).toFixed(n < 10000 ? 1 : 0) + 'K'
  return (n / 1000000).toFixed(1) + 'M'
}
/**
 * 统计胶囊（对齐 dsh StatsPills 的两枚）：左「n 轮 · m 步」、右「X tok · 缓存命中%」。
 * **缺项不占位**、**空会话给空数组**（不画空壳）：
 * - 轮 = 真人说的话（系统注入不算——与轨迹投影同一口径）；
 * - 步 = 工具结果的条数（一次调用算一步）；
 * - 缓存命中率**只在 provider 回过 cachedTokens 时才写**（没拿到就不编）；
 * - **不做 tok/s**：日志里没有 per-request 的时间戳，"速率"只能靠猜——
 *   要么把整段对话的空闲时间算进去（低得离谱），要么凭空取数（那是假数字）。
 *   要它得先让 request 事件带时间，属另一笔（spec/web-ui.md 决策 14 记了这条取舍）。
 */
export function statPills(s) {
  // 没轮也没步（空会话/从中段跳进来的视图）就没有可描述的意义——整行不画（同旧 statLine 的守卫）
  if (s.turns <= 0 && s.steps <= 0) return []
  var pills = []
  var left = []
  if (s.turns > 0) left.push(s.turns + ' 轮')
  if (s.steps > 0) left.push(s.steps + ' 步')
  pills.push(left.join(' · '))
  var total = s.promptTokens + s.completionTokens
  if (total > 0) {
    var right = fmtTokens(total) + ' tok'
    if (s.cachedTokens !== null && s.promptTokens > 0) {
      right += ' · 缓存命中 ' + Math.round((s.cachedTokens / s.promptTokens) * 100) + '%'
    }
    pills.push(right)
  }
  return pills
}
