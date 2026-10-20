/**
 * **把命中词标出来**（`spec/tui.md` 刀83）：给一行带样式的文本里那个子串上反色。
 *
 * 为什么要有：`Ctrl+F`（刀82）把人送到了那一行，但屏上没有任何东西说「这个词是你要找的」——
 * 一行 40 个字里要自己扫一遍。搜索的标配是「命中处高亮」，这一刀只补这一格。
 *
 * 为什么不能直接 `line.replace(词, chalk.bgYellow(词))`：`line` 里有**词法着色**留下的 SGR
 * （`● ` 的标记色、markdown 代码块的高亮），那个 `replace` 会把整行的样式序列与可见字符的对齐搞乱
 * ——最直接的两个后果：① 换进去的串里包含 `\u001b`，长度一变，外层按 `displayWidth` 折行的地方全错；
 * ② 原串中落在区间内的 `\u001b[0m`（重置）会把反色关掉，命中处的后半截又变回原样。
 *
 * 所以这里做的是**在可见字符的坐标上**插两个序列，而不是替换文本：
 * - 只认 `\u001b[...m`（SGR）——`bodyLines` 的输出里没有别的 ANSI 家族；
 * - 区间内遇到 `\u001b[0m` **补回反色**（重置是全清，反色也跟着没了）；
 * - 大小写不敏感（与 `matchBody` 同一口径）；**只标第一处**（一行里同一个词出现多次时，
 *   标第一个就够定位，全标反而把那一行刷成一片）。
 */
import { 去Sgr } from './text-width.ts'

const 反色开 = '\u001b[7m'
const 反色关 = '\u001b[27m'

/**
 * `line` 里第一处 `词` 包上反色；没有命中就**原样返回**（同一个引用也不用换）。
 *
 * 返回值里可见字符一个不多、一个不少——宽度不变量（`displayWidth`）因此保持不变，外层照旧可以
 * 按宽折行/裁剪而不会「因为高亮而多折一行」。
 */
export function highlightMatch(line: string, 词: string): string {
  const q = 词.trim().toLowerCase()
  if (q === '' || line === '') return line
  // **按码点**找，不用 `String.indexOf`：后者给的是 UTF-16 下标，而下面的遍历是按码点计数的
  // ——`中🙂MARK文` 里 `🙂` 占两个 UTF-16 单元，混用就会把反色插在 `M` 后面（实测错位两格）。
  const 净字 = [...去Sgr(line).toLowerCase()]
  const 词字 = [...q]
  let 起 = -1
  for (let i = 0; i + 词字.length <= 净字.length && 起 < 0; i++) {
    if (词字.every((c, j) => 净字[i + j] === c)) 起 = i
  }
  if (起 < 0) return line
  const 止 = 起 + 词字.length

  let out = ''
  let 可见 = 0
  let 开着 = false
  // 逐个 token 走：SGR 整段吞、其余按**码点**计一个可见字符（中文/emoji 各算一个位置）。
  for (let i = 0; i < line.length;) {
    if (line[i] === '\u001b') {
      const m = /^\u001b\[[0-9;]*m/u.exec(line.slice(i))
      if (m !== null) {
        out += m[0]
        i += m[0].length
        // `\u001b[0m` = 全重置：反色也被清掉，正在高亮的那一段要重新打开。
        if (开着 && m[0] === '\u001b[0m') out += 反色开
        continue
      }
    }
    const 字 = String.fromCodePoint(line.codePointAt(i)!)
    if (可见 === 起) {
      out += 反色开
      开着 = true
    }
    out += 字
    可见 += 1
    if (可见 === 止 && 开着) {
      out += 反色关
      开着 = false
    }
    i += 字.length
  }
  // 词跑到行尾（`止 === 可见` 那一步已经收过，这里兜「行尾没有更多字符」的情况）
  if (开着) out += 反色关
  return out
}
