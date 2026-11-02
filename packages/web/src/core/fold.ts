// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `fold-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/** 用时的人话：<1 分给秒，<1 小时给 3m12s，再长给 1h4m（对齐 dsh 的 Ran for 2m 34s 那种读法）。 */
/** 两位补零（dsh 的 pad2：'1分05秒' 而不是 '1分5秒'）。 */
export function pad2(n) { return (n < 10 ? '0' : '') + n }
export function fmtDuration(ms) {
  if (!(ms > 0)) return ''
  // **不足一秒不报**（floor 而不是 round）：900ms 写成「1秒」是把噪声当真话——这一行的用途是
  // 「刚才那步为什么慢」，亚秒级的时间对那个问题没有信息量。
  // 单位用 dsh 中文 locale 的写法（'{seconds}秒' / '{minutes}分{seconds}秒' / '{hours}小时…'）。
  var sec = Math.floor(ms / 1000)
  if (sec <= 0) return ''
  if (sec < 60) return sec + '秒'
  var min = Math.floor(sec / 60)
  if (min < 60) return min + '分' + pad2(sec % 60) + '秒'
  return Math.floor(min / 60) + '小时' + pad2(min % 60) + '分' + pad2(sec % 60) + '秒'
}
/**
 * 摘要文案：工具调用数 · 消息数 · 用时（**失败要点名**——否则折起来就把「炸过」藏了）。
 * 为什么补消息数与用时：dsh 折起来是「18 tool calls · 2 messages」，只说「18 个工具调用」看不出
 * 这回合产出多少（长回合里那个数才是"值得点开吗"的判断依据）；用时则是"刚才那步为什么慢"的线索。
 * 缺项**不占位**（消息数为 0 就不写「0 条消息」——空话比没有更烦）。
 */
export function turnSummary(total, failed, messages, elapsedMs) {
  if (total <= 0) return ''
  var text = total + ' 个工具调用'
  if (messages > 0) text += ' · ' + messages + ' 条消息'
  if (failed > 0) text += '（含 ' + failed + ' 个失败）'
  var dur = fmtDuration(elapsedMs)
  if (dur !== '') text += ' · ' + dur
  return text
}
/**
 * 折的口径（三条，都是「宁可摊开」的保守选择）：
 * ① **至少两个**工具调用才折——一个卡片本来就够紧凑，折了反而多一次点击；
 * ② **有失败不折**（同工具卡「失败默认展开」的既有约定：错误就该吵）；
 * ③ **检索跳中的那回合不折**——刚跳过去就被折起来等于没跳。
 */
export function shouldFold(total, failed, jumped, mode) {
  if (mode === 'expand') return false // 设置里选了「全摊开」：连失败都不折（用户明确要看过程）
  return total >= 2 && failed === 0 && jumped !== true
}
