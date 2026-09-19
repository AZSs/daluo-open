import { readFileSync, writeFileSync } from 'node:fs'
const p = 'packages/server/src/ui.ts'
const 行 = readFileSync(p, 'utf8').split('\n')
const 插入 = [
  { 找: 'opt.dataset.provider = g.id', 加: 'opt.dataset.providerName = g.name' },
  { 找: "opt.dataset.provider = ''", 加: "opt.dataset.providerName = ''" },
]
for (const { 找, 加 } of 插入) {
  const at = 行.findIndex((l) => l.includes(找))
  if (at < 0) { console.error('没找到：' + 找); process.exit(3) }
  const 缩进 = 行[at].match(/^\s*/)[0]
  const 换行 = 行[at].endsWith('\r') ? '\r' : ''
  行.splice(at + 1, 0, 缩进 + 加 + 换行)
}
writeFileSync(p, 行.join('\n'))
console.log('已插入 providerName 两处')
