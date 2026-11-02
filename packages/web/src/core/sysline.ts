// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `sysline-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 系统注入的前缀。**与 core 同源**（packages/core/src/session/trajectory.ts 的 CORRECTION_PREFIX，
 * 完成门用的就是它）——页面是独立字符串、import 不了 core，所以这里是一处**有判据钉住的复制**：
 * ui.test.ts 直接断言本常量与 core 导出的那个相等，谁改了而没改另一边就会红。
 */
export var SYSTEM_PREFIX = '[system '
/** 这条用户消息是 harness 自己追加的吗（完成门的 [system 纠正] 等）。 */
export function isSystemInjected(text) {
  return typeof text === 'string' && text.indexOf(SYSTEM_PREFIX) === 0
}
