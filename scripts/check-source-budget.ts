/**
 * 源码预算棘轮（`G10-05`，spec/source-budget.md）：单文件体积的**度量 + 棘轮**。
 *
 * 为什么存在：单文件体积此前没有任何机械阻力 —— 实测 6 个自有源文件超 800 行
 * （`page.js` 7350 / `server.ts` 4121 / …），而全仓 5 个静态闸**没有一个**关于体积。
 * 大文件同时放大 review 面、`file:line` 引用的漂移半径与冲突面。
 *
 * 形态照本仓既有闸写，不发明新形态（见 spec「参考语义」）：
 *   · 受检面写成常量、**扫描面塌陷当闸门失效**（`exit 2`，同 `check-completeness.ts`）；
 *   · **内建自检**：违规样本必须红、合法样本必须不红，任一不过即 `exit 2`；
 *   · 判定逻辑做成**导出的纯函数**，判据直接调它（同 `check-embedded-templates.ts` 的 `probeEmbedded`）。
 *
 * 四条判定：
 *   · **P1 新巨石**：不在账本 `files` 里，且行数 > `redline` ⇒ 违规；
 *   · **P2 超 ceiling**：在 `files` 里，且行数 > 自己的 ceiling ⇒ 违规；
 *   · **P3 静默上调**：相对 `HEAD` 那一版的账本，`redline` 或某个 ceiling 变高了、却没有对应的
 *     `notes` 条目 ⇒ 违规（「只降不升」若只靠人守，它就不是闸）；
 *   · **P4 可收紧**：低于自己的 ceiling ⇒ **只提示**（下调走 `--tighten`，不靠每次手改）。
 *
 * 退出码：`0` 通过 / `1` 违规 / `2` 闸门自身失效（自检没红，或扫描面低于下限）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

export interface BudgetEntry {
  file: string
  lines: number
}

/** 流水条目：一次 ceiling 变动的留痕。`file` 为 `'(redline)'` 时指的是红线本身。 */
export interface BudgetNote {
  date: string
  file: string
  from: number
  to: number
  reason?: string
  /**
   * **豁免的到期日**（`G10-40`，`YYYY-MM-DD`，可选）。到了就会被判 `expired-note`。
   *
   * 为什么要有它：`notes` 是一条**豁免**（「这次上调是有理由的」），而豁免最容易长成永久的 ——
   * 理由写得越像样，越没人回头看它是否还成立。给了到期日，就不再靠人记得（「豁免不可无声永续」）。
   * 缺省不写 = 这条豁免没有时限（历史留痕本来就该长期保留），**只有在写得出口径时才加**。
   */
  expires?: string
}

export interface BudgetLedger {
  /** 单文件上限。不在 `files` 里的文件一律受它管。 */
  redline: number
  /** 点名巨石的 ceiling（文件 → 允许的最大行数）。只有已超线的历史包袱有资格在这里。 */
  files: Record<string, number>
  notes: BudgetNote[]
}

export type BudgetViolationKind = 'new-boulder' | 'over-ceiling' | 'silent-raise' | 'expired-note'

export interface BudgetViolation {
  kind: BudgetViolationKind
  file: string
  detail: string
}

const 账本路径 = 'scripts/source-budget.json'
/** vendor fork：上游的账不由本仓消化（与 `check-completeness.ts` 同理由）。 */
const VENDOR_FORK = new Set(['cordis', 'cosmokit'])
const SKIP_DIRS = new Set(['node_modules', 'dist', 'test'])
/** 扫描面下限：低于它就是闸门失效（空集上的「无违规」是真命题，不是检查通过）。 */
const MIN_SCANNED_FILES = 100
/** 红线本体的流水标记（`notes[].file`）。 */
const REDLINE_KEY = '(redline)'

/** 行数口径：`\n` 切分后的段数，**末尾没有换行的最后一行也算一行**。
 * 仓库内文件都单换行收尾 ⇒ 与 `wc -l` 同值；但「末尾少写一个换行」不能因此少算一行。 */
export function countLines(text: string): number {
  if (text === '') return 0
  const 段 = text.split('\n').length
  return text.endsWith('\n') ? 段 - 1 : 段
}

/** 受检面 = `packages/<包>/src`（vendor fork 除外）+ `scripts`。
 * 写成 glob 而不是枚举：**新包默认入面**，否则「新开一个包塞个巨型文件」就是绕过口。 */
export function scanRoots(repoRoot: string): string[] {
  const roots: string[] = []
  const packagesDir = join(repoRoot, 'packages')
  let names: string[] = []
  try {
    names = readdirSync(packagesDir).sort()
  } catch {
    names = []
  }
  for (const name of names) {
    if (VENDOR_FORK.has(name)) continue
    const src = join(packagesDir, name, 'src')
    if (existsSync(src)) roots.push(src)
  }
  const scripts = join(repoRoot, 'scripts')
  if (existsSync(scripts)) roots.push(scripts)
  return roots
}

/**
 * 受检后缀（2026-11-10 扩面）。
 *
 * 为什么加了 `.tsx`/`.css`：本闸 2026-10-09 建面时前端还是单页 `page.js`，所以只扫 `.ts`/`.js`。
 * P6（2026-11-02）迁 React/Vite 之后，前端主力变成 `.tsx` 与 `.css` —— **受检面没跟着扩**，
 * 结果是 32 个新文件整体落在红线之外：实测 `packages/web/src/styles/app.css` **2052 行**
 * （红线 800，2.5 倍）、`components/Sidebar.tsx` 769 行（差 31 行就到线），而 `check:budget` 报全绿。
 * 闸的受检面与代码形态漂移，比任何单个大文件都值钱 —— 它决定后面所有新增前端文件有没有阻力。
 *
 * `.d.ts` 仍是声明产物、不是手写源码，排除。
 */
const 受检后缀: readonly string[] = ['.ts', '.tsx', '.js', '.css']

/** 递归收集受检文件（见 `受检后缀`；排除 `.d.ts` 与 `node_modules`/`dist`/`test` 三种目录）。 */
export function collectSources(roots: readonly string[]): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        walk(path)
      } else if (!entry.name.endsWith('.d.ts') && 受检后缀.some((suffix) => entry.name.endsWith(suffix))) {
        out.push(path)
      }
    }
  }
  for (const root of roots) if (existsSync(root)) walk(root)
  return out.sort()
}

/** P1 / P2 / P4：拿实测行数与账本比。`tighten` 是「可收紧」清单（**不是违规**）。 */
export function evaluateBudget(
  entries: readonly BudgetEntry[],
  ledger: BudgetLedger,
): { violations: BudgetViolation[]; tighten: BudgetEntry[] } {
  const violations: BudgetViolation[] = []
  const tighten: BudgetEntry[] = []
  for (const entry of entries) {
    const ceiling = ledger.files[entry.file]
    if (ceiling === undefined) {
      if (entry.lines > ledger.redline) {
        violations.push({
          kind: 'new-boulder',
          file: entry.file,
          detail: `${entry.lines} 行，超红线 ${ledger.redline} 行 ${entry.lines - ledger.redline} 行，且没有登记在账本 files 里`,
        })
      }
    } else if (entry.lines > ceiling) {
      violations.push({
        kind: 'over-ceiling',
        file: entry.file,
        detail: `${entry.lines} 行，超自己的 ceiling ${ceiling} 行 ${entry.lines - ceiling} 行（只降不升）`,
      })
    } else if (entry.lines < ceiling) {
      tighten.push(entry)
    }
  }
  return { violations, tighten }
}

/** P3：与 `HEAD` 那一版账本对照，放宽了却**没有留痕** ⇒ 违规。
 * `previous` 为 `undefined`（首次引入账本）⇒ 没有可比对象，返回空。 */
export function evaluateRatchet(ledger: BudgetLedger, previous: BudgetLedger | undefined): BudgetViolation[] {
  if (previous === undefined) return []
  const violations: BudgetViolation[] = []
  const 有留痕 = (file: string, to: number): boolean =>
    ledger.notes.some((note) => note.file === file && note.to === to)

  if (ledger.redline > previous.redline && !有留痕(REDLINE_KEY, ledger.redline)) {
    violations.push({
      kind: 'silent-raise',
      file: REDLINE_KEY,
      detail: `红线被放宽 ${previous.redline} → ${ledger.redline}，但 notes 里没有对应条目`,
    })
  }
  for (const [file, ceiling] of Object.entries(ledger.files)) {
    const 前 = previous.files[file] ?? 0
    if (ceiling > 前 && !有留痕(file, ceiling)) {
      violations.push({
        kind: 'silent-raise',
        file,
        detail: `ceiling 从 ${前 === 0 ? '（未登记）' : `${前} 行`} 放宽到 ${ceiling} 行，但 notes 里没有对应条目`,
      })
    }
  }
  return violations
}

/**
 * **豁免的到期判定**（`G10-40`）：`notes[].expires` 到了（或日期读不出来）就报 `expired-note`。
 *
 * 两条口径：① 到期 = **该回去复核**，不是「自动失效」—— 复核后要么续期（改日期 + 说明为什么还成立），
 * 要么把 ceiling 调回实测值；② **日期读不出来也报**（写成 `2026/10/14` 这种就没法自动判，等于没写）。
 * 没写 `expires` 的条目**不报**（历史留痕本来就该长期保留）。
 */
export function expiredNotes(ledger: BudgetLedger, now: Date): BudgetViolation[] {
  const out: BudgetViolation[] = []
  for (const note of ledger.notes) {
    if (note.expires === undefined) continue
    const t = Date.parse(`${note.expires}T00:00:00Z`)
    if (!Number.isFinite(t)) {
      out.push({ kind: 'expired-note', file: note.file, detail: `expires 读不出来（${note.expires}）—— 请写成 YYYY-MM-DD` })
      continue
    }
    if (t <= now.getTime()) {
      out.push({
        kind: 'expired-note',
        file: note.file,
        detail: `豁免已于 ${note.expires} 到期（${note.from} → ${note.to}）—— 回去复核：要么续期并说明为什么还成立，要么把 ceiling 调回实测值`,
      })
    }
  }
  return out
}

/** `--tighten` 的纯逻辑：把**已有条目**下调到实测值并留痕。
 * **只降、且绝不新增条目** —— 否则它就是「一键让新巨石合法化」的绕过口。 */
export function tightenLedger(
  ledger: BudgetLedger,
  entries: readonly BudgetEntry[],
  date = new Date().toISOString().slice(0, 10),
): BudgetLedger {
  const files = { ...ledger.files }
  const notes = [...ledger.notes]
  const 实测 = new Map(entries.map((entry) => [entry.file, entry.lines]))
  for (const [file, ceiling] of Object.entries(ledger.files)) {
    const actual = 实测.get(file)
    if (actual !== undefined && actual < ceiling) {
      files[file] = actual
      notes.push({ date, file, from: ceiling, to: actual })
    }
  }
  return { redline: ledger.redline, files, notes }
}

/** 判定函数签名（`selfTest` 的注入缝：判据用它证明「自检真的在检查」）。 */
export type 判定函数 = (
  entries: readonly BudgetEntry[],
  ledger: BudgetLedger,
) => { violations: BudgetViolation[]; tighten: BudgetEntry[] }

/** 内建自检：违规样本必须红、合法样本必须不红。任一不过 ⇒ 闸门失效（`exit 2`）。
 * 这让「违规样本 ⇒ 变红」成为**每次运行的启动条件**，而不是一份口头记录。
 *
 * `判定` 可注入是给判据用的缝（普通函数参数，**不是命令行开关** ⇒ 没法从外部绕过）：
 * 判据传一个「永远判无违规」的坏判定进来，自检**必须**报失败 —— 否则这句自检是空话。 */
export function selfTest(判定: 判定函数 = evaluateBudget): { ok: boolean; reason?: string } {
  const 违规样本 = 判定([{ file: '(自检样本).ts', lines: 999_999 }], { redline: 800, files: {}, notes: [] })
  if (违规样本.violations.length === 0) {
    return { ok: false, reason: '超线样本没有被判违规——闸门已失效，先修闸再跑。' }
  }
  const 合法样本 = 判定([{ file: '(自检样本).ts', lines: 800 }], { redline: 800, files: {}, notes: [] })
  if (合法样本.violations.length > 0) {
    return { ok: false, reason: '恰好等于红线的合法样本被误报——闸会挡住合法提交，比漏报更糟。' }
  }
  // 到期豁免（`G10-40`）也自证：过期样本必须被抓、未过期样本不许误报。
  const 过期 = expiredNotes(
    { redline: 800, files: {}, notes: [{ date: '2026-01-01', file: 'x.ts', from: 1, to: 2, expires: '2026-01-02' }] },
    new Date('2026-06-01T00:00:00Z'),
  )
  if (过期.length === 0) return { ok: false, reason: '过期豁免没有被判出来——`G10-40` 那条规则已失效。' }
  const 未到期 = expiredNotes(
    { redline: 800, files: {}, notes: [{ date: '2026-01-01', file: 'x.ts', from: 1, to: 2, expires: '2099-01-01' }] },
    new Date('2026-06-01T00:00:00Z'),
  )
  if (未到期.length > 0) return { ok: false, reason: '未到期的豁免被误报——没人会信一扇乱叫的闸。' }
  return { ok: true }
}

/** 读 `HEAD` 那一版的账本；取不到（首次引入 / 副本里没有 .git）⇒ `undefined`。 */
function readHeadLedger(): BudgetLedger | undefined {
  try {
    const text = execFileSync('git', ['show', `HEAD:${账本路径}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return JSON.parse(text) as BudgetLedger
  } catch {
    return undefined
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const tighten = argv.includes('--tighten')

  // 自检**每次运行先跑**：违规样本必须红。没过 ⇒ 闸门失效，不是「检查通过」。
  const 自检 = selfTest()
  if (!自检.ok) {
    console.error(`✗ 闸门自检失败：${自检.reason ?? '未知原因'}`)
    process.exit(2)
  }

  const ledger = JSON.parse(await readFile(账本路径, 'utf8')) as BudgetLedger
  const repoRoot = process.cwd()
  const files = collectSources(scanRoots(repoRoot))

  if (files.length < MIN_SCANNED_FILES) {
    console.error(
      `✗ 闸门失效：只扫到 ${files.length} 个源文件（下限 ${MIN_SCANNED_FILES}）——检查受检面与排除规则；`
        + '空集上的「无违规」是真命题，不是检查通过。',
    )
    process.exit(2)
  }

  const entries: BudgetEntry[] = []
  for (const file of files) entries.push({ file: relative(repoRoot, file).split(sep).join('/'), lines: countLines(await readFile(file, 'utf8')) })

  if (tighten) {
    const 收敛 = tightenLedger(ledger, entries)
    const 变动 = Object.keys(收敛.files).filter((f) => 收敛.files[f] !== ledger.files[f])
    if (变动.length === 0) {
      console.log(`✓ 无需收紧：${Object.keys(ledger.files).length} 个点名巨石都已是实测值`)
      return
    }
    await writeFile(账本路径, `${JSON.stringify(收敛, null, 2)}\n`)
    console.log(`✓ 已收紧 ${变动.length} 个 ceiling：`)
    for (const file of 变动) console.log(`  ${file}  ${ledger.files[file]} → ${收敛.files[file]}`)
    return
  }

  const { violations, tighten: 可收紧 } = evaluateBudget(entries, ledger)
  const previous = readHeadLedger()
  const 棘轮违规 = evaluateRatchet(ledger, previous)
  const 到期违规 = expiredNotes(ledger, new Date())
  const 全部 = [...violations, ...棘轮违规, ...到期违规]

  if (全部.length > 0) {
    console.error(`✗ 源码预算棘轮失败：${全部.length} 处\n`)
    for (const v of 全部) console.error(`  [${v.kind}]  ${v.file}  ——  ${v.detail}`)
    console.error('\n处理：拆文件把体积降下来（治本），或在账本里**显式**入账并留一条 notes 说明理由。')
    process.exit(1)
  }

  console.log(
    `✓ 源码预算棘轮通过：已扫 ${entries.length} 个源文件，${Object.keys(ledger.files).length} 个点名巨石（红线 ${ledger.redline} 行）`,
  )
  if (可收紧.length > 0) {
    console.log(`· 可收紧 ${可收紧.length} 处（低于自己的 ceiling，跑 --tighten 收敛）：`)
    for (const e of 可收紧) console.log(`  ${e.file}  ${e.lines}（ceiling ${ledger.files[e.file]}）`)
  }
  if (previous === undefined) {
    console.log(`· 取不到 HEAD 那一版的账本（HEAD:${账本路径}），本趟跳过「静默上调」这一条判定`)
  }
}

/** 只在**被直接执行**时跑闸（本仓惯用守卫，见 `scripts/build-sdk.ts`）。
 *
 * 为什么必须有这道守卫：判据要 `import` 本模块拿判定函数，而本模块**结尾会 `process.exit`**——
 * 没有守卫时「导入即执行」，收集阶段就被 `process.exit(2)` 打断，整个判据文件报
 * `Error: process.exit unexpectedly called`（判据全都不跑）。这是变异验证当场揪出来的：
 * 变异让自检失败 ⇒ 判据文件收集崩掉 ⇒ 红得**不是** `AssertionError`（崩出来的红不算判据抓住人）。 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
