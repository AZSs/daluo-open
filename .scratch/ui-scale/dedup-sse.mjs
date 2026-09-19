import { readFileSync, writeFileSync } from 'node:fs'
const p = 'packages/core/src/llm/client.ts'
const src = readFileSync(p, 'utf8')
// 删掉主循环里那份**重复**的旧内联体：从「if (吃(...)) return 收尾()」之后到旧的 `}`（loop 体）末尾
const 起 = src.indexOf('      if (吃(decoder.decode(value, { stream: true }))) return 收尾()')
if (起 < 0) { console.error('找不到锚'); process.exit(3) }
const 止标记 = '    return this.finishStream({ content, reasoning, finishReason, toolCallsAcc, usage })\n  }'
const 止 = src.indexOf(止标记, 起)
if (止 < 0) { console.error('找不到旧内联体的结尾'); process.exit(3) }
const 删掉行数 = src.slice(起, 止).split('\n').length - 1
writeFileSync(p, src.slice(0, 起) + '      if (吃(decoder.decode(value, { stream: true }))) return 收尾()\n    }\n' + src.slice(止 + 止标记.length))
console.log('已删掉重复的旧内联体（' + 删掉行数 + ' 行）')
