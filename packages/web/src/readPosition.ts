/**
 * **读位恢复与上报的判定**（`D-17`）：记住「这条会话读到哪儿」。
 *
 * ## 为什么锚「回合窗口」而不是像素滚动位置
 *
 * 像素滚动位置是**渲染态**：字号、换行、图片高度、窗口宽度一变，同一个 scrollTop 指到的是另一条消息
 * （换个载体就更明显）。而「露出多少个回合」是**数据态** —— 同一个数字在任何载体上都指同一段历史。
 * 代价如实记：离开时正停在某个回合中间，回来时会落在**那个回合的起点**，不是精确到行。
 *
 * ## 为什么上报要节流
 *
 * 滚动一次就 POST 一次会把服务端写爆（每帧都可能触发）。节流到 1s，且**内容没变就不发**。
 */

/** 恢复时该用多少可见回合：夹在 [页大小, 总回合数] 之间；没记过就用页大小。 */
export function 恢复可见数(存位: { visible: number } | null, 总回合: number, 页大小: number): number {
  const 下限 = Math.max(1, 页大小)
  if (存位 === null) return 下限
  return Math.min(Math.max(下限, Math.floor(存位.visible)), Math.max(下限, 总回合))
}

/**
 * 锚点 seq = **窗口顶端那条**回合的 seq（`visible` 条从末尾往前数）。
 * 拿不到就返回 `null`（空会话 / 窗口比总回合还大时没有"顶端"可言）。
 */
export function 锚点seq(回合seq们: readonly number[], 可见数: number): number | null {
  if (回合seq们.length === 0) return null
  const 起 = Math.max(0, 回合seq们.length - Math.max(1, 可见数))
  return 回合seq们[起] ?? null
}

/** 上报节流：距上次上报不足 `间隔毫秒` 就不发。 */
export function 该上报(上次毫秒: number, 现在毫秒: number, 间隔毫秒 = 1000): boolean {
  if (上次毫秒 <= 0) return true
  return 现在毫秒 - 上次毫秒 >= 间隔毫秒
}

/** 值没变就不发（避免「停着不动也一直 POST」）。 */
export function 值得上报(上次: { seq: number; visible: number } | null, 现在: { seq: number; visible: number }): boolean {
  return 上次 === null || 上次.seq !== 现在.seq || 上次.visible !== 现在.visible
}
