// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `todo-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 进度计数（dsh TodoPanel 的 progressLabel + 中文 locale 'todo.progress.*'）：
 * 'N 已完成 · M 进行中 · K 待处理'，**零的一项不写**（非空清单至少留一项）。
 * 分隔符是 dsh 原文的 **U+2002 空格 + '·' + U+2002**（ASCII 空格连写会被 HTML 吃掉）。
 */
export function todoProgress(todos) {
  var done = 0, active = 0
  ;(todos || []).forEach(function (t) {
    if (t && t.status === 'completed') done += 1
    else if (t && t.status === 'in_progress') active += 1
  })
  var pending = (todos || []).length - done - active
  var parts = []
  if (done > 0) parts.push(done + ' 已完成')
  if (active > 0) parts.push(active + ' 进行中')
  if (pending > 0) parts.push(pending + ' 待处理')
  return parts.join(' · ')
}
