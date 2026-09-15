#!/usr/bin/env node
/**
 * 摘录逐字核对（站点闸管不到的那一段）——**独立实现**，用于和闸交叉验证。
 *
 * 闸验的是「`.code-src` 指向的文件存在、行号在界内」+（新加的）「摘录正文与出处相符」。
 * 本脚本是第二份实现：同样的判据、不同的解码/匹配代码，避免"闸自己错、没人发现"。
 *
 * 判定三档：
 *   EXACT   —— 摘录与源区间逐字一致
 *   SUBSET  —— 摘录各行按序都能在区间里找到（允许页面用省略行略去中间部分）
 *   MISMATCH——有摘录行在区间里找不到 → 必须查（行号错，或正文被改写/编造）
 *
 * 基准感知：页面声明的基准 commit（页脚 `commit X`）优先——页面承诺的是「基于 X 的解读」，
 * 代码后来移动不算页面说谎。取不到该版本才退回工作树。
 *
 * 用法：node .scratch/daluo-self-review/verify-excerpts.mjs <页面.html> [仓库根]
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const page = process.argv[2]
const root = process.argv[3] ?? process.cwd()
if (!page) {
  console.error('用法: verify-excerpts.mjs <页面.html> [仓库根]')
  process.exit(2)
}

const decode = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&mdash;/g, '—')
    .replace(/&amp;/g, '&')

const html = readFileSync(page, 'utf8')
const baseline = /commit\s*(?:<[^>]*>\s*)*([0-9a-f]{7,40})\b/i.exec(html)?.[1]

const srcCache = new Map()
function readSource(rel) {
  if (srcCache.has(rel)) return srcCache.get(rel)
  let lines = null
  if (baseline) {
    try {
      lines = execFileSync('git', ['show', `${baseline}:${rel}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n')
    } catch { lines = null }
  }
  if (!lines) {
    try { lines = readFileSync(join(root, rel), 'utf8').split('\n') } catch { lines = null }
  }
  srcCache.set(rel, lines)
  return lines
}

const blockRe = /<span class="code-src">([^<]+)<\/span>[\s\S]*?<pre><code>([\s\S]*?)<\/code><\/pre>/g
console.log(`页面 ${page}${baseline ? `（基准 ${baseline}）` : '（未声明基准，按工作树）'}`)

let n = 0
let exact = 0
let subset = 0
const bad = []
for (const m of html.matchAll(blockRe)) {
  n += 1
  const src = decode(m[1]).trim()
  const excerpt = decode(m[2].replace(/<[^>]+>/g, '')).replace(/\n+$/, '')
  const mm = /^(.*?\.ts):(\d+)(?:\s*-\s*(\d+))?(?:\s*[（(][^）)]*[）)])?$/.exec(src)
  if (!mm) { bad.push({ src, why: '出处格式不是 路径:行' }); continue }
  const path = mm[1]
  const from = Number(mm[2])
  const to = mm[3] ? Number(mm[3]) : from
  const lines = readSource(path)
  if (!lines) { bad.push({ src, why: '源文件不存在' }); continue }
  const range = lines.slice(from - 1, to)
  if (excerpt === range.join('\n')) { exact += 1; console.log(`EXACT   ${src}`); continue }
  const missing = []
  let cursor = 0
  for (const el of excerpt.split('\n')) {
    if (el.trim() === '') continue
    let hit = -1
    for (let i = cursor; i < range.length; i++) if (range[i] === el) { hit = i; break }
    if (hit === -1) missing.push(el)
    else cursor = hit + 1
  }
  if (missing.length === 0) { subset += 1; console.log(`SUBSET  ${src}`); continue }
  console.log(`MISMATCH ${src}`)
  for (const el of missing.slice(0, 3)) console.log(`      摘录行（源区间内找不到）: ${JSON.stringify(el)}`)
  bad.push({ src, why: `${missing.length} 行对不上` })
}

console.log(`\n共 ${n} 块：EXACT ${exact} + SUBSET ${subset} = ${exact + subset} 通过，异常 ${bad.length}`)
if (bad.length > 0) {
  console.log('不通过的块：')
  for (const b of bad) console.log(`  ${b.src} —— ${b.why}`)
  process.exit(1)
}
