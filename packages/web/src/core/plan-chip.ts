// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `plan-chip-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 会话头的「计划模式」显示态：**只认日志里最后一条 plan/mode**——fold 的 state.planMode 是同一条规则
 * （last-wins，见 session/fold.ts 的 case 'plan/mode'），这里不另立真相。
 *
 * **字段名从事件契约来**：PlanModeSchema 是 { type, active }，**不是** planMode/on/state。
 * 2026-09-18 第一版写成 ev.planMode ⇒ 恒为 undefined ⇒ 芯片永远不亮、metaOf 永远报「关」——
 * 而当时的判据是**字符串匹配**（源码里确实写着那几行），全绿。所以这一段的判据必须**回放真事件形状**。
 */
export function planChipNext(prev, ev) {
  if (!ev || ev.type !== 'plan/mode') return prev === true
  return ev.active === true
}
