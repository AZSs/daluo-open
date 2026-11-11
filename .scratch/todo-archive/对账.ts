import { readFileSync } from 'node:fs'
import { 重算账本, type 账本计数 } from '../../scripts/check-ledger.ts'
/** 键顺序无关的规范化 */
function 规范(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(规范)
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return Object.fromEntries(Object.keys(o).sort().map((k) => [k, 规范(o[k])]))
  }
  return v
}
/** 全量条目数 = 各族之和（`S` 只是 S 族的那一簇，不是总数——第一版判据就错在这） */
const 总数 = (c: 账本计数) => Object.values(c.族).reduce((a, b) => a + b, 0)
const 勾选总数 = (c: 账本计数) => Object.values(c.族勾选).reduce((a, b) => a + b, 0)

const 前 = readFileSync('/tmp/TODO-before.md', 'utf8')
const 新 = readFileSync('/tmp/TODO-after.md', 'utf8')
const 归档 = readFileSync('TODO-archive/items-until-2026-10.md', 'utf8')
const a = 重算账本(前), b = 重算账本(新 + '\n' + 归档)
const 键 = new Set([...Object.keys(a), ...Object.keys(b)])
let 差 = 0
for (const k of 键) {
  const x = JSON.stringify(规范((a as any)[k])), y = JSON.stringify(规范((b as any)[k]))
  if (x !== y) { console.log(`✗ 差 ${k}:\n  前=${x}\n  后=${y}`); 差++ }
}
console.log(差 === 0 ? `★ 6 个字段全等（族/族勾选/S/S勾选/P0勾选/重复id，键序无关）` : `✗ ${差}/${键.size} 不等`)
console.log(`  条目 ${总数(a)} → 新 ${总数(重算账本(新))} + 归档 ${总数(重算账本(归档))} = ${总数(重算账本(新)) + 总数(重算账本(归档))}`)
console.log(`  勾选 ${勾选总数(a)} → 新 ${勾选总数(重算账本(新))} + 归档 ${勾选总数(重算账本(归档))} = ${勾选总数(重算账本(新)) + 勾选总数(重算账本(归档))}`)

// 变异①：归档文件删掉一条条目行 ⇒ 总数必须掉 1
const 一条 = /^- \[x\] \*\*G1-\d+\b.*$/mu
console.log(`\n变异① 锚点命中：${一条.test(归档)}`)
const 坏1 = 重算账本(新 + '\n' + 归档.replace(一条, ''))
console.log(`变异① 归档少一条 ⇒ 总数 ${总数(a)} vs ${总数(坏1)}`, 总数(坏1) === 总数(a) - 1 ? '★ 真红' : '✗ 没红')
// 变异②：新 TODO 里少留一组（模拟「搬完但没写进归档」）⇒ 总数必须掉
const 坏2 = 重算账本(新)
console.log(`变异② 只剩新 TODO（归档整份丢了）⇒ 总数 ${总数(坏2)}`, 总数(坏2) === 总数(a) - 562 ? '★ 真红（正好少 562 条 = 搬走量）' : `✗ 没红（少 ${总数(a) - 总数(坏2)}）`)
