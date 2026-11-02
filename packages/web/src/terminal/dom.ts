/**
 * 终端页的 **DOM 读取**（纯计算都在 `size.ts`/`screen.ts`；这里只负责摸真实元素）。
 *
 * 为什么单列一个文件：这些函数读 `window`/`getComputedStyle`，判据（无 jsdom）不碰它们；
 * 混进纯函数文件会让「可判」的边界变糊。
 */

/** 当前生效的缩放（页面根 `zoom: var(--ui-scale)`；取不到/非法 ⇒ 1）。 */
export function currentUiScale(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--ui-scale').trim()
  const value = Number(raw)
  return isFinite(value) && value > 0 ? value : 1
}

/** 正文区量出来的排版度量（像素都是**布局空间**；旧页 `syncTerminalSize` 读的是同一组）。 */
export interface TerminalMetrics {
  width: number
  height: number
  fontSize: number
  lineHeight: number
  scrollTop: number
  scale: number
}

/** 量一块终端正文区（`.tout`）。 */
export function measureTerminal(element: HTMLElement): TerminalMetrics {
  const style = getComputedStyle(element)
  const fontSize = parseFloat(style.fontSize)
  const lineHeight = parseFloat(style.lineHeight)
  return {
    width: element.clientWidth,
    height: element.clientHeight,
    fontSize: isFinite(fontSize) ? fontSize : 12,
    lineHeight: isFinite(lineHeight) ? lineHeight : 20,
    scrollTop: element.scrollTop,
    scale: currentUiScale(),
  }
}
