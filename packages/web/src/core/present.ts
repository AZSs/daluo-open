// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `present-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
// 跨段引用补 import（判据改直接 import 后必需）：兜底摘要 toolSummary 在 tool-core 区段，
// 原页面里 present-core 与它同处一个作用域；模块化后从 tool 模块取同一份实现。
import { toolSummary } from './tool.ts'
/**
 * 工具卡的一行标题：**工具有话说就听工具的**（present.title，工具自己知道它在干什么），
 * 没给才退回「从参数猜」（toolSummary）。对齐 dsh：它的工具各自带 card/title，呈现层只管画。
 */
export function cardTitle(present, input) {
  if (present && typeof present.title === 'string' && present.title !== '') return present.title
  return toolSummary(input)
}
/** 工具卡上的小标签（kind）：没有就不显示——不拿工具名冒充「类型」。 */
export function cardKind(present) {
  return present && typeof present.kind === 'string' && present.kind !== '' ? present.kind : ''
}
