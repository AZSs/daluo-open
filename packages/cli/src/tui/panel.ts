/**
 * 可滚动文本面板（spec/tui.md 刀11）：**纯开窗/滚动算术**，不碰 React、不碰命令表。
 *
 * 为什么单独一层：面板与消息区都在「把一长串行按视口高度开窗」，但两者的锚点不同——
 * 消息区**默认吸底**（跟最新，见 `screen.ts` 的 `follow`），面板**默认吸顶**（帮助从第一条读起）。
 * 混成一份会立刻长出 `follow` 这种与面板无关的分支，所以这里只做面板要的那一半：
 * `top` 夹在 `[0, N-H]`，返回可见行与「上下各还有多少行」（状态栏据此提示）。
 */
export interface PanelWindow {
  /** 可见行（`lines.slice(top, top+height)`）。 */
  lines: string[]
  /** 实际生效的 `top`（已夹过）。 */
  top: number
  /** 上方还有多少行没显示。 */
  above: number
  /** 下方还有多少行没显示。 */
  below: number
}

/** 合法的最大 `top`（内容不足一屏时为 0——不许把短内容顶到列表下方）。 */
export function maxTop(count: number, height: number): number {
  return Math.max(0, count - Math.max(0, height))
}

/** 把 `top` 夹进 `[0, maxTop]`。非有限值（`NaN` / `±Infinity`）一律当 `0`——面板的「家」在顶端。 */
export function clampTop(top: number, count: number, height: number): number {
  const t = Number.isFinite(top) ? Math.trunc(top) : 0
  return Math.max(0, Math.min(t, maxTop(count, height)))
}

/**
 * 滚动：`delta` 为正向下（与消息区 `scrollByLines` 的符号约定相反——那里正数是向上看历史）。
 * 这里用直觉方向：↓ 就是往下走。
 */
export function scrollPanel(top: number, delta: number, count: number, height: number): number {
  return clampTop(top + delta, count, height)
}

/** 按 `top`/`height` 开窗（`top` 会先夹一次，所以调用方不必自己 clamp）。 */
export function panelWindow(lines: readonly string[], top: number, height: number): PanelWindow {
  const h = Math.max(0, height)
  const t = clampTop(top, lines.length, h)
  return {
    lines: h === 0 ? [] : lines.slice(t, t + h),
    top: t,
    above: t,
    below: Math.max(0, lines.length - t - h),
  }
}
