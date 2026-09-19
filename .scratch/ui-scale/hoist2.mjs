import { readFileSync, writeFileSync } from 'node:fs'
const p = 'packages/server/src/server.ts'
const s = readFileSync(p, 'utf8')
const 起 = s.indexOf('    /** 读一个 JSON 对象体')
if (起 < 0) throw new Error('找不到 readJsonObject 注释锚')
const 定义 = /\r?\n {4}\}\r?\n/.exec(s.slice(起))
if (定义 === null) throw new Error('找不到结尾')
const 止 = 起 + 定义.index + 定义[0].length
const 块 = s.slice(起, 止)
if (!块.includes('const readJsonObject = async (req: Request)')) throw new Error('块不对')
const 去缩进 = 块.split('\n').map((l) => (l.startsWith('  ') ? l.slice(2) : l)).join('\n')
const 剥掉 = s.slice(0, 起) + s.slice(止)
const m = / {2}\/\*\*\r?\n {3}\* \*\*端点表\*\*/.exec(剥掉)
if (m === null) throw new Error('找不到端点表锚')
writeFileSync(p, 剥掉.slice(0, m.index) + 去缩进 + 剥掉.slice(m.index))
console.log('已把 readJsonObject 提到外层')
