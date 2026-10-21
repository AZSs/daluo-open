/**
 * **入口命令闸**（`P1-13` 的收口，`spec/tech-stack.md` 的 `G2-56` 演进节）。
 *
 * **要解决什么**：`tsc` 的唯一合法入口是 `npm run typecheck` → `scripts/typecheck.ts`
 * （共享 `node_modules/.cache/tsbuildinfo` + 跨进程锁）。**绕过入口的进程不受锁约束**：
 * 两条并发就把 buildinfo 交错写坏（下一轮增量反而更慢、甚至读不回来），而**没有任何一层会报**
 * ——`scripts/typecheck.ts` 的实现注释里已经写明这个边界是「约定」，不拦手敲。
 *
 * 它已经真实发生过一次：`CLAUDE.md` 的「开发规范」（agent 与人的**第一读物**）写着
 * `npx tsc --noEmit`——照着敲既绕过锁、又不带 `--incremental`（实测冷 4.59s / 暖 1.27s，
 * 即每次全量）。规范文档教人走旁路，等于入口没收敛。
 *
 * **判定（三条）**：
 *   · P1 **文档里的 `tsc` 命令必须走共享缓存**：带 `--` 的片段里出现 `tsc` 却不含
 *        `--tsBuildInfoFile` ⇒ 违规（`npm run typecheck` 天然通过）；
 *   · P2 **接线**：`package.json` 的 `typecheck` 必须是 `node scripts/typecheck.ts`，
 *        且该脚本里真的既有 `--tsBuildInfoFile` 又有 `带锁运行`（防有人把接线改回无锁版）；
 *   · P3 **扫描面下限**：文档里的命令片段少于 `MIN_命令片段` ⇒ **闸门自身失效**（`exit 2`）——
 *        文件改名/改格式导致的空扫上「零违规」是真命题，不是检查通过。
 *
 * **边界（如实记）**：只扫**规范性文档**（`CLAUDE.md`）。`TODO.md` / `spec/*.md` 里大量
 * `tsc --noEmit` 是**历史记述**（记「当时怎么验的」），把它们判红就是逼人改史料。
 * 另外只管**文档口径**：真有人手敲 `tsc` 不受本闸约束（那是 `scripts/typecheck.ts` 注释里
 * 已写明的「锁是约定」边界，本闸不假装能拦）。
 *
 * 用法：`node scripts/check-entry-commands.ts [--root=<仓根>] [--verbose]`
 * 退出码：`0` 通过 / `1` 有违规 / `2` 闸门自身失效（自检没红、扫描面低于下限）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import ts from 'typescript'

/** 规范性文档（只扫这一份——见头注释「边界」）。 */
export const 受检文档 = 'CLAUDE.md'
/** `tsc` 的唯一入口脚本。 */
export const typecheck脚本 = 'scripts/typecheck.ts'
/** 扫描面下限（真实值见 `--verbose`；塌陷即闸门失效）。 */
export const MIN_命令片段 = 5

export type 违规类别 = 'bypass-typecheck' | 'typecheck-wiring' | 'low-surface'

export interface 违规 {
  kind: 违规类别
  detail: string
}

export interface 片段 {
  文本: string
  /** 1 起。 */
  行: number
}

/** 行内代码片段（单反引号、不跨行）；`行` 是 1 起。 */
export function 取片段(md: string): 片段[] {
  const out: 片段[] = []
  md.split('\n').forEach((行, i) => {
    for (const m of 行.matchAll(/`([^`\n]+)`/g)) {
      const 文本 = m[1]
      if (文本 !== undefined) out.push({ 文本, 行: i + 1 })
    }
  })
  return out
}

/** 像不像「在敲命令」（而非正文里提到一个名字）：以常见运行器开头，或带 flag。 */
export function 像命令(文本: string): boolean {
  return 文本.includes('--') || /^(?:npm|npx|node|tsc|git)\b/.test(文本)
}

/**
 * P1：带 `--` 的 `tsc` 命令必须显式指向共享 buildinfo。
 * 不带 flag 的 `tsc`（如「各起一次 `tsc` 的 api-surface」）是**提到**编译器，不是命令，不判。
 */
export function 查绕过(片段们: readonly 片段[]): 违规[] {
  const out: 违规[] = []
  for (const { 文本, 行 } of 片段们) {
    if (!文本.includes('--') || !/\btsc\b/.test(文本)) continue
    if (文本.includes('--tsBuildInfoFile')) continue
    out.push({
      kind: 'bypass-typecheck',
      detail: `${受检文档}:${行}  \`${文本}\` —— 绕过了唯一入口（改用 \`npm run typecheck\`；或在命令里显式带 --tsBuildInfoFile）`,
    })
  }
  return out
}

/** P2：`package.json` 的 typecheck 接线 ⇄ 入口脚本的两处硬件。 */
export function 查接线(命令: string | undefined, 脚本源: string | undefined): 违规[] {
  const out: 违规[] = []
  const 期望 = `node ${typecheck脚本}`
  if (命令 !== 期望) {
    out.push({
      kind: 'typecheck-wiring',
      detail: `package.json 的 typecheck 是 \`${命令 ?? '(缺)'}\` —— 必须是 \`${期望}\`（共享 buildinfo + 锁的唯一入口）`,
    })
  }
  if (脚本源 === undefined) {
    out.push({ kind: 'typecheck-wiring', detail: `${typecheck脚本} 不存在 —— 入口脚本被删了` })
    return out
  }
  /**
   * **认语法、不认字面量**（一次真实假绿的更正）：第一版是 `脚本源.includes('带锁运行')`，
   * 变异「把调用点改成别的函数」**照样绿** —— 因为注释里还留着这个词。
   * 现在要求它是真 CallExpression（注释/字符串里的词不算），缓存参数要求是真 StringLiteral。
   */
  if (!真调用锁(脚本源)) {
    out.push({ kind: 'typecheck-wiring', detail: `${typecheck脚本} 里没有**真的**调用 \`带锁运行(...)\` —— 入口退化成无锁（注释里提到它不算）` })
  }
  if (!真传缓存参数(脚本源)) {
    out.push({ kind: 'typecheck-wiring', detail: `${typecheck脚本} 里没有把 \`--tsBuildInfoFile\` 作为**字符串字面量**传给 tsc —— 入口退化成无缓存（注释里提到它不算）` })
  }
  return out
}

/** 真的调用了 `带锁运行(...)`（`CallExpression`；`import { 带锁运行 }` 与注释里的词都不算）。 */
export function 真调用锁(源: string): boolean {
  const sf = ts.createSourceFile(typecheck脚本, 源, ts.ScriptTarget.Latest, true)
  let 命中 = false
  const 走 = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === '带锁运行'
    ) {
      命中 = true
    }
    ts.forEachChild(node, 走)
  }
  走(sf)
  return 命中
}

/** 真的把 `--tsBuildInfoFile` 当字符串字面量传出去（`StringLiteral`；注释里的文本不算）。 */
export function 真传缓存参数(源: string): boolean {
  const sf = ts.createSourceFile(typecheck脚本, 源, ts.ScriptTarget.Latest, true)
  let 命中 = false
  const 走 = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) && node.text === '--tsBuildInfoFile') 命中 = true
    ts.forEachChild(node, 走)
  }
  走(sf)
  return 命中
}

/** 三条判定的合成（判据直接调它）。 */
export function 判定(文档: string, 命令: string | undefined, 脚本源: string | undefined): 违规[] {
  const 片段们 = 取片段(文档)
  const 命令片段 = 片段们.filter((x) => 像命令(x.文本))
  if (命令片段.length < MIN_命令片段) {
    return [
      {
        kind: 'low-surface',
        detail: `${受检文档} 只扫到 ${命令片段.length} 个命令片段（下限 ${MIN_命令片段}）—— 闸门自身失效，不是「没有问题」`,
      },
    ]
  }
  return [...查绕过(片段们), ...查接线(命令, 脚本源)]
}

/** 闸自检：已知违规必须红，已知合法必须绿。任一不过 ⇒ 闸门失效（`exit 2`）。 */
function 自检(): void {
  const 样本 = '跑 `npx tsc --noEmit` 或 `tsc --noEmit --tsBuildInfoFile /tmp/x`；`tsc` 名字也提到过；入口是 `npm run typecheck`。'
  const 片段们 = 取片段(样本)
  if (片段们.length !== 4) {
    console.error(`✗ 自检失败：取片段应是 4 条，实际 ${片段们.length}（闸已失效，任何「通过」都没有意义）`)
    process.exit(2)
  }
  const 绕过 = 查绕过(片段们)
  if (绕过.length !== 1 || !绕过[0]?.detail.includes('npx tsc --noEmit')) {
    console.error(`✗ 自检失败：查绕过应只认出 1 条（\`npx tsc --noEmit\`），实际 ${绕过.length} 条`)
    process.exit(2)
  }
  /** 合法的入口脚本（真调用 + 真字面量）。 */
  const 好脚本 = "await 带锁运行('/x.lock', () => run(['tsc', '--tsBuildInfoFile', 构建信息]))\n"
  if (查接线(`node ${typecheck脚本}`, 好脚本).length !== 0) {
    console.error('✗ 自检失败：合法接线被判违规（会把入口本身判红）')
    process.exit(2)
  }
  const 坏接线 = 查接线('npx tsc --noEmit', 'tsc --noEmit')
  if (!坏接线.some((v) => v.kind === 'typecheck-wiring') || 坏接线.length !== 3) {
    console.error(`✗ 自检失败：坏接线应报 3 条（命令 + 两个硬件缺失），实际 ${坏接线.length} 条`)
    process.exit(2)
  }
  /** 假绿防线：注释里提到 `带锁运行` 与 `--tsBuildInfoFile`，但**没有**真调用/真字面量 ⇒ 必须红。 */
  const 注释骗子 = "// 这里本该 await 带锁运行(锁文件, …) 并传 '--tsBuildInfoFile'\nconst x = 1\n"
  if (查接线(`node ${typecheck脚本}`, 注释骗子).length !== 2) {
    console.error('✗ 自检失败：只出现在注释里的「锁 + 缓存参数」必须被判红 2 条（否则字面量匹配就能骗过闸）')
    process.exit(2)
  }
}

function main(): void {
  const 根 = (process.argv.find((a) => a.startsWith('--root=')) ?? '--root=.').slice('--root='.length)
  const verbose = process.argv.includes('--verbose')
  自检()

  const 文档 = readFileSync(join(根, 受检文档), 'utf8')
  const 包 = JSON.parse(readFileSync(join(根, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
  const 脚本路径 = join(根, typecheck脚本)
  const 脚本源 = existsSync(脚本路径) ? readFileSync(脚本路径, 'utf8') : undefined

  const 违规们 = 判定(文档, 包.scripts?.typecheck, 脚本源)
  if (verbose) {
    const 命令片段 = 取片段(文档).filter((x) => 像命令(x.文本))
    console.log(`扫 ${受检文档}：命令片段 ${命令片段.length} 个（下限 ${MIN_命令片段}）；接线 ${typecheck脚本}。`)
  }
  if (违规们.some((v) => v.kind === 'low-surface')) {
    for (const v of 违规们) console.error(`✗ ${v.detail}`)
    process.exit(2)
  }
  if (违规们.length > 0) {
    console.error('✗ 入口命令闸：')
    for (const v of 违规们) console.error(`  ${v.detail}`)
    process.exit(1)
  }
  console.log(`✓ 入口命令闸通过：${受检文档} 的 tsc 命令全走唯一入口，接线指向共享 buildinfo + 锁`)
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('check-entry-commands.ts')) main()
