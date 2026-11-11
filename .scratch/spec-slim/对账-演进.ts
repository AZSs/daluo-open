import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 演进批次搬迁（323 个小节 / 95 个文件 / 1.23MB）的判据。
 *
 * 原文从 **`git show HEAD:spec/<f>`** 取 —— 那是搬迁前的状态，比我手工留一份备份更权威
 * （备份会漏文件、会被后来者覆盖）。**代价**：本脚本只在「HEAD 还是搬迁前」时有意义，
 * 提交之后 HEAD 变成瘦身版，① 会报「找不到演进节」。要复跑就传基线：
 * `node .scratch/spec-slim/对账-演进.ts <搬迁前的 commit>`。
 *
 * 两条判据：
 * ① **标题逐条保留** —— 原文每个 `## 演进…` 标题行，主文件里必须还有一行完全相同的
 *    （节体搬走了，节标题留着：文件内相对引用与代码注释里的「见某演进节」不能指空）。
 * ② **逐行多重集零豁免** —— 原文每一行要么原样在主文件、要么原样在 `<同名>-history.md`。
 *    零豁免是硬要求：一旦「被改写的行」可以整行豁免，改写就能把内容改没还全绿
 *    （tui 那一刀的第一版就是这么丢了 18KB）。
 */
const 基线 = process.argv[2] ?? 'HEAD'
const git = (...a: string[]): string => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 })
const 原文文件们 = git('ls-tree', '-r', '--name-only', 基线, 'spec')
  .split('\n')
  .filter((p) => p.endsWith('.md') && !p.endsWith('-history.md'))
  .map((p) => p.replace(/^spec\//u, ''))

const 读 = (p: string): string[] => (existsSync(p) ? readFileSync(p, 'utf8').split('\n') : [])

/**
 * 引用归一化：`spec/x.md:161` 与 `spec/x-history.md:92` 都归一成 `spec/§`。
 *
 * 为什么必须有：搬迁会让**指向演进节的**行号引用全部错位（124 处指向本轮搬过的文件），
 * 修法是按内容重定位 —— 那会改掉引用行的字面，于是逐行对账把「改对了行号的引用行」判成丢失。
 * 归一化只放过「路径/行号这一段」，同一行里别的字一个都不能变（变异 ⑤ 守着这条）。
 */
const 规范 = (l: string): string => l.replace(/spec\/[\w.-]+\.md:\d+/gu, 'spec/§')

let 检文件 = 0, 检节 = 0, 丢标题 = 0, 丢行 = 0
for (const f of 原文文件们) {
  const 前 = git('show', `${基线}:spec/${f}`).split('\n')
  const 演进标题 = 前.filter((l) => l.startsWith('## 演进'))
  if (演进标题.length === 0) continue
  检文件 += 1
  检节 += 演进标题.length
  const 新 = 读(join('spec', f))
  const 史 = 读(join('spec', f.replace(/\.md$/u, '-history.md')))

  // ① 标题逐条保留
  for (const t of 演进标题) {
    if (!新.includes(t)) { console.log(`✗ ${f}：主文件里没有演进标题「${t.slice(0, 60)}」`); 丢标题 += 1 }
  }
  // ② 逐行多重集（零豁免）
  const 计 = (a: readonly string[]): Map<string, number> => {
    const m = new Map<string, number>()
    for (const l of a) m.set(l, (m.get(l) ?? 0) + 1)
    return m
  }
  const 前计 = 计(前.map(规范)), 后计 = 计([...新, ...史].map(规范))
  for (const [行, n] of 前计) {
    if (行.trim() === '') continue
    const 有 = 后计.get(行) ?? 0
    if (有 < n) { console.log(`✗ ${f}：少了 ${n - 有} 份：${行.slice(0, 76)}`); 丢行 += n - 有 }
  }
}

console.log(丢标题 === 0
  ? `★ 演进标题逐条保留：${检节} 个（${检文件} 个文件）`
  : `✗ 丢了 ${丢标题} 个标题`)
console.log(丢行 === 0 ? '★ 逐行全等：所有原文行都在主文件或它的 history 里（零豁免）' : `✗ 丢了 ${丢行} 行`)

// 指针必须落到位：每个被搬走的节，主文件里紧接着就是那行指针
let 无指针 = 0
for (const f of 原文文件们) {
  const 前 = git('show', `${基线}:spec/${f}`).split('\n')
  if (!前.some((l) => l.startsWith('## 演进'))) continue
  const 新 = 读(join('spec', f))
  const 史名 = f.replace(/\.md$/u, '-history.md')
  for (let i = 0; i < 新.length; i += 1) {
    if (!新[i]!.startsWith('## 演进')) continue
    if (!新[i + 2]!.includes(史名)) { console.log(`✗ ${f}：标题「${新[i]!.slice(0, 44)}」下面没落指针`); 无指针 += 1 }
  }
}
console.log(无指针 === 0 ? '★ 每个保留的演进标题下面都有指针（指向它自己的 history）' : `✗ ${无指针} 处没落指针`)
/** ①②③ 的失败数；④ 在下面自己加 */
const 前三 = 丢标题 + 丢行 + 无指针

/**
 * ④ **行号引用必须指到非空行** —— 搬迁的连带伤害：`spec/x.md:161` 这种引用会因为节体搬走而错位。
 * 修法（见 `.scratch/spec-slim/对账-演进.ts` 的搬迁记录）：按「原行内容」在新主文件 / 新 history 里
 * 重定位，共改写 35 处、124 处受检、其余行号本来就没变。
 *
 * 这条判据只要求「指到非空行」而不是「指到那一句」—— 后者需要语义判断，机器做不了；
 * 但「指到空行/越界」是**纯机械可验**的错，且搬一次就足以造成一片。
 */
{
  const 引用 = /spec\/([\w.-]+\.md):(\d+)/gu
  const 有史 = (f: string): boolean => existsSync(join('spec', f.replace(/\.md$/u, '-history.md')))
  let 检 = 0, 坏 = 0
  for (const f of 原文文件们) {
    if (有史(读(join('spec', f))[0] === undefined ? '' : f) === false && !existsSync(join('spec', f.replace(/\.md$/u, '-history.md')))) continue
    for (const [i, l] of 读(join('spec', f)).entries()) {
      for (const m of l.matchAll(引用)) {
        const t = m[1]!
        if (!existsSync(join('spec', t)) && !existsSync(join('spec', t.replace(/\.md$/u, '-history.md')))) continue
        const 目标 = existsSync(join('spec', t)) ? 读(join('spec', t)) : 读(join('spec', t.replace(/\.md$/u, '-history.md')))
        const n = Number(m[2])
        检 += 1
        if (n < 1 || n > 目标.length || (目标[n - 1] ?? '').trim() === '') {
          console.log(`✗ ${f}:${i + 1} 的引用 ${m[0]} 指到空行或越界（该文件 ${目标.length} 行）`)
          坏 += 1
        }
      }
    }
  }
  console.log(坏 === 0 ? `★ 行号引用都指到非空行：检查 ${检} 处` : `✗ ${坏} 处引用指空`)
  process.exitCode = 前三 + 坏 === 0 ? 0 : 1
}
