import { readFileSync } from 'node:fs'

const s = readFileSync('packages/server/src/ui.ts', 'utf8')
const BT = String.fromCharCode(96) // 反引号
const BS = String.fromCharCode(92) // 反斜杠
const start = s.indexOf('export const UI_JS')
const startLine = s.slice(0, start).split('\n').length
let end = -1
for (let i = start + 10; i < s.length; i += 1) {
  if (s[i] === BT && s[i - 1] === '\n') { end = i; break }
}
console.log('UI_JS 起 ' + startLine + ' 行，模板收尾在 ' + s.slice(0, end).split('\n').length + ' 行')
const body = s.slice(start, end)
body.split('\n').forEach((l, i) => {
  for (let j = 0; j < l.length; j += 1) {
    if (l[j] !== BT) continue
    if (l[j - 1] === BS) continue // 已转义
    console.log('  未转义反引号 @' + (startLine + i) + ' :: ' + l.slice(0, 130))
    break
  }
})
