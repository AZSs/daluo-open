import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const BS = String.fromCharCode(92), BT = String.fromCharCode(96)
const ROOTS = ['packages', 'scripts']

async function collect(dir) {
  const out = []
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) { if (['node_modules','test','dist'].includes(e.name)) continue; out.push(...await collect(p)) }
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** 扫一个文件：多行模板体里「未转义且不在行首」的反引号 = 违规（本仓约定：收尾反引号独占一行）。 */
function scan(src) {
  const 违规 = []
  const 行号 = (i) => src.slice(0, i).split('\n').length
  const 行首无它物 = (i) => { const 行起 = src.lastIndexOf('\n', i - 1) + 1; return src.slice(行起, i).trim() === '' }
  const stack = [] // {kind:'tpl'|'brace', multi:boolean}
  let i = 0
  const 在模板里 = () => stack.length > 0 && stack[stack.length - 1].kind === 'tpl'
  while (i < src.length) {
    const c = src[i]
    if (c === BS) { // 转义：跳过下一个字符（含 \` 与 \）
      if (在模板里() && src[i + 1] !== undefined) { if (src[i + 1] === '\n') stack[stack.length - 1].multi = true }
      i += 2; continue
    }
    if (在模板里()) {
      const f = stack[stack.length - 1]
      if (c === '\n') { f.multi = true; i += 1; continue }
      if (c === '$' && src[i + 1] === '{') { stack.push({ kind: 'brace', multi: false }); i += 2; continue }
      if (c === BT) {
        if (!f.multi || 行首无它物(i)) { stack.pop(); i += 1; continue } // 合法收尾
        违规.push({ line: 行号(i), text: src.slice(src.lastIndexOf('\n', i - 1) + 1, src.indexOf('\n', i)) })
        i += 1; continue
      }
      i += 1; continue
    }
    // 代码态
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); i = e < 0 ? src.length : e; continue }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i); i = e < 0 ? src.length : e + 2; continue }
    if (c === "'" || c === '"') { const q = c; i += 1; while (i < src.length && src[i] !== q) { if (src[i] === BS) i += 1; i += 1 } i += 1; continue }
    if (c === '}') { if (stack.length > 0) stack.pop(); i += 1; continue }
    if (c === BT) { stack.push({ kind: 'tpl', multi: false }); i += 1; continue }
    i += 1
  }
  return 违规
}

let scanned = 0
const 全部 = []
for (const root of ROOTS) {
  for (const f of await collect(root)) {
    scanned += 1
    const 违规 = scan(await readFile(f, 'utf8'))
    if (违规.length > 0) 全部.push({ f, 违规 })
  }
}
console.log('扫了 ' + scanned + ' 个文件；有违规的 ' + 全部.length + ' 个')
for (const { f, 违规 } of 全部) for (const v of 违规) console.log('  ' + f + ':' + v.line + ' :: ' + v.text.trim().slice(0, 100))
