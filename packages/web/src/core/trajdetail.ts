// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `trajdetail-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 按格类型给页签集（逐条对 dsh 'detailTabs'，**只保留我们有数据能填的**）：
 * - 工具往返：概述 / 参数（有入参才给）/ 结果（有输出才给）/ 计时；
 * - 文本与元数据：概述 / 预览（有正文才给）/ 原始内容。
 * **没有数据的页签一律不给**（dsh 有 Schema、来源、差异——我们的投影不带工具 schema、
 * 不带注入来源，点了就是空壳，所以不给）。判据拿真输入跑这个函数。
 */
export function detailTabsOf(r) {
  if (r.kind === 'tool-call') {
    var tool = [{ id: 'overview', label: '概述' }]
    if (r.hasInput === true) tool.push({ id: 'input', label: '参数' })
    if (r.hasOutput === true) tool.push({ id: 'output', label: '结果' })
    tool.push({ id: 'timing', label: '计时' })
    return tool
  }
  var tabs = [{ id: 'overview', label: '概述' }]
  if (r.text !== '') tabs.push({ id: 'rendered', label: '预览' })
  tabs.push({ id: 'raw', label: '原始内容' })
  return tabs
}
