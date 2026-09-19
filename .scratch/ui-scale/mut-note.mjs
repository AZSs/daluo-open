import { readFileSync, writeFileSync } from 'node:fs'
const p = 'packages/server/src/ui.ts'
const src = readFileSync(p, 'utf8')
const fnAt = src.indexOf('function note(text) {')
if (fnAt < 0) { console.error('找不到 note()'); process.exit(3) }
const 目标 = "if (!$('settings-panel').hidden) {"
const at = src.indexOf(目标, fnAt)
if (at < 0 || at - fnAt > 200) { console.error('note() 里的面板分支没定位到'); process.exit(3) }
writeFileSync(p, src.slice(0, at) + 'if (false) {' + src.slice(at + 目标.length))
console.log('   补丁已打：note() 的面板分支 → if (false)')
