import { readFileSync, writeFileSync } from 'node:fs'

const p = 'packages/server/src/ui.ts'
const src = readFileSync(p, 'utf8')
const 目标 = "$('nav-plugins').onclick"
const at = src.indexOf(目标)
if (at < 0) { console.error('补丁没打上：找不到 nav-plugins 的接线'); process.exit(3) }
// 找到那一整行并删掉（模拟「只摆外观、忘了接线」）
const 行首 = src.lastIndexOf('\n', at) + 1
const 行尾 = src.indexOf('\n', at)
const 删掉 = src.slice(行首, 行尾)
writeFileSync(p, src.slice(0, 行首) + src.slice(行尾 + 1))
console.log('   补丁已打：删掉这一行 → ' + 删掉.trim())
