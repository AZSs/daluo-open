/**
 * **工具行折叠**（`D-24` 第十三刀，参照右栏/会话视图的折叠摘要）。
 *
 * 口径（用户 2026-11-28 选）：
 * - **默认折叠**：一轮里十几个已完成调用会按原文铺开，把回答挤出屏幕；
 * - **只藏「已完成」行**：进行中、失败、**中断**（进程退出留下的悬挂调用）一律强制可见——
 *   折叠掉正在跑或出了问题的那一行，就是另一种骗人；
 * - 摘要行照旧统计**全部**调用（折叠不改变"这一轮动了什么"），并标出折了几条；
 * - `+N −M` 只在本轮的文件变化数据**真的取到**时显示，取不到不编数字。
 */

/** 折叠所需的最小形状（与 `ThreadToolCallData` 兼容）。 */
export interface 可折叠调用 {
  readonly state: 'running' | 'done' | 'error'
}

export interface 折叠结果<T> {
  readonly 可见: readonly T[]
  /** 被折叠（隐藏）的已完成调用数；`0` = 没有可折叠的行（不必画切换按钮）。 */
  readonly 折叠数: number
}

/**
 * 算出这一批调用在「展开 / 折叠」下各自可见哪些行。
 * 折叠只隐藏 `state === 'done'`；`running`（含中断前的投影态）与 `error` 永远可见。
 */
export function 折叠可见<T extends 可折叠调用>(调用们: readonly T[], 展开: boolean): 折叠结果<T> {
  if (展开) return { 可见: 调用们, 折叠数: 0 }
  const 可见 = 调用们.filter((调用) => 调用.state !== 'done')
  return { 可见, 折叠数: 调用们.length - 可见.length }
}

/**
 * 本轮文件变化量（`+N −M`）。数据缺失、或增删都为 0 时返回空串——
 * 不显示「+0 −0」这种看起来像"没改动"的噪音。
 */
export function 变化量文案(改动: { readonly added: number; readonly removed: number } | undefined): string {
  if (改动 === undefined) return ''
  if (改动.added === 0 && 改动.removed === 0) return ''
  return `+${String(改动.added)} −${String(改动.removed)}`
}
