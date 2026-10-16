// 一次性探针：用真实会话日志实测「每类事件」的字节口径（定「按类型可覆盖」表的依据）。
// 口径 = 与 serializeEvent 同一份「行字节数（不含换行）」——即最终落盘那一行。
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const DIR = '.daluo/sessions'
const files = readdirSync(DIR).filter((f) => f.endsWith('.jsonl'))
/** type -> { count, max, maxFile, maxLine, total } */
const agg = new Map()
let grandMax = 0
let grandMaxWhere = ''

for (const f of files) {
  const p = join(DIR, f)
  if (statSync(p).size === 0) continue
  const text = readFileSync(p, 'utf8')
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (l === undefined || l.trim() === '') continue
    const bytes = Buffer.byteLength(l, 'utf8')
    let type
    try {
      const raw = JSON.parse(l)
      type = typeof raw.type === 'string' ? raw.type : '(version-header)'
    } catch {
      type = '(unparsable)'
    }
    const a = agg.get(type) ?? { count: 0, max: 0, maxFile: '', maxLine: 0, total: 0 }
    a.count += 1
    a.total += bytes
    if (bytes > a.max) {
      a.max = bytes
      a.maxFile = f
      a.maxLine = i + 1
    }
    agg.set(type, a)
    if (bytes > grandMax) {
      grandMax = bytes
      grandMaxWhere = `${f}:${i + 1} (${type})`
    }
  }
}

const rows = [...agg.entries()].sort((x, y) => y[1].max - x[1].max)
console.log(`文件数 = ${files.length}`)
console.log(`全仓最大单事件 = ${grandMax} 字节  @ ${grandMaxWhere}`)
console.log('')
console.log('type'.padEnd(26) + 'count'.padStart(7) + 'max'.padStart(12) + 'avg'.padStart(10) + '  maxWhere')
for (const [type, a] of rows) {
  const avg = Math.round(a.total / a.count)
  console.log(
    type.padEnd(26) + String(a.count).padStart(7) + String(a.max).padStart(12) + String(avg).padStart(10) + `  ${a.maxFile}`,
  )
}
console.log('')
console.log('=== 超过 64 KiB 的类型 ===')
for (const [type, a] of rows) {
  if (a.max > 64 * 1024) console.log(`  ${type}: max=${a.max} (${(a.max / 1024).toFixed(1)} KiB) @ ${a.maxFile}:${a.maxLine}`)
}
