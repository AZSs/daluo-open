#!/usr/bin/env node
/**
 * 摘录核对·**渲染层**（第三个独立实现）：用真浏览器解析页面，再把每个 `<pre>` 的**渲染文本**
 * 与出处标注的源码区间逐字比对。
 *
 * 为什么还要这一层：闸与 `.scratch/.../verify-excerpts.mjs` 都是**静态解析**原始 HTML——
 * 它们看不到「HTML 解析器实际吃掉了什么」。真跑里就撞过一次：`<pre>` 内未转义的 `Promise<string>`
 * 被解析成标签、那段文字在页面上**消失**。静态解析能靠 `<` 规则猜出来，渲染层则是**直接量**。
 *
 * 用法：node .scratch/daluo-self-review/verify-render.mjs <页面.html> [仓库根]
 * 依赖：Google Chrome（`--headless --dump-dom`，只读页面、不联网）。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const page = process.argv[2]
const root = process.argv[3] ?? process.cwd()
if (!page) {
  console.error('用法: verify-render.mjs <页面.html> [仓库根]')
  process.exit(2)
}

const decode = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&mdash;/g, '—')
    .replace(/&amp;/g, '&')

// 真渲染：--dump-dom 输出解析并序列化后的 DOM（等价于浏览器看到的结构）
const dom = execFileSync(CHROME, ['--headless', '--disable-gpu', '--no-sandbox', '--dump-dom', `file://${resolve(page)}`], {
  encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
})

const baseline = /commit\s*(?:<[^>]*>\s*)*([0-9a-f]{7,40})\b/i.exec(dom)?.[1]
const srcCache = new Map()
function readSource(rel) {
  if (srcCache.has(rel)) return srcCache.get(rel)
  let lines = null
  if (baseline) {
    try { lines = execFileSync('git', ['show', `${baseline}:${rel}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n') } catch { lines = null }
  }
  if (!lines) { try { lines = readFileSync(join(root, rel), 'utf8').split('\n') } catch { lines = null } }
  srcCache.set(rel, lines)
  return lines
}

const blockRe = /<span class="code-src">([^<]+)<\/span>[\s\S]*?<pre><code>([\s\S]*?)<\/code><\/pre>/g
console.log(`渲染核对 ${page}（基准 ${baseline ?? '工作树'}）`)

let n = 0, ok = 0
const bad = []
for (const m of dom.matchAll(blockRe)) {
  n += 1
  const src = decode(m[1]).trim()
  const rendered = decode(m[2]).replace(/\n+$/, '') // DOM 序列化后的文本 = 浏览器实际渲染的文本
  const mm = /^(.*?\.ts):(\d+)(?:\s*-\s*(\d+))?(?:\s*[（(][^）)]*[）)])?$/.exec(src)
  if (!mm) { bad.push({ src, why: '出处格式不是 路径:行' }); continue }
  const lines = readSource(mm[1])
  if (!lines) { bad.push({ src, why: '源文件不存在' }); continue }
  const range = lines.slice(Number(mm[2]) - 1, mm[3] ? Number(mm[3]) : Number(mm[2]))
  // 渲染文本里，每行（非空、非省略）都要能按序在源区间找到
  const missing = []
  let cursor = 0
  for (const line of rendered.split('\n')) {
    const t = line.trim()
    if (t === '' || /^(?:…|\.{3,}|\/\/\s*\.{3,})$/.test(t)) continue
    let hit = -1
    for (let i = cursor; i < range.length; i++) if (range[i].trim() === t) { hit = i; break }
    if (hit === -1) missing.push(t)
    else cursor = hit + 1
  }
  if (missing.length === 0) ok += 1
  else {
    bad.push({ src, why: `${missing.length} 行渲染文本与源码对不上` })
    console.log(`MISMATCH ${src}`)
    for (const t of missing.slice(0, 2)) console.log(`      渲染出（源区间内没有）: ${JSON.stringify(t.slice(0, 90))}`)
  }
}

console.log(`\n共 ${n} 块：渲染一致 ${ok}，不一致 ${bad.length}`)
if (bad.length > 0) { for (const b of bad) console.log(`  ${b.src} —— ${b.why}`); process.exit(1) }
