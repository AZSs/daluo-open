import { readFileSync, writeFileSync } from 'node:fs'

/**
 * 把 `readJsonObject` 从 `handle` 内部**提到 `createDaluoFetch` 作用域**（58 条表项要用它）。
 *
 * **正则而不是字面量**：本文件是 CRLF，`'\n    }\n'` 这类精确比较一律失配（这一轮 CRLF 已经咬了三次：
 * 表尾判定、`'].includes'`、这次）。所以边界一律用 `/\r?\n/` 表达。
 */
const p = 'packages/server/src/server.ts'
const s = readFileSync(p, 'utf8')
const 起 = s.indexOf('    /** 读一个 JSON 对象体')
if (起 < 0) throw new Error('找不到 readJsonObject 的注释锚')
const 定义 = /\n {4}\}\r?\n/.exec(s.slice(起))
if (定义 === null) throw new Error('找不到 readJsonObject 的结尾')
const 止 = 起 + 定义.index + 定义[0].length
const 块 = s.slice(起, 止)
if (!块.includes('const readJsonObject = async (req: Request)')) throw new Error('切出来的块不含 readJsonObject 定义')
// 去缩进两格（4 → 2），插到端点表注释之前
const 去缩进 = 块.split('\n').map((l) => (l.startsWith('  ') ? l.slice(2) : l)).join('\n')
const 插点 = s.indexOf('  /**\n   * **端点表**')
if (插点 < 0) throw new Error('找不到端点表的注释锚')
const 剥掉 = s.slice(0, 起) + s.slice(止)
const 插点2 = 剥掉.indexOf('  /**\n   * **端点表**')
if (插点2 < 0) throw new Error('剥掉之后找不到端点表锚（不该发生）')
writeFileSync(p, 剥掉.slice(0, 插点2) + 去缩进 + 剥掉.slice(插点2))
console.log('已把 readJsonObject 提到 createDaluoFetch 作用域（去缩进两格）')
