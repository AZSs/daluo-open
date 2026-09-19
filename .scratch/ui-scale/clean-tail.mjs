import { readFileSync, writeFileSync } from 'node:fs'
/**
 * 迁移收尾清理：把「尚未迁移」的空闸门块 + 一堆**孤儿注释**（每条被删分支的文档注释，现在没有宿主）
 * + 链尾那个 404 兜底，一并换成**表自己的 miss 处理**——派发现在只有一条路。
 */
const p = 'packages/server/src/server.ts'
const s = readFileSync(p, 'utf8')
const 起锚 = '      // ── 其余端点**尚未迁移**（B–G 组）'
const 起 = s.indexOf(起锚)
if (起 < 0) throw new Error('找不到「尚未迁移」块')
const 尾标记 = '      return json(404, { error: `not found: ${method} ${url.pathname}` })'
const 尾 = s.indexOf(尾标记)
if (尾 < 0) throw new Error('找不到链尾 404')
const 新 = `      // 表里没有这个 (方法, 路径) —— **404 是表说了算**（不是"没被任何 if 接住"）。
      // 如实写清方法+路径，便于调用方自查（拼错路径/用错方法都会走到这里）。
      return json(404, { error: \`not found: \${method} \${url.pathname}\`, code: 'not-found' })
`
const 去掉行数 = s.slice(起, 尾 + 尾标记.length).split('\n').length
writeFileSync(p, s.slice(0, 起) + 新 + s.slice(尾 + 尾标记.length))
console.log('已清理 ' + 去掉行数 + ' 行（空闸门块 + 孤儿注释 + 旧 404）')
