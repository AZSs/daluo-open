// @ts-nocheck —— 逐字移植：从 `packages/server/src/ui/page.js` 的 `command-core` 纯函数区段原样抽出
// （2026-11-02 迁移第 1 步）。**保持原样、不加类型标注**：这段的判据是行为等价（旧判据按标记切源码
// 求值，迁移后改为直接 import 同一批断言）；类型化是后续增量，不在「原样抽出」这一步顺手改代码。
// 约束不变：纯函数、不碰 DOM、不读浏览器全局。
/**
 * 实时区的**尾巴**：只留最新 N 个字符。理由不是省内存而是**省得没边**：`yes` 那种命令吐字符的
 * 速度不是客户端能选的，逐块 append 到一个文本节点上，几分钟就是几十 MB（页面直接卡死）。
 * 保留**最新**（人看的是「现在打到哪儿了」），旧的自然滑出去。
 */
export function 命令尾部(旧文本, 新文本, 上限) {
  var s = String(旧文本 === undefined || 旧文本 === null ? '' : 旧文本) + String(新文本 === undefined || 新文本 === null ? '' : 新文本)
  return s.length <= 上限 ? s : s.slice(s.length - 上限)
}
/**
 * 收场那一行**说清是谁停的**：用户停 ≠ 超时 ≠ 中断 ≠ 转后台 —— 模型据此做的事完全不同
 * （改小任务 / 问一句 / 看上层为什么收工 / 用 task_list 接着查）。
 */
export function 命令收场文案(帧) {
  var f = 帧 || {}
  if (typeof f.备注 === 'string' && f.备注 !== '') return String(f.备注)
  if (f.停止 === '用户') return '已停（你单独停的这一条）'
  if (f.停止 === '超时') return '超时（进程树已收）'
  if (f.停止 === '中断') return '已中断（上层在收工）'
  if (f.停止 === 'maxBuffer') return '输出超过上限，已收掉'
  return '结束' + (typeof f.退出码 === 'number' ? '（退出码 ' + f.退出码 + '）' : '')
}
