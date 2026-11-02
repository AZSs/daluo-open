// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `age-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 相对时间（**逐字对 dsh ui-reference/src/client/locales.ts 的 time.* 六档**）：
 * 刚刚 / {n}分钟 / {n}小时 / {n}天 / {n}个月 / {n}年。
 * 改前我们写的是 4h / 1d / 2d（拉丁短单位）——与 dsh 并排看是两套读法（用户指出样式不像）。
 */
export function age(ms) {
  var s = (Date.now() - ms) / 1000
  if (s < 90) return '刚刚'
  if (s < 3600) return Math.round(s / 60) + '分钟'
  if (s < 86400) return Math.round(s / 3600) + '小时'
  if (s < 2592000) return Math.round(s / 86400) + '天'
  if (s < 31536000) return Math.round(s / 2592000) + '个月'
  return Math.round(s / 31536000) + '年'
}
