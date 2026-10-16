/**
 * 变异验证脚手架（daluo 仓库纪律：规则必红过）。
 *
 * 用法：改下面的 repo / muts，然后
 *   node scripts/mutation-harness.mjs            # 跑每条自带的 tests
 *   node scripts/mutation-harness.mjs <额外参数>  # 覆盖成指定的 vitest 目标（调试用）
 *
 * 纪律（本仓既有教训，脚本已经把它们做成机械动作）：
 * ①锚点必须**唯一**——先数命中数，≠1 就当场报「脚本自身失败」（`replace` 只换第一处，
 *   锚点不唯一会静默改到别处，让人误判「判据不灵」）；脚本自身的失败必须能与「判据不灵」区分开；
 * ②还原用**备份文件覆盖**，不做第二次文本替换（那会引入新的漂移面）；
 * ③还原后比 sha256，逐字节一致才算过；
 * ④**必须同时捕获 stderr**——vitest 的断言错走 stderr（stdout 只有摘要）。只收 stdout 会让
 *   「断言失败」一栏永远空 ⇒ **分不清「判据真红」与「进程崩了」**（这是真实踩过的）。
 *   故显式 `stdio: ['ignore','pipe','pipe']`；
 * ⑤**「真红」的标准**（三条同时成立，缺一不算）：退出码非 0 **且** 目标测试确实跑过
 *   （输出里出现目标文件路径）**且** 输出里有 `AssertionError`。
 *   这条专治两种假红：**崩出来的红**（如 TypeError → HTTP 500，不是判据抓住人）与**没跑到**（路径写错）；
 * ⑥每条变异必须**打到语义上**：若为了制造变异把被测代码搞崩，那不是判据有效，是变异无效；
 * ⑦跑完清理 `*.mutation-backup` 残留（否则会被 `git status` 当成新文件）。
 *
 * **0 号基线自检**（SKILL.md 3.8）：变异前先跑一遍**未变异**的目标测试。基线不绿就直接 `exit 2`——
 * 否则每一栏的「红」都分不清是「判据抓住人」还是「基线本来就坏」。
 *
 * **想核对 kill matrix 就另写一个一次性脚本**（本片实例：`.scratch/<片名>-<日期>/kill-matrix.mjs`
 * 从本文件源码里抠出 `muts`，逐条打印**实际变红的那几条判据**）——别在注释里凭印象写「M4 打判据②」，
 * 实测常比声明的宽（实例：「一律判死」那种变异会连带打死所有「应当通过」的判据，那是该变异的性质，不是判据不灵）。
 *
 * **中途被打断怎么办**：备份文件会留下。**先比对**再重跑——
 *   for f in $(find packages -name '*.mutation-backup'); do diff -q "${f%.mutation-backup}" "$f"; done
 * 全 SAME ⇒ 盘上是原始态，删掉备份重跑即可；有 DIFF ⇒ 先把备份覆盖回去（`cp <bak> <file>`）再重跑。
 * **不要不检查就直接重跑**（那会把变异当原始态备份下来，越跑越脏）。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

/** 每条：{ name, file（相对 repo）, from（唯一锚点）, to, tests: [相对路径] }。 */
const 脚本 = 'scripts/check-source-budget.ts'
const T = ['packages/core/test/scripts/source-budget.test.ts']
const muts = [
  {
    name: 'M1 countLines 口径：末行无换行少算一行',
    file: 脚本,
    from: "  return text.endsWith('\\n') ? 段 - 1 : 段",
    to: '  return 段 - 1',
    tests: T,
  },
  {
    name: 'M2 P1 边界：> 红线改成 >= 红线（恰好等于被误报）',
    file: 脚本,
    from: '      if (entry.lines > ledger.redline) {',
    to: '      if (entry.lines >= ledger.redline) {',
    tests: T,
  },
  {
    name: 'M3 P1 语义降级：未登记文件当成「ceiling = 红线」的已登记',
    file: 脚本,
    from: '    const ceiling = ledger.files[entry.file]',
    to: '    const ceiling = ledger.files[entry.file] ?? ledger.redline',
    tests: T,
  },
  {
    name: 'M4 P2 边界：> ceiling 改成 >= ceiling',
    file: 脚本,
    from: '    } else if (entry.lines > ceiling) {',
    to: '    } else if (entry.lines >= ceiling) {',
    tests: T,
  },
  {
    name: 'M5 P2 归类错：超 ceiling 报成「新巨石」',
    file: 脚本,
    from: "        kind: 'over-ceiling',",
    to: "        kind: 'new-boulder',",
    tests: T,
  },
  {
    name: 'M6 P3 留痕判据放宽：只对文件名、不核 to（随便留一条就永久放行）',
    file: 脚本,
    from: '    ledger.notes.some((note) => note.file === file && note.to === to)',
    to: '    ledger.notes.some((note) => note.file === file)',
    tests: T,
  },
  {
    name: 'M7 P3 整个失效：棘轮判定永远返回空',
    file: 脚本,
    from: '  if (previous === undefined) return []',
    to: '  return []',
    tests: T,
  },
  {
    name: 'M8 tighten 允许上调（只降不升被破坏）',
    file: 脚本,
    from: '    if (actual !== undefined && actual < ceiling) {',
    to: '    if (actual !== undefined) {',
    tests: T,
  },
  {
    name: 'M9 tighten 把实测全量写回（新巨石被顺手入账）',
    file: 脚本,
    from: '  const files = { ...ledger.files }',
    to: '  const files = Object.fromEntries(entries.map((e) => [e.file, e.lines]))',
    tests: T,
  },
  {
    name: 'M10 受检面不再排除 vendor fork',
    file: 脚本,
    from: '    if (VENDOR_FORK.has(name)) continue',
    to: '    if (false) continue',
    tests: T,
  },
  {
    name: 'M11 受检面不再跳过 test/ 目录',
    file: 脚本,
    from: "const SKIP_DIRS = new Set(['node_modules', 'dist', 'test'])",
    to: "const SKIP_DIRS = new Set(['node_modules', 'dist'])",
    tests: T,
  },
  {
    name: 'M12 扫描面下限失效（空集上判「通过」）',
    file: 脚本,
    from: '  if (files.length < MIN_SCANNED_FILES) {',
    to: '  if (false) {',
    tests: T,
  },
  {
    name: 'M13 内建自检首检失效（违规样本不再必须红）',
    file: 脚本,
    from: '  if (违规样本.violations.length === 0) {',
    to: '  if (false) {',
    tests: T,
  },
  {
    name: 'M14 P3 接线断开：闸不再读 HEAD 那一版账本',
    file: 脚本,
    from: '  const previous = readHeadLedger()',
    to: '  const previous = undefined',
    tests: T,
  },
  {
    name: 'M15 P4 提示失效：可收紧清单永远为空',
    file: 脚本,
    from: '    } else if (entry.lines < ceiling) {',
    to: '    } else if (false) {',
    tests: T,
  },
]

const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

/** 跑 vitest，**同时收 stdout 与 stderr**（见文件头 ④）；返回退出码与合并输出。 */
function 跑(tests) {
  const args = process.argv.slice(2)
  const cmd = args.length > 0 ? `npx vitest run ${args.join(' ')}` : `npx vitest run ${tests.join(' ')}`
  try {
    const out = execSync(cmd, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { 退出码: 0, 输出: out }
  } catch (e) {
    return { 退出码: e.status ?? 1, 输出: String(e.stdout ?? '') + String(e.stderr ?? '') }
  }
}

// ── 0 号：基线自检（未变异必须绿，否则后面的「红」没有解释力）────────────────────────
const 目标 = [...new Set(muts.flatMap((m) => m.tests))]
const 基线 = 跑(目标)
const 基线跑过 = 目标.every((t) => 基线.输出.includes(t))
if (基线.退出码 !== 0 || !基线跑过) {
  console.log('✗ 基线未通过 —— 先修基线，再谈变异（否则每栏的「红」分不清是判据抓住人还是基线本就坏）')
  console.log(`  退出码 ${基线.退出码}，目标测试跑过 ${基线跑过 ? '✓' : '✗'}`)
  console.log(基线.输出.split('\n').slice(-40).join('\n'))
  process.exit(2)
}
console.log(`✓ 基线绿（${目标.join(' ')}）——开始跑 ${muts.length} 条变异\n`)

let 全红 = true
const 备份 = []
try {
  for (const m of muts) {
    const path = `${repo}/${m.file}`
    const backup = `${path}.mutation-backup`
    const 原始sha = sha(path)
    copyFileSync(path, backup)
    备份.push(backup)
    const 文本 = readFileSync(path, 'utf8')
    const 命中 = 文本.split(m.from).length - 1
    if (命中 !== 1) {
      console.log(`✗ ${m.name}: 锚点命中 ${命中} 次（必须恰好 1 次）——**脚本自身失败**，须与「判据不灵」区分开`)
      全红 = false
      copyFileSync(backup, path)
      continue
    }
    writeFileSync(path, 文本.replace(m.from, m.to))
    const { 退出码, 输出 } = 跑(m.tests)
    copyFileSync(backup, path)
    const 断言红 = 输出.includes('AssertionError')
    const 目标跑过 = m.tests.every((t) => 输出.includes(t))
    const 变红 = 退出码 !== 0
    const 还原一致 = 原始sha === sha(path)
    const 真红 = 变红 && 目标跑过 && 断言红
    if (!真红) 全红 = false
    console.log(
      `${真红 ? '✓' : '✗'} ${m.name}：退出码 ${退出码}，目标测试跑过 ${目标跑过 ? '✓' : '✗'}，`
      + `断言失败 ${断言红 ? '有' : '无'}，还原逐字节一致 ${还原一致 ? '✓' : '✗'}（${原始sha.slice(0, 8)}）`,
    )
  }
} finally {
  for (const b of 备份) {
    try {
      unlinkSync(b)
    } catch {
      /* 已还原 */
    }
  }
}
console.log(
  全红
    ? '\n全部变异真红（每条都让目标判据**以断言失败**变红）'
    : '\n有变异没到「真红」的标准——判据不灵、或变异没打到语义上（崩出来的红不算），不许过',
)
process.exit(全红 ? 0 : 1)
