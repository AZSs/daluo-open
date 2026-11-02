// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `ime-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 输入法保护（对齐 dsh 的 input/editor/keymap.ts 三重判据）：**组合中的按键属于输入法**，我们一个都不吃。
 * 中文用户打「你好」按回车选词，此前会**直接把消息发出去**——中文产品的头号交互 bug。
 * 三重判据各挡一类引擎：isComposing（现代引擎）、keyCode === 229（老引擎在没有 isComposing 时的信号）、
 * 以及 compositionend 之后 10ms 的窗口（Safari 把收尾的那个 keydown 派发在 compositionend **之后**，
 * 那一刻 isComposing 已是 false，只靠前两条会漏）。
 */
export function enterAction(e, composingUntil, now) {
  if (isComposingKey(e, composingUntil, now)) return 'ime'
  if (e.key !== 'Enter' || e.shiftKey === true) return 'pass' // Shift+Enter 换行、其它键都不归这里
  if (e.repeat === true) return 'ignore' // 按住回车不许连发（↑↓ 不拦：按住扫候选是正常用法）
  return 'send'
}
/**
 * 这一下按键是不是**输入法组合中**（三重判据；终端输入与 composer 共用同一份规则）。
 * 终端那边尤其要紧：组合中若把键转发给 PTY，中文会打成拼音字母；而组合完成的文本走
 * 组合完成的文本走 compositionend（**不转发就一个字都进不去**——此前终端根本没有那条路）。
 */
export function isComposingKey(e, composingUntil, now) {
  return e.isComposing === true || e.keyCode === 229 || now < composingUntil
}
