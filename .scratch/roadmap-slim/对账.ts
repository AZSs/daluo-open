import { readFileSync } from 'node:fs'
import { 重算账本 } from '../../scripts/check-ledger.ts'

/**
 * roadmap 瘦身的判据（「搬位置不是删内容」）。
 *
 * 逐行多重集对账：原文件的每一行，要么原样留在 `agent-parity-roadmap.md`，
 * 要么原样出现在 `agent-parity-roadmap-history.md`。唯一的例外是被改写成指针的那一行
 * （「- 已完成：**551**（…50KB 组成账…）」），它单独列出并显式豁免——**豁免只给它一行**，
 * 任何别的行丢了都会红。
 */
const 前 = readFileSync('/tmp/roadmap-before.md', 'utf8').split('\n')
const 新 = readFileSync('spec/agent-parity-roadmap.md', 'utf8').split('\n')
const 史 = readFileSync('spec/agent-parity-roadmap-history.md', 'utf8').split('\n')

const 计 = (a: readonly string[]): Map<string, number> => {
  const m = new Map<string, number>()
  for (const l of a) m.set(l, (m.get(l) ?? 0) + 1)
  return m
}
const 前计 = 计(前), 后计 = 计([...新, ...史])
/** 被改写成指针的那一行（原样式的唯一豁免） */
const 豁免 = 前.filter((l) => /^- 已完成：\*\*\d+\*\*/.test(l))

let 丢 = 0
for (const [行, n] of 前计) {
  if (行.trim() === '') continue // 空行不参与（拼接会自然增删空行）
  if (豁免.includes(行)) continue
  const 有 = 后计.get(行) ?? 0
  if (有 < n) { console.log(`✗ 少了 ${n - 有} 份：${行.slice(0, 90)}`); 丢 += n - 有 }
}
console.log(丢 === 0 ? `★ 逐行全等：原 ${前.length} 行（非空 ${[...前计].filter(([l]) => l.trim()).length} 种）一行没丢` : `✗ 丢了 ${丢} 行`)

// 指针必须真的指得到
console.log(新.some((l) => l.includes('agent-parity-roadmap-history.md'))
  ? '★ roadmap 里留了指针' : '✗ 没留指针（搬完就找不到了）')

// 闸的三处声明必须照旧可读
const a = 重算账本(readFileSync('TODO.md', 'utf8') + '\n' + readFileSync('TODO-archive/items-until-2026-10.md', 'utf8'))
const 声明 = (re: RegExp) => re.exec(新.join('\n'))?.[1]
console.log(`总条目声明 ${声明(/^- 总条目：\*\*(\d+)\*\*/mu)} / 已完成声明 ${声明(/^- 已完成：\*\*(\d+)\*\*/mu)}`,
  `｜按行重算 G+S=${Object.entries(a.族).filter(([k]) => /^G\d+$/.test(k)).reduce((n, [, v]) => n + v, 0) + a.S}`)
console.log(`字节：${Buffer.byteLength(前.join('\n'))} → roadmap ${Buffer.byteLength(新.join('\n'))} + history ${Buffer.byteLength(史.join('\n'))}`)
