// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `ref-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
export function activeAtToken(line, cursorCol) {
  var before = String(line).slice(0, cursorCol)
  var quoted = /(?:^|\s)(@"([^"]*))$/.exec(before)
  if (quoted) return { prefix: quoted[1], query: quoted[2], quoted: true }
  var plain = /(?:^|\s)(@([^\s]*))$/.exec(before)
  if (!plain) return undefined
  return { prefix: plain[1], query: plain[2], quoted: false }
}

/** 候选 → 插入文本。语法表示不了（控制字符/引号）就返回 undefined——**不插入**，别写出一个读不回的提及。 */
export function formatMention(cand, preserveQuote) {
  var path = cand.kind === 'directory' ? cand.path + '/' : cand.path
  if (/[\u0000-\u001f\u007f-\u009f"]/.test(path)) return undefined
  var quoted = preserveQuote === true || /\s/.test(path)
  if (!quoted) return '@' + path
  return cand.kind === 'directory' ? '@"' + path : '@"' + path + '"'
}
