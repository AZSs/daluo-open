import { readFileSync, writeFileSync } from 'node:fs'

/** 变异①：模型级窗口不再优先（把那条 if 去掉）——「1M 徽章有真效果」的那一半接线。 */
const p = 'packages/core/src/session/context-budget.ts'
const src = readFileSync(p, 'utf8')
const 目标 = 'if (hit?.contextWindowTokens !== undefined) 声明 = hit.contextWindowTokens'
const at = src.indexOf(目标)
if (at < 0) { console.error('补丁没打上：找不到模型级优先那行'); process.exit(3) }
const 行首 = src.lastIndexOf('\n', at) + 1
const 行尾 = src.indexOf('\n', at)
writeFileSync(p, src.slice(0, 行首) + src.slice(行尾 + 1))
console.log('   补丁已打：删掉「' + src.slice(行首, 行尾).trim() + '」')
