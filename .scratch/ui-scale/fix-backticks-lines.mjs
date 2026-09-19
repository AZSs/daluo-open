import { readFileSync, writeFileSync } from 'node:fs'

/**
 * 只修**指定行**上未转义的反引号（逃逸范围最小化：上一次那个"全文修"的脚本把模板收尾也转了，结构当场破）。
 * 行号由调用方从扫描器读数里给（扫描器只认「模板内部」，不与收尾/开头的反引号混淆）。
 */
const p = 'packages/server/src/ui.ts'
const 行号 = process.argv.slice(2).map(Number)
if (行号.length === 0) { console.error('用法：node fix-backticks-lines.mjs <行号...>'); process.exit(3) }
const BS = String.fromCharCode(92)
const BT = String.fromCharCode(96)
const 行 = readFileSync(p, 'utf8').split('\n')
for (const n of 行号) {
  const i = n - 1
  if (i < 0 || i >= 行.length) { console.error('行号越界：' + n); process.exit(3) }
  const 原 = 行[i]
  let 新 = ''
  for (let j = 0; j < 原.length; j += 1) {
    if (原[j] === BT && 原[j - 1] !== BS) 新 += BS + BT
    else 新 += 原[j]
  }
  if (新 === 原) { console.error('第 ' + n + ' 行没有未转义的反引号（行号漂了？）'); process.exit(3) }
  行[i] = 新
  console.log('修 ' + n + ' 行：' + 原.trim().slice(0, 70))
}
writeFileSync(p, 行.join('\n'))
