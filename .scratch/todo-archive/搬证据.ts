import { readFileSync, writeFileSync } from 'node:fs'

/**
 * 把 `TODO.md` 里**已完成条目**（`- [x]`）的缩进证据子块搬进 `TODO-archive/done-evidence.md`。
 *
 * 为什么是这一块：量出来 `- [x]` 条目占 324203 字节，其中**子块占 268313 字节**（83%）——
 * 一条 1 行的结论后面挂着 5–800 行的「判据 / 落法 / 验证」原文，最大的单块 103813 字节 / 821 行。
 * 这些是**施工证据**，不是待办本身；它们已经写进 commit message 和 `spec/*-history.md`，
 * 留在账本里只是让「还有哪些事要做」这件事每次都要读 45 万字节。
 *
 * 保留的是**条目行本身**（`- [x] **标题**（日期）—— 结论`）：那是勾选状态的唯一读取面，
 * `check:ledger` 的 `重算账本` 靠它计数，删了或改了都会让账本读数漂移。
 *
 * 零豁免：被搬的每一行都逐字出现在 archive 里（连条目行也再放一份做锚），所以判据可以要求
 * 「原文每一行要么在主文件、要么在 archive」，不需要任何「这行被改写所以放过」的例外。
 */
const 源 = 'TODO.md'
const 档 = 'TODO-archive/done-evidence.md'
const L = readFileSync(源, 'utf8').split('\n')
const 条 = /^- \[([ x])\] /u

/**
 * 小节锚 = 条目标题里**第一个加粗段**（截到 `——` 之前、去掉括号与行内码）。
 *
 * 为什么不用整行前 40 字：那样会切在句子中间（`§「页面资源的单文件体量—— `ui/page.js` 456KB / `ui/pa」`），
 * 指针既难看也不好搜。加粗段通常就是条目名本身。
 */
function 取锚(行: string): string {
  const m = /\*\*(.+?)\*\*/u.exec(行)
  const t = (m?.[1] ?? 行.replace(/^- \[[ x]\] /u, '')).replace(/（[^）]*）/gu, '').split('——')[0]!.trim()
  return t.replace(/[`*]/gu, '').slice(0, 36)
}

/** 收集每个 `- [x]` 条目块：条目行下标、块尾（不含）、所属 ## / ### 标题 */
interface 块 { s: number; e: number; 顶: string; 子: string }
const 块们: 块[] = []
let 顶 = '', 子 = ''
for (let i = 0; i < L.length; i += 1) {
  const l = L[i]!
  if (l.startsWith('## ')) { 顶 = l.slice(3).trim(); 子 = ''; continue }
  if (l.startsWith('### ')) { 子 = l.slice(4).trim(); continue }
  const m = 条.exec(l)
  if (m === null) continue
  let j = i + 1
  while (j < L.length && !条.test(L[j]!) && !L[j]!.startsWith('## ') && !L[j]!.startsWith('### ')) j += 1
  if (m[1] === 'x') 块们.push({ s: i, e: j, 顶, 子 })
  i = j - 1
}

console.log(`已勾条目 ${块们.length} 个，候选字节 ${块们.reduce((n, b) => n + Buffer.byteLength(L.slice(b.s + 1, b.e).join('\n')), 0)}`)

const out: string[] = [
  '# 已完成条目的证据原文（2026-11 从 `TODO.md` 迁出）',
  '',
  '`TODO.md` 里每条 `- [x]` 只留**一行结论 + 一行指针**；`**判据**` / `**落法**` / `**验证**`',
  '这些子块逐字搬到这里（原文最大的一块 103813 字节 / 821 行，一条结论挂 800 行证据）。',
  '',
  '为什么搬：账本要回答的是「还有哪些事要做」，读它不该先读 26 万字节的施工证据；',
  '而那些证据已经同时存在于 commit message 与 `spec/*-history.md`。',
  '',
  '**这不是删除**：每一行都在（连条目行也再放一份做锚），判据是逐行多重集对账 + 零豁免，',
  '见 `.scratch/todo-archive/对账-证据.ts`。**锚点**：在 TODO.md 里那条目的指针上写着本文件的',
  '小节名，按小节名搜即可。',
  '',
  '**别把本文件登记进 `scripts/check-ledger.ts` 的 `归档条目文件`**：每块开头那行 `- [x] …` 是',
  '原条目行的**副本**（做锚用），与 TODO.md 里同一行重复，登记进去会让条目计数与勾选数翻倍。',
  '那个常量只收「条目清单」文体（`items-until-2026-10.md`），本文件是「证据」文体。',
  '',
  '---',
  '',
]
let 当前 = ''
for (const b of 块们) {
  const 组 = `## ${b.顶}${b.子 === '' ? '' : ` · ${b.子}`}`
  if (组 !== 当前) { out.push(组, ''); 当前 = 组 }
  const 行 = L[b.s]!
  const 锚 = 取锚(行)
  const 体 = L.slice(b.s + 1, b.e)
  while (体.length > 0 && 体[体.length - 1]!.trim() === '') 体.pop()
  // **没有子块的条目不进 archive**：一条结论就说完的那批（175 − 147 = 28 个），
  // 搬进来只会留一个「条目行 + 空体」的空壳，而条目行本来就在 TODO.md 里。
  if (体.every((l) => l.trim() === '')) continue
  out.push(`### ${锚}`, '', 行, '', ...体, '')
}

writeFileSync(档, out.join('\n').replace(/\n+$/u, '\n'))

// 主文件：每个已勾条目的子块 → 一行指针（从后往前，下标不失效）
const 新 = [...L]
let 搬字节 = 0
for (const b of [...块们].reverse()) {
  const 行 = L[b.s]!
  const 锚 = 取锚(行)
  const 体 = L.slice(b.s + 1, b.e)
  let 尾 = 体.length
  while (尾 > 0 && 体[尾 - 1]!.trim() === '') 尾 -= 1
  if (尾 === 0) continue // 没有子块，不动
  搬字节 += Buffer.byteLength(体.slice(0, 尾).join('\n'))
  新.splice(b.s + 1, 尾, `  - 判据 / 落法 / 验证的原文 → \`${档}\` §「${锚}」`)
}
writeFileSync(源, 新.join('\n'))
console.log(`搬走子块 ${搬字节} 字节；TODO.md ${Buffer.byteLength(L.join('\n'))} → ${Buffer.byteLength(新.join('\n'))}；${档} ${Buffer.byteLength(out.join('\n'))}`)
