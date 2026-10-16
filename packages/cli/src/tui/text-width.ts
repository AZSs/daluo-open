/**
 * 显示列宽与按宽裁剪（刀14 起）：**一处实现，两处消费**（状态栏 `status-bar.ts`、选择器 `dialog.ts`）。
 *
 * 为什么不各写一份：宽度这件事有个只在中文下才暴露的坑——`String.length` 数的是**码元**，
 * 而中日韩/全角/emoji 在终端里占**两列**。按 `.length` 裁出来的中文行会比屏幕上长一倍，
 * 于是 ink 把超宽行**硬折**，一个「一行读数」就把上面的输入区挤下去。两处各写一份，
 * 迟早只有一处记得这件事（本仓同族教训：口径散在入口必漂移）。
 */
import stringWidth from 'string-width'

/** 这个字符串在终端里占多少**列**（不是多少码元）。 */
export function displayWidth(text: string): number {
  return stringWidth(text)
}

/** 按显示列截断（加省略号）；装得下就**原样返回**（不加一个多余的 `…`）；`width <= 1` ⇒ 空串。 */
export function clipToWidth(text: string, width: number): string {
  if (displayWidth(text) <= width) return text
  if (width <= 1) return ''
  let out = ''
  let w = 0
  for (const ch of text) {
    const cw = displayWidth(ch)
    if (w + cw > width - 1) break
    out += ch
    w += cw
  }
  return `${out}…`
}
