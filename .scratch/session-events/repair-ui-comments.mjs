// 修复我自己造成的破坏（两次脚本的叠加）：
//  ①strip-comment-backticks：把**转义的** `\`` 里的反引号也删了 ⇒ 留下孤立反斜杠 ⇒ 模板里出现非法转义；
//  ②fix-stripped-escapes：按"非法转义"逆变换，但`` \` ``后面若跟着合法转义字符（t/n/u…）就分不清，
//    于是把 `` `toLayoutRect` `` 这类还原成 `\toLayoutRect`（少一个反引号）。
//
// 本次：用**不敏感键**（去掉反引号与反斜杠）去 HEAD 里唯一匹配，只对**可疑行**动手：
//   可疑 = 纯注释行 且（反引号个数为奇数 或 含非法转义）。
// 只还原 HEAD 里存在的行；HEAD 里没有的（本会话早几轮新加的）另行报告，人工修。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const p = 'packages/server/src/ui.ts'
const 行 = readFileSync(p, 'utf8').split('\n')
const HEAD = execSync(`git show HEAD:${p}`, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n')

const 键 = (s) => s.replace(/[`\\]/g, '')
const 头索引 = new Map()
for (const h of HEAD) {
  const k = 键(h)
  if (头索引.has(k)) 头索引.set(k, null)
  else 头索引.set(k, h)
}

const 十六 = (c) => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
const 简易 = new Set(['n', 'r', 't', 'b', 'f', 'v', '0', '\\', '`', '$', "'", '"'])
const 合法转义 = (s, i) => {
  const 下 = s[i + 1]
  if (下 === undefined) return false
  if (简易.has(下)) return true
  if (下 === 'x') return 十六(s[i + 2]) && 十六(s[i + 3])
  if (下 === 'u') return s[i + 2] === '{' ? s.indexOf('}', i + 3) > i + 3 : 十六(s[i + 2]) && 十六(s[i + 3]) && 十六(s[i + 4]) && 十六(s[i + 5])
  return false
}
const 有非法转义 = (s) => {
  for (let i = 0; i < s.length; i++) if (s[i] === '\\' && !合法转义(s, i)) return true
  return false
}

let 还原 = 0
const 没救 = []
for (let i = 0; i < 行.length; i++) {
  const l = 行[i]
  const t = l.trimStart()
  if (!(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'))) continue
  const 可疑 = (l.split('`').length - 1) % 2 === 1 || 有非法转义(l)
  if (!可疑) continue
  const 原 = 头索引.get(键(l))
  if (typeof 原 === 'string') {
    行[i] = 原
    还原 += 1
  } else {
    没救.push(`${i + 1}: ${l.trim().slice(0, 100)}`)
  }
}
writeFileSync(p, 行.join('\n'))
console.log(`从 HEAD 还原了 ${还原} 行`)
if (没救.length > 0) {
  console.log(`\nHEAD 里没有、需要人工看的 ${没救.length} 行：`)
  for (const x of 没救) console.log('  ' + x)
}
