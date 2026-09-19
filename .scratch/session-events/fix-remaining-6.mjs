// 手工修剩下的 6 行：每行缺一个**开头的反引号**（被前面的清理脚本删成了孤立反斜杠）。
// 用脚本文件而不是 node -e：多行/带反引号的内容走 shell 一定会被吃掉（今天栽了 5 次）。
import { readFileSync, writeFileSync } from 'node:fs'

const p = 'packages/server/src/ui.ts'
let s = readFileSync(p, 'utf8')

const 修 = [
  ['dsh 那份是 \\text-align:right\\', 'dsh 那份是 `text-align:right`'],
  ['* \\toLayoutRect`', '* `toLayoutRect`'],
  ['一行的构造（\\role=menuitem`', '一行的构造（`role=menuitem`'],
  ['开关（\\role="switch"`）：语义先行', '开关（`role="switch"`）：语义先行'],
  ['（\\t.isConnected === false`', '（`t.isConnected === false`'],
  ['——\\value` 现在是', '——`value` 现在是'],
]
let 数 = 0
for (const [a, b] of 修) {
  if (!s.includes(a)) {
    console.log('没命中：' + JSON.stringify(a.slice(0, 40)))
    continue
  }
  s = s.replace(a, b)
  数 += 1
}
writeFileSync(p, s)
console.log(`修了 ${数} 行`)
