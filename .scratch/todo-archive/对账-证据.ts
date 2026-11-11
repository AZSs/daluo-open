import { readFileSync } from 'node:fs'
import { 重算账本 } from '../../scripts/check-ledger.ts'

/**
 * 「已完成条目的证据原文搬出 TODO.md」的判据。
 *
 * 三条，缺一不可：
 * ① **已勾条目行逐条保留** —— 那是勾选状态的唯一读取面，`重算账本` 靠它计数。
 * ② **逐行多重集对账，零豁免** —— 原文每一行要么留在 `TODO.md`、要么在 `done-evidence.md`。
 * ③ **账本读数不变** —— 用 `check-ledger` 的导出纯函数在**搬迁前后两份文本**上各算一次，
 *    逐字段相等。这条比①②更硬：它问的是「闸看到的世界变了没有」，不是「我搬得整不整齐」。
 */
const 前 = readFileSync('/tmp/todo-before-evo.md', 'utf8')
const 新 = readFileSync('TODO.md', 'utf8')
const 档 = readFileSync('TODO-archive/done-evidence.md', 'utf8')

let 坏 = 0
const 报 = (s: string): void => { console.log(`✗ ${s}`); 坏 += 1 }

// ① 已勾条目行逐条保留（原文里的 `- [x] **…**` 行，多重集计数不能少）
const 条目 = /^- \[[ x]\] \*\*/u
const 计 = (a: readonly string[]): Map<string, number> => {
  const m = new Map<string, number>()
  for (const l of a) m.set(l, (m.get(l) ?? 0) + 1)
  return m
}
const 前条 = 计(前.split('\n').filter((l) => 条目.test(l)))
const 新条 = 计(新.split('\n').filter((l) => 条目.test(l)))
let 丢条 = 0
for (const [l, n] of 前条) if ((新条.get(l) ?? 0) < n) { 报(`TODO.md 里少了条目行：${l.slice(0, 70)}`); 丢条 += n - (新条.get(l) ?? 0) }
console.log(丢条 === 0 ? `★ 条目行逐条保留：${[...前条.values()].reduce((a, b) => a + b, 0)} 行` : `✗ 丢了 ${丢条} 行条目`)

// ② 逐行多重集（零豁免）
const 后计 = 计([...新.split('\n'), ...档.split('\n')])
let 丢行 = 0
for (const [l, n] of 计(前.split('\n'))) {
  if (l.trim() === '') continue
  const 有 = 后计.get(l) ?? 0
  if (有 < n) { 报(`少了 ${n - 有} 份：${l.slice(0, 76)}`); 丢行 += n - 有 }
}
console.log(丢行 === 0 ? `★ 逐行全等：原 ${前.split('\n').length} 行一行没丢（零豁免）` : `✗ 丢了 ${丢行} 行`)

// ③ 账本读数逐字段相等
const a = 重算账本(前), b = 重算账本(新)
const 字段 = ['族', '族勾选', 'S', 'S勾选', 'P0', 'P0勾选', '重复id'] as const
const 规范化 = (v: unknown): unknown =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, 规范化((v as Record<string, unknown>)[k])]))
    : v
const 差 = 字段.filter((f) => JSON.stringify(规范化(a[f])) !== JSON.stringify(规范化(b[f])))
console.log(差.length === 0 ? `★ 账本读数逐字段不变：${字段.length} 个字段（G+S 总条目 ${Object.values(b.族).filter((_, i) => true).length} 族）` : `✗ 账本变了：${差.join('/')}`)
if (差.length > 0) 坏 += 1
const 总 = (c: typeof a): number => Object.values(c.族).reduce((x, y) => x + y, 0)
const 勾 = (c: typeof a): number => Object.values(c.族勾选).reduce((x, y) => x + y, 0)
console.log(`  条目 ${总(a)} → ${总(b)}；勾选 ${勾(a)} → ${勾(b)}`)

// ④ 每个被搬的条目下面有指针。**期望值从 archive 数**（`### ` 小节数 = 真被搬的块数），
//    不硬编码 175 —— 已勾条目里有一批**没有子块**（一条结论就说完），它们不需要指针，
//    第一版把 175 当期望值就是这么红了一次（147 vs 175）。
const 指针 = 新.split('\n').filter((l) => l.includes('done-evidence.md')).length
const 搬块 = 档.split('\n').filter((l) => l.startsWith('### ')).length
console.log(指针 === 搬块 ? `★ 每条被搬的条目下面都有指针：${指针} 处（= archive 里 ${搬块} 个块）` : `✗ 指针 ${指针} 处，archive 里有 ${搬块} 个块`)
if (指针 !== 搬块) 坏 += 1

console.log(`字节：TODO.md ${Buffer.byteLength(前)} → ${Buffer.byteLength(新)}；done-evidence.md ${Buffer.byteLength(档)}`)
process.exitCode = 坏 === 0 ? 0 : 1
