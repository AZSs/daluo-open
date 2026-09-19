import { readFileSync } from 'node:fs'

/**
 * 迁移前的形状勘察：把 server.ts 里**顶层派发 if**（6 空格缩进、条件含 url.pathname）逐条列出。
 * 需要它来定转换策略的三件事：①同 (方法,路径) 是否有多条（if 链靠顺序，表只能命中一条 ⇒ 必须合并）；
 * ②条件里有没有**额外谓词**（如 url.searchParams.get('grouped') === '1' ⇒ 得留在体内当守卫）；
 * ③体是块还是单语句（决定怎么切边界）。
 */
const src = readFileSync('packages/server/src/server.ts', 'utf8')
const lines = src.split('\n')

/** 跳过字符串/注释地扫一行，返回该行末尾的深度变化（粗扫：只统计 { } ( ) [ ] 的净变化，忽略引号内）。 */
function 净深度(line) {
  let d = 0
  let 引号 = null
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]
    if (引号 !== null) {
      if (c === '\\') { i += 1; continue }
      if (c === 引号) 引号 = null
      continue
    }
    if (c === "'" || c === '"' || c === '`') { 引号 = c; continue }
    if (c === '/' && line[i + 1] === '/') break
    if (c === '{') d += 1
    else if (c === '}') d -= 1
  }
  return d
}

const 行 = []
for (let i = 0; i < lines.length; i += 1) {
  const l = lines[i]
  if (!/^ {6}if \(.*url\.pathname ===/.test(l)) continue
  // 条件：从 if ( 到与之配对的 )
  let 深 = 0
  let j = l.indexOf('if (') + 3
  let 条 = ''
  let 起 = i
  let 扫行 = i
  let 结 = false
  while (!结 && 扫行 < lines.length) {
    const cur = lines[扫行]
    const from = 扫行 === i ? j : 0
    for (let k = from; k < cur.length; k += 1) {
      const c = cur[k]
      if (c === '(') 深 += 1
      else if (c === ')') { 深 -= 1; if (深 === 0) { 结 = true; 条 = cur.slice(from, k + 1); break } }
    }
    if (!结) { 条 += (扫行 === i ? '' : '\n') + cur.slice(扫行 === i ? j : 0) }
    扫行 += 1
  }
  const 条件 = (扫行 > i ? lines.slice(i, 扫行).join(' ') : 条).trim()
  const 方法们 = [...条件.matchAll(/method === '([A-Z]+)'/g)].map((m) => m[1])
  const 路径们 = [...条件.matchAll(/url\.pathname === '([^']*)'/g)].map((m) => m[1])
  // 额外谓词：条件里除了 method/pathname 之外的比较
  const 谓词 = 条件.replace(/method === '[A-Z]+'/g, '').replace(/url\.pathname === '[^']*'/g, '')
    .replace(/[()&|!=\s]+/g, ' ').trim()
  // 体的形状
  const 首行 = lines[扫行 - 1] ?? ''
  const 块 = /\)\s*\{$/.test(首行) || /\)\s*\{$/.test(lines[扫行] ?? '')
  行.push({ 第: i + 1, 方法: 方法们.join('/') || 'ANY', 路径: 路径们.join(' | '), 谓词: 谓词 === '' ? '-' : 谓词.slice(0, 40), 形: 块 ? 'block' : 'single' })
}

console.log('顶层派发分支：' + 行.length + ' 条\n')
for (const r of 行) console.log(String(r.第).padStart(5) + '  ' + r.方法.padEnd(9) + r.路径.padEnd(34) + r.形.padEnd(8) + r.谓词)
console.log('\n=== 同 (方法,路径) 撞车的 ===')
const 计数 = new Map()
for (const r of 行) { const k = r.方法 + ' ' + r.路径; 计数.set(k, (计数.get(k) ?? 0) + 1) }
for (const [k, n] of 计数) if (n > 1) console.log('  ' + k + ' ×' + n)
