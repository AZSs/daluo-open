// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `jobs-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 状态 → 词（与工具层「任务清单」那支的统一词表同口径：bash 那侧叫 stopped，页面也说「已停止」）。
 * **认不出的状态也回一个词**（「未知」）——页面不许把行画成空白。
 */
export function taskStatusLabel(status) {
  if (status === 'running') return '运行中'
  if (status === 'completed') return '已完成'
  if (status === 'stopped') return '已停止'
  if (status === 'error') return '失败'
  return '未知'
}
/** 起跑到现在多久（人话：秒/分/时）；时间是坏值时给空串（不画 NaN）。 */
export function taskElapsed(startedAt, nowMs) {
  var start = Date.parse(String(startedAt))
  if (!isFinite(start)) return ''
  var s = Math.max(0, Math.round((nowMs - start) / 1000))
  if (s < 60) return s + 's'
  if (s < 3600) return Math.round(s / 60) + 'm'
  return Math.round(s / 3600) + 'h'
}
