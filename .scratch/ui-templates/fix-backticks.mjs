#!/usr/bin/env node
/**
 * 把 `packages/server/src/ui.ts` 里两处**模板字面量内部**的裸反引号机械换成单引号。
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
