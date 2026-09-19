// 把 ui.ts 里**纯注释行**里的反引号去掉（代码里的模板字面量一律不碰）。
//
// 为什么要这个：`UI_JS` / `uiHtml` 是模板字面量，注释里的反引号会把模板提前闭合
// （check:templates 会精确报出"第 N 行就闭合了"）。本会话我在同一个坑上栽了 5 次，
// 逐个等闸报太慢——一次清完。
import { readFileSync, writeFileSync } from 'node:fs'

const p = 'packages/server/src/ui.ts'
const 行 = readFileSync(p, 'utf8').split('\n')
let 改 = 0
const 明细 = []
for (let i = 0; i < 行.length; i++) {
  const l = 行[i]
  if (!l.includes('`')) continue
  const t = l.trimStart()
  const 是纯注释行 = t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')
  if (!是纯注释行) continue
  const 后 = l.split('`').join('')
  行[i] = 后
  改 += 1
  明细.push(`${i + 1}: ${t.slice(0, 70)}`)
}
writeFileSync(p, 行.join('\n'))
console.log(`清理了 ${改} 行纯注释里的反引号：`)
for (const d of 明细) console.log('  ' + d)
