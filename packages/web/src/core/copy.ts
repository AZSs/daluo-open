// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `copy-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 消息头的时间戳：今天只给 HH:MM，今年给 M/D HH:MM，跨年才带年份——**当天的时间戳不该被年份噪音淹没**。
 * now 由调用方传入（纯函数里不读 Date，判据才能喂固定值；否则判据会随运行时刻漂）。
 */
export function stampOf(iso, now) {
  var d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  var two = function (n) { return (n < 10 ? '0' : '') + n }
  var hm = two(d.getHours()) + ':' + two(d.getMinutes())
  var sameYear = d.getFullYear() === now.getFullYear()
  var sameDay = sameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  if (sameDay) return hm
  if (sameYear) return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm
  return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate()
}
/**
 * 一条消息**能复制的东西**：只有正文文本。工具调用的参数与输出是**过程内容**，各自有卡片，不混进正文。
 * assistant 的多段文本按空行拼（与它在页面上被渲染成多块一致）。
 */
export function messageText(ev) {
  if (ev.type === 'message/user') return String(ev.content === undefined || ev.content === null ? '' : ev.content)
  var parts = []
  var src = ev.content || []
  for (var i = 0; i < src.length; i += 1) {
    var p = src[i]
    if (p.type === 'text' && p.text && p.text.trim() !== '') parts.push(p.text)
  }
  return parts.join(String.fromCharCode(10) + String.fromCharCode(10))
}
