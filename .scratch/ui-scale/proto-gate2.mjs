import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import ts from 'typescript'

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

/** 多行模板的**收尾反引号必须在行首**（本仓约定）。游离反引号造成的提前收尾必在行中 ⇒ 被这条抓住。 */
function 检查(src, file) {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true)
  const 违规 = []
  const visit = (node) => {
    if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
      const 起 = node.getStart(sf), 止 = node.getEnd()
      const 体 = src.slice(起 + 1, 止 - 1)
      if (体.includes('\n')) {
        // 收尾反引号前的同行文本（源里那一段）
        const 行起 = src.lastIndexOf('\n', 止 - 2) + 1
        const 收尾前 = src.slice(行起, 止 - 1)
        if (收尾前.trim() !== '') 违规.push({ line: src.slice(0, 止 - 1).split('\n').length, text: 收尾前.trim().slice(0, 90) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { 违规, 诊断: sf.parseDiagnostics.map((d) => ({ line: src.slice(0, d.start).split('\n').length, msg: ts.flattenDiagnosticMessageText(d.messageText, ' ') })) }
}

let scanned = 0
const 有事的 = []
for (const root of ROOTS) for (const f of await collect(root)) {
  scanned += 1
  const r = 检查(await readFile(f, 'utf8'), f)
  if (r.违规.length > 0 || r.诊断.length > 0) 有事的.push({ f, ...r })
}
console.log('扫了 ' + scanned + ' 个文件；有事的 ' + 有事的.length + ' 个')
for (const { f, 违规, 诊断 } of 有事的) {
  for (const v of 违规) console.log('  [收尾不在行首] ' + f + ':' + v.line + ' :: ' + v.text)
  for (const d of 诊断) console.log('  [解析诊断] ' + f + ':' + d.line + ' :: ' + d.msg)
}
