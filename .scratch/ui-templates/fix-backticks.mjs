#!/usr/bin/env node
/**
 * ui.ts 的**模板体检**（两处模板字面量：`<style>…</style>` 与 `UI_JS`）：
 * ①把模板内部的裸反引号机械换成单引号（提前闭合模板）；
 * ②把**发出去的字符串导出来跑一次语法检查**——这是最有用的那一步：模板里写 `'\n'` 会被外层模板
 *   煮成**真换行**、写 `\/` 会被煮成一个裸斜杠，两者都能让 `tsc` 全绿而页面静静坏掉
 *   （2026-09-17 一天内：反引号 3 次、`\/` 1 次、`'\n'` 1 次）。
 *
 * 为什么存在这个脚本：`<style>…</style>` 与 `UI_JS` 都是 TS 模板字面量，写注释时顺手打的反引号
 * 会把模板**提前闭合**（`tsc` 报一堆莫名其妙的 TS1005/TS1443）。这个坑 2026-09-17 一天内栽了 **3 次**
 * （其中一次我的"手工清理"还把两端定界符也吃掉了，等于把模板弄没了）。
 * 所以：**改完 ui.ts 立刻跑它**，比读 tsc 报错快。
 *
 * 用法：node .scratch/ui-templates/fix-backticks.mjs [--check]
 *   --check 只报告不修改（退出码 1 = 有裸反引号）
 */
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = 'packages/server/src/ui.ts'
const src = readFileSync(FILE, 'utf8')

/** 在 [from,to) 区间里把不在 `${…}` 内的反引号换成单引号；跳过 keep 集合里的下标。 */
function clean(text, from, to, keep = new Set()) {
  let out = ''
  let depth = 0
  let changed = 0
  for (let i = 0; i < text.length; i += 1) {
    const two = text.slice(i, i + 2)
    if (i >= from && i < to) {
      if (two === '${') { depth += 1; out += two; i += 1; continue }
      if (text[i] === '}' && depth > 0) { depth -= 1; out += '}'; continue }
      if (text[i] === '`' && depth === 0 && !keep.has(i)) { out += "'"; changed += 1; continue }
    }
    out += text[i]
  }
  return { out, changed }
}

// ① <style>…</style>：内部不许有反引号（CSS 里没有合法的）
const sOpen = src.indexOf('<style>')
const sClose = src.indexOf('</style>')
if (sOpen < 0 || sClose < 0) throw new Error('找不到 <style> 区间')

// ② UI_JS：保留两端定界符
const jDecl = src.indexOf('export const UI_JS = `')
if (jDecl < 0) throw new Error('找不到 UI_JS 声明（形态变了？）')
const jOpen = src.indexOf('`', jDecl)
const jClose = src.lastIndexOf('`')
if (jClose <= jOpen) throw new Error('UI_JS 定界符不成对')

const keep = new Set([jOpen, jClose])
const first = clean(src, sOpen, sClose)
const second = clean(first.out, jOpen + 1, jClose, keep)
const total = first.changed + second.changed

/**
 * ③ 体检第二项：模板里**无效的转义序列**（`\s`/`\d`/`\w`/`\.`/`\/` 这类在模板字面量里会被煮成裸字符：
 * `\s` → `s`、`\/` → `/`）。它们**不会**让 tsc 报错，却会让发出去的 JS 语义变了
 * （2026-09-17：`shortTail` 的 `/\s+/` 变成 `/s+/`，判据当场红）。这里只在两处模板区间内扫。
 */
function invalidEscapes(text, from, to) {
  const bad = []
  // 单个反斜杠（前面不是反斜杠）+ 一个**非法**转义字符 ⇒ 会被模板煮成裸字符
  // （`\\s` 这种双反斜杠是对的，不该报——第一版正则写反了，报了 6 处假阳性）
  const re = /(?<!\\)\\(?![\\`$nrtbfv0'"xu])/g
  for (const m of text.slice(from, to).matchAll(re)) {
    const at = from + m.index
    const ch = text[at + 1]
    const line = text.slice(0, at).split('\n').length
    bad.push(`第 ${line} 行 \\${ch}`)
  }
  return [...new Set(bad)]
}

// ③ 体检：把导出的 UI_JS 落盘跑 node --check（模板转义错了这里必红）
if (!process.argv.includes('--check')) {
  try {
    const mod = await import(new URL('../..', import.meta.url).href + '/packages/server/src/ui.ts')
    const js = mod.UI_JS
    const tmp = '/tmp/ui-js-template-check.js'
    const { writeFileSync } = await import('node:fs')
    writeFileSync(tmp, js)
    const { execFileSync } = await import('node:child_process')
    execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' })
    console.log('发出去的 UI_JS 语法检查：通过 ✓（' + js.split('\n').length + ' 行）')
    const bad = invalidEscapes(src, sOpen, sClose).concat(invalidEscapes(src, jOpen + 1, jClose))
    if (bad.length > 0) {
      console.log('模板里的无效转义：' + bad.length + ' 处 ✗ —— ' + bad.slice(0, 6).join(' / '))
      console.log('  （模板字面量里 \\s 会被煮成 s：要发出 \\s 就得在源码里写 \\\\s）')
      process.exitCode = 1
    } else {
      console.log('模板里的无效转义：0 ✓')
    }
  } catch (e) {
    console.log('发出去的 UI_JS 语法检查：失败 ✗ —— ' + String(e.stderr || e.message).split('\n').slice(0, 4).join(' / '))
    process.exitCode = 1
  }
}

if (process.argv.includes('--check')) {
  console.log(total === 0 ? '裸反引号：0 ✓' : `裸反引号：${total} 处 ✗（跑一次不带 --check 的即可修）`)
  process.exit(total === 0 ? 0 : 1)
}
if (total === 0) {
  console.log('裸反引号：0（没改）')
} else {
  writeFileSync(FILE, second.out)
  console.log(`已修 ${total} 处裸反引号（style ${first.changed} + UI_JS ${second.changed}）`)
}
