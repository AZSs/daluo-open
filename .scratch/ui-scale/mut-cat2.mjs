import { readFileSync, writeFileSync } from 'node:fs'
const p = 'packages/server/src/server.ts'
const src = readFileSync(p, 'utf8')
const from = '            applyActive(目标.id, 用户配置.providers ?? [])'
if (!src.includes(from)) { console.error('没找到 applyActive'); process.exit(3) }
writeFileSync(p, src.replace(from, '            void 目标'))
console.log('   已去掉热替换')
