import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/**
 * 把每个 spec 里的 `## 演进…` 小节整体搬进 `<同名>-history.md`，主文件原位留「标题 + 2 行指针」。
 *
 * 为什么要这一刀：全 spec 有 305 个 `## 演进…` 小节、合计 1.27MB，而它们**不是当前契约** ——
 * 是每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」。`a4-memory.md` 93%、
 * `compaction.md` 93%、`plan-mode.md` 87% 都是这类。读它的人和模型要的是契约。
 *
 * 保留标题行（而不是整节删掉）的三个理由：
 * ① 文件内别处有「见下节演进：…」这类相对引用，删了会指空；
 * ② 代码注释里写着 `spec/policy.md` 的某个演进标题——标题仍能搜到；
 * ③ 逐行对账里标题行**原样**留在主文件 ⇒ 判据可以零豁免（豁免整行会静默丢内容，见对账脚本）。
 */
const 目录 = 'spec'
const 是演进 = (l: string): boolean => l.startsWith('## 演进')
const 已搬 = (l: string): boolean => l.includes('这一节已迁出')

const 文件们 = readdirSync(目录).filter((f) => f.endsWith('.md') && !f.endsWith('-history.md')).sort()
let 文件数 = 0
let 节数 = 0
let 搬字节 = 0
const 明细: string[] = []

for (const f of 文件们) {
  const p = join(目录, f)
  const 原 = readFileSync(p, 'utf8')
  const L = 原.split('\n')
  /** 每一节：标题行下标 → [起, 止) */
  const 节: [number, number][] = []
  for (let i = 0; i < L.length; i += 1) {
    if (!是演进(L[i]!) || 已搬(L[i + 1] ?? '')) continue
    let j = i + 1
    while (j < L.length && !L[j]!.startsWith('## ')) j += 1
    // 丢掉节尾的空行（拼接会自然补），但至少保留 1 行正文
    let 尾 = j
    while (尾 - 1 > i && L[尾 - 1]!.trim() === '') 尾 -= 1
    节.push([i, 尾])
    i = j - 1
  }
  if (节.length === 0) continue

  const 史名 = `${f.replace(/\.md$/u, '')}-history.md`
  const 史块: string[] = []
  for (const [s, e] of 节) {
    const 标题 = L[s]!
    搬字节 += Buffer.byteLength(L.slice(s, e).join('\n'))
    史块.push(标题, '', ...L.slice(s + 1, e).map((l) => l), '')
  }
  const 已有史 = 文件们.includes(史名) || readdirSync(目录).includes(史名)
  const 史 = [
    ...(已有史 ? [] : [
      `# ${f} 的演进记录（2026-11 从 \`spec/${f}\` 迁出）`,
      '',
      '主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。',
      '',
      '**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见',
      '`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。',
      '',
      '读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。',
      '',
      '---',
      '',
    ]),
    ...史块,
  ]
  writeFileSync(join(目录, 史名), 史.join('\n').replace(/\n+$/u, '\n'))

  // 主文件：每节 → 标题 + 指针（从后往前替换，下标不失效）
  const 新 = [...L]
  for (const [s, e] of [...节].reverse()) {
    新.splice(s + 1, e - s - 1, '', `> 这一节已迁出（2026-11）：正文见 \`${史名}\`（同名小节）。`)
  }
  writeFileSync(p, 新.join('\n'))
  文件数 += 1
  节数 += 节.length
  明细.push(`  ${f}：${节.length} 节`)
}

console.log(`搬走 ${节数} 个演进小节（${文件数} 个文件，${搬字节} 字节）`)
console.log(明细.slice(0, 8).join('\n'), 明细.length > 8 ? `\n  …共 ${明细.length} 个文件` : '')
