import { readFileSync, writeFileSync } from 'node:fs'
const p = 'packages/server/src/server.ts'
const src = readFileSync(p, 'utf8')
// 定位「探测失败就记 failure」那一句（在 modelCatalog 里）
const at = src.indexOf('failure = error instanceof Error ? error.message : String(error)', src.indexOf('async function modelCatalog'))
if (at < 0) { console.error('没找到'); process.exit(3) }
const 行尾 = src.indexOf('\n', at)
writeFileSync(p, src.slice(0, at) + 'throw error' + src.slice(行尾))
console.log('   已把「记 failure」改成「整份抛」（失败不再隔离）')
