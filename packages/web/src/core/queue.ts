// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `queue-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 两种投递档位（spec/input-queue.md）：
 *   queued   = **排队**：这一回合跑完，它作为新一轮接着做（不打断正在做的事）；
 *   steering = **插话**：下一次 request 前就投进去（立刻改方向，正在做的事可能因此转向）。
 * 页面上必须**分得清**这两件事——措辞含糊会让人以为排队也能立刻生效。
 */
export function queueLabel(placement) { return placement === 'steering' ? '插话' : '排队' }
/** 待发项的一行文案：档位 + 内容（空内容不该出现：core 会拒）。 */
export function queueRowText(item) { return queueLabel(item.placement) + '：' + item.content }
