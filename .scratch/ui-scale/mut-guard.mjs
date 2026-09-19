import { readFileSync, writeFileSync } from 'node:fs'
const p = 'packages/core/src/llm/client.ts'
const src = readFileSync(p, 'utf8')
const at = src.indexOf("if (r.content === '' && r.reasoning === '' && toolCalls.length === 0")
if (at < 0) { console.error('没找到兜底条件'); process.exit(3) }
const 止 = src.indexOf(') {', at)
if (止 < 0) { console.error('找不到条件结束'); process.exit(3) }
writeFileSync(p, src.slice(0, at) + 'if (false) {' + src.slice(止 + 3))
console.log('   已把兜底条件改成 if (false)')
