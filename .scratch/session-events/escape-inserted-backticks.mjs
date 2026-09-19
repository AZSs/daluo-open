// 上一步我用手工插入的是**裸**反引号，但那 7 行都在 uiHtml/UI_JS 模板体里 ⇒ 必须写成 `\``。
// （check:templates 精确报出"第 788 行就闭合了"。教训：这类修复的正解是**转义**，不是删掉反引号——两头的坑我都踩了。）
import { readFileSync, writeFileSync } from 'node:fs'

const p = 'packages/server/src/ui.ts'
let s = readFileSync(p, 'utf8')

// 每对是：[我插入的裸反引号文本, 应该写成的转义形态]
const 对 = [
  ['`role="switch"` 语义先行，样式只是外衣 */', '\\`role="switch"\\` 语义先行，样式只是外衣 */'],
  ['dsh 那份是 `text-align:right`', 'dsh 那份是 \\`text-align:right\\`'],
  ['* `toLayoutRect`', '* \\`toLayoutRect\\`'],
  ['一行的构造（`role=menuitem`', '一行的构造（\\`role=menuitem\\`'],
  ['开关（`role="switch"`）：语义先行', '开关（\\`role="switch"\\`）：语义先行'],
  ['（`t.isConnected === false`', '（\\`t.isConnected === false\\`'],
  ['——`value` 现在是', '——\\`value\\` 现在是'],
]
let 数 = 0
for (const [a, b] of 对) {
  if (!s.includes(a)) {
    console.log('没命中：' + JSON.stringify(a.slice(0, 40)))
    continue
  }
  s = s.replace(a, b)
  数 += 1
}
writeFileSync(p, s)
console.log(`补了 ${数} 行的转义`)
