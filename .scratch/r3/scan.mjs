// R3 取源：统计 server.ts 里每个 `json(<status>, …)` 的响应体有没有 `code`（按大括号配对精确切）。
// 结论写进 spec/web-errors.md 的 Problem Statement —— 断言先取源，不凭印象。
import { readFileSync } from 'node:fs'

const src = readFileSync('packages/server/src/server.ts', 'utf8')
let i = 0
const 统计 = new Map() // status -> { 总, 无码 }
let 无码样例 = []
while (true) {
  const at = src.indexOf('json(', i)
  if (at === -1) break
  i = at + 5
  // 必须紧邻数字（排除 `readJsonObject(` 之类以及 json( 的其它写法）
  const m = /^(\d{3})\s*,\s*/.exec(src.slice(at + 5, at + 5 + 12))
  if (!m) continue
  const status = Number(m[1])
  if (status < 400) continue
  const 体起 = at + 5 + m[0].length
  if (src[体起] !== '{') continue // 非对象体的错误响应（若存在，单独列出）
  // 大括号配对（跳过字符串里的括号）
  let 深 = 0
  let j = 体起
  let 串 = null
  for (; j < src.length; j += 1) {
    const c = src[j]
    if (串 !== null) {
      if (c === '\\') j += 1
      else if (c === 串) 串 = null
      continue
    }
    if (c === "'" || c === '"' || c === '`') { 串 = c; continue }
    if (c === '{') 深 += 1
    else if (c === '}') { 深 -= 1; if (深 === 0) break }
  }
  const 体 = src.slice(体起, j + 1)
  const 有码 = /\bcode\s*:/.test(体)
  const 行 = src.slice(0, at).split('\n').length
  const 记 = 统计.get(status) ?? { 总: 0, 无码: 0 }
  记.总 += 1
  if (!有码) { 记.无码 += 1; 无码样例.push(`${行}: json(${status}, ${体.replace(/\s+/g, ' ').slice(0, 70)}…)`) }
  统计.set(status, 记)
}
// 非对象体的错误响应（`json(4xx, '…')` 之类）：单独报
const 非对象 = [...src.matchAll(/json\((\d{3}),\s*([^ {'"`\d])/g)].filter((m) => Number(m[1]) >= 400)
for (const [s, v] of [...统计].sort((a, b) => a[0] - b[0])) console.log(`${s}: 共 ${v.总}，无 code ${v.无码}`)
const 总 = [...统计.values()].reduce((a, v) => a + v.总, 0)
const 无 = [...统计.values()].reduce((a, v) => a + v.无码, 0)
console.log(`合计：错误响应 ${总}，无 code ${无}；非对象体的错误响应 ${非对象.length}`)
console.log('无码样例（前 8 条）：')
for (const s of 无码样例.slice(0, 8)) console.log('  ' + s)
