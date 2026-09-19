// 修复上一个脚本的过度清理：它把**已正确转义**的 `\`` 里的反引号也删了，留下孤立的反斜杠，
// 弄坏了既有注释的文本（那些行本来就是对的，check:templates 之前是绿的）。
//
// 判据：当前行（注释、无反引号）若能在 HEAD 版本里找到**唯一**一行 H 满足 "H 去掉反引号 == 当前行"，
// 就用 H 还原（说明这一行是被我删坏的原文本）；找不到就说明是我这轮新写的注释，保持去掉反引号。
import { readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const p = 'packages/server/src/ui.ts'
const 当前 = readFileSync(p, 'utf8').split('\n')
const HEAD = execSync(`git show HEAD:${p}`, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n')

// HEAD 里每行去掉反引号后的形态 → 原行（只保留唯一的）
const 索引 = new Map()
for (const h of HEAD) {
  const k = h.split('`').join('')
  if (k === h) continue // HEAD 那行本来就没有反引号，无关
  if (索引.has(k)) 索引.set(k, null) // 撞了就标为不可用，避免还原错行
  else 索引.set(k, h)
}

let 还原 = 0
for (let i = 0; i < 当前.length; i++) {
  const l = 当前[i]
  const t = l.trimStart()
  if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) {
    if (l.includes('`')) continue // 还有反引号的（新写的，且没被删过）跳过
    const 原 = 索引.get(l)
    if (typeof 原 === 'string') {
      当前[i] = 原
      还原 += 1
    }
  }
}
writeFileSync(p, 当前.join('\n'))
console.log(`还原了 ${还原} 行被误删反引号的既有注释`)
