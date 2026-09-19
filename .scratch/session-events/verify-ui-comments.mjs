// 校验"注释还原"是否忠实：当前文件里带反引号的注释行，按**去转义键**（同时去掉 `\` 与 `` ` ``）去 HEAD 里找，
// 找到就逐字比。这是最强的证据——比"闸绿"强：闸只保证模板闭合，不保证注释文本没被改坏。
import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const p = 'packages/server/src/ui.ts'
const 现 = readFileSync(p, 'utf8').split('\n')
const 头 = execSync(`git show HEAD:${p}`, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n')

const 键 = (s) => s.replace(/[\\`]/g, '')
const 头图 = new Map()
for (const h of 头) {
  const k = 键(h)
  if (头图.has(k)) 头图.set(k, null)
  else 头图.set(k, h)
}

let 同 = 0
let 异 = 0
let 头里没有 = 0
const 样例异 = []
const 样例无 = []
for (const l of 现) {
  const t = l.trimStart()
  const 是注释 = t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')
  if (!是注释 || !l.includes('`')) continue
  const h = 头图.get(键(l))
  if (typeof h !== 'string') {
    头里没有 += 1
    if (样例无.length < 5) 样例无.push(l.trim().slice(0, 90))
    continue
  }
  if (h === l) 同 += 1
  else {
    异 += 1
    if (样例异.length < 5) 样例异.push(`现: ${l.trim().slice(0, 90)}\n        头: ${h.trim().slice(0, 90)}`)
  }
}
console.log(`带反引号的注释行：与 HEAD 逐字相同 ${同} | 不同 ${异} | HEAD 里没有 ${头里没有}`)
if (样例异.length) console.log('\n不同的样例：\n  ' + 样例异.join('\n  '))
if (样例无.length) console.log('\nHEAD 里没有的样例（本会话早几轮新加的注释，按规则另判）：\n  ' + 样例无.join('\n  '))
