// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `term-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/** 输出文本的**页面侧**上限：超了从前面丢（服务端的回滚还在，重开这页读得回来）。 */
export var TERM_PAGE_MAX_CHARS = 200 * 1024
/** 追加之后要不要把视图钉到底：**用户往上翻了就别抢他的滚动**（差 8px 内才算"在底部"）。 */
export function termPinned(scrollTop, clientHeight, scrollHeight) {
  return scrollTop + clientHeight >= scrollHeight - 8
}
/** 超出上限时该丢多少字符（从头丢到进界；没超就是 0）。 */
export function termTrimLength(text, max) {
  return text.length <= max ? 0 : text.length - max
}
