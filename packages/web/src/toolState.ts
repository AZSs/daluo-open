/**
 * **工具调用的显示状态**（`D-29`）——区分「真的在跑」与「进程没了、这条调用永远不会回」。
 *
 * ## 真实现场
 *
 * 重启软件后，会话最后一条是 `tool/intent` 而**没有 `tool/result`**（进程被杀在工具半路）。
 * 界面照 `state === 'running'` 渲染成「进行中」⇒ **永远转下去**，用户看到的是"发了没反应"。
 *
 * ## 判据口径
 *
 * 「运行中」必须是**两个条件同时成立**：投影说它在跑 **且** 这个会话此刻真的有一轮在跑。
 * 只满足前者 ⇒ **中断**（如实说"进程已退出，这条调用没有结果"）。
 */
export type 工具显示态 = 'ok' | 'err' | 'running' | 'interrupted'

export function 显示态(state: 'running' | 'done' | 'error', 干活中: boolean): 工具显示态 {
  if (state === 'running') return 干活中 ? 'running' : 'interrupted'
  if (state === 'error') return 'err'
  return 'ok'
}

/** 状态文案（界面与测试共用一处，避免两处各写一套中文）。 */
export function 状态文案(态: 工具显示态): string {
  switch (态) {
    case 'ok': return '完成'
    case 'err': return '失败'
    case 'running': return '进行中'
    case 'interrupted': return '中断'
  }
}
