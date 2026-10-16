// 一次性探针：实测各包的**跨包依赖边**（剥注释后扫 import 说明符）。
// 目的：判「现状是否已是合规 DAG」，以及公开入口（subpath exports）现状。
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const root = '/Users/zhangzhi/Documents/myproject/daluo'

/** 剥掉块注释与行注释（**保守**：不动字符串里的 //，宁可少剥也别错剥——本仓注释里满是 @daluo/*）。 */
function 剥注释(src) {
  let out = ''
  let i = 0
  let 态 = 'code' // code | line | block | sq | dq | tpl
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    if (态 === 'code') {
      if (c === '/' && n === '/') { 态 = 'line'; i += 2; continue }
      if (c === '/' && n === '*') { 态 = 'block'; i += 2; continue }
      if (c === "'") 态 = 'sq'
      else if (c === '"') 态 = 'dq'
      else if (c === '`') 态 = 'tpl'
      out += c; i++; continue
    }
    if (态 === 'line') { if (c === '\n') { 态 = 'code'; out += '\n' } i++; continue }
    if (态 === 'block') { if (c === '*' && n === '/') { 态 = 'code'; i += 2 } else i++; continue }
    // 字符串态：**逐字保留**（含闭合引号），否则说明符会被削掉
    out += c
    if (c === '\\') { out += n ?? ''; i += 2; continue }
    if ((态 === 'sq' && c === "'") || (态 === 'dq' && c === '"') || (态 === 'tpl' && c === '`')) 态 = 'code'
    i++; continue
  }
  return out
}

/** 抓所有 import/export 的说明符（含 import type / 副作用 / 动态 import / import('x') 类型位置）。 */
function 抓说明符(src) {
  const 出 = []
  for (const m of src.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)) 出.push(m[1])
  for (const m of src.matchAll(/(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)) 出.push(m[1])
  for (const m of src.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) 出.push(m[1])
  return 出
}

const pkgsDir = join(root, 'packages')
const 名到目录 = new Map()
for (const name of readdirSync(pkgsDir)) {
  try { const j = JSON.parse(readFileSync(join(pkgsDir, name, 'package.json'), 'utf8')); 名到目录.set(j.name, name) } catch {}
}

function 列ts(d) { const 出 = []; const 走 = (x) => { for (const e of readdirSync(x, { withFileTypes: true })) { const p = join(x, e.name); if (e.isDirectory()) 走(p); else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) 出.push(p) } }; 走(d); return 出 }

const 边 = new Map() // "fromPkg->toPkg" -> [{file,spec,子路径}]
const 全部子路径 = new Map() // toPkg -> Set(subpath)

for (const [pkg名, dir] of 名到目录) {
  const srcDir = join(pkgsDir, dir, 'src')
  let files = []
  try { files = 列ts(srcDir) } catch { continue }
  for (const f of files) {
    const code = 剥注释(readFileSync(f, 'utf8'))
    for (const spec of 抓说明符(code)) {
      const m = /^(@daluo\/[a-z]+)(\/[^'"]*)?$/.exec(spec)
      if (!m) continue
      const toPkg = 名到目录.get(m[1])
      if (!toPkg) { console.log('!! 未知包名', spec, 'in', relative(root, f)); continue }
      const key = `${dir}->${toPkg}`
      if (!边.has(key)) 边.set(key, [])
      边.get(key).push({ file: relative(root, f), spec })
      const 子 = m[2] ?? '.'
      if (!全部子路径.has(toPkg)) 全部子路径.set(toPkg, new Set())
      全部子路径.get(toPkg).add(子)
    }
  }
}

console.log('=== 包级依赖边（剥注释后）===')
for (const k of [...边.keys()].sort()) {
  const 例 = 边.get(k)
  console.log(`  ${k}  (${例.length} 处)  例: ${例[0].file}  ${例[0].spec}`)
}
console.log('\n=== 被引用的 subpath ===')
for (const [p, s] of 全部子路径) console.log(`  ${p}: ${[...s].sort().join(', ')}`)

console.log('\n=== 环检测 ===')
const 节点 = [...名到目录.values()]
const adj = new Map(节点.map((n) => [n, []]))
for (const k of 边.keys()) { const [a, b] = k.split('->'); adj.get(a)?.push(b) }
let 有环 = false
const 色 = new Map()
const dfs = (u) => { 色.set(u, 1); for (const v of adj.get(u) ?? []) { if (色.get(v) === 1) { console.log(`  环: ${u} -> ${v}`); 有环 = true } else if (!色.get(v)) dfs(v) } 色.set(u, 2) }
for (const n of 节点) if (!色.get(n)) dfs(n)
console.log(有环 ? '  有环 ✗' : '  无环 ✓')

console.log('\n=== 层序检查（层序: cosmokit,protocol < cordis < core < server < cli）===')
const 层 = { cosmokit: 1, protocol: 1, cordis: 2, core: 3, server: 4, cli: 5 }
let 越界 = 0
for (const k of [...边.keys()].sort()) { const [a, b] = k.split('->'); const ok = (层[a] ?? 99) > (层[b] ?? 99); if (!ok) { 越界++; console.log(`  越界: ${a}(${层[a]}) -> ${b}(${层[b]})`) } }
console.log(越界 === 0 ? '  层序合规 ✓' : `  越界 ${越界} 处 ✗`)

console.log('\n=== subpath 是否都在目标包 exports 里 ===')
for (const [p, s] of 全部子路径) {
  const dir = 名到目录.get(`@daluo/${p}`)
  const j = JSON.parse(readFileSync(join(pkgsDir, dir, 'package.json'), 'utf8'))
  const exp = j.exports ? Object.keys(j.exports) : []
  for (const sub of [...s].sort()) {
    const key = sub === '.' ? '.' : sub
    const ok = exp.includes(key) || (sub === '.' && exp.length === 0 && j.main)
    console.log(`  ${sub}  ->  ${p}.exports 有 ${key}? ${ok ? '✓' : '✗  (exports=' + JSON.stringify(exp) + ')'}`)
  }
}
