/**
 * 变异验证脚手架（daluo 仓库纪律：规则必红过）——本片：**波间门**（TODO `G5-52`，2026-09-23）。
 *
 * 用法（在仓根跑）：
 *   node .scratch/g5-52-2026-09-23/mutation-harness.mjs
 *
 * 纪律（本仓既有教训，脚本已做成机械动作；照 `g5-47-2026-09-23/` 的规范化版本）：
 * ①锚点必须**唯一**——先数命中数，≠1 就报「脚本自身失败」（`replace` 只换第一处，锚点不唯一会静默改到别处，
 *   让人误判「判据不灵」）；脚本自身的失败必须与「判据不灵」可区分。
 * ②还原用**备份文件覆盖**，不做第二次文本替换（那会引入新的漂移面）。
 * ③还原后比 sha256，逐字节一致才算过。
 * ④**必须同时捕获 stderr**——vitest 的断言错走 stderr（stdout 只有摘要）；只收 stdout 会让「断言失败」
 *   一栏永远空 ⇒ 分不清「判据真红」与「进程崩了」。
 * ⑤**「真红」三条同时成立**：退出码非 0 **且** 目标测试确实跑过 **且** 输出里有 `AssertionError`。
 * ⑥每条变异必须**打到语义上**：把代码搞崩不算判据有效，是变异无效。
 * ⑦跑完清理 `*.mutation-backup` 残留。
 *
 * **本片新增：基线自检**（0 号）——变异前先跑一遍**未变异**的目标测试。基线不绿就直接退出：
 * 否则后面每一栏的「红」都分不清是「判据抓住人」还是「基线本来就坏」。
 *
 * **中途被打断怎么办**：备份文件会留下。**先比对**再重跑——
 *   for f in $(find packages -name '*.mutation-backup'); do diff -q "${f%.mutation-backup}" "$f"; done
 * 全 SAME ⇒ 盘上是原始态，删掉备份重跑即可；有 DIFF ⇒ 先把备份覆盖回去再重跑。
 * **不要不检查就直接重跑**（那会把变异当原始态备份下来，越跑越脏）。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()
const 目标 = ['packages/core/test/agent/workflow-wave-gate.test.ts']

/**
 * 本片（workflow 波间门，G5-52）的变异：**六条判据各有至少一条能抓住它的变异**（kill matrix 见 name 尾部）。
 * - ① 本波 verify 真跑且失败 ⇒ 余下 skipped：M1 一律放行 / M5 一律拦
 * - ② verify 通过 ⇒ 后续波正常执行（正例对照）：M5 一律拦
 * - ③ 不声明 verify ⇒ 不跑不拦：M6 变成「没声明也拦」（过度拦截）
 * - ④ 非验证形状 ⇒ unverifiable 且不执行：M2 去掉形状闸（真跑自由文本）
 * - ⑤ 自愈复评：M3 去掉复评
 * - ⑥ 拦截理由落到 workflow/end：M4 不落理由 / M1
 */
const muts = [
  {
    name: 'M1 门形同虚设（passed 恒 true，一律放行）⇒ 判据①⑥应变红',
    file: 'packages/core/src/agent/workflow/wave-gate.ts',
    from: "    passed: checks.every((c) => c.status !== 'failed' && !(c.blocking && c.status !== 'passed')),",
    to: '    passed: true,',
    tests: 目标,
  },
  {
    name: 'M2 去掉形状闸（声明的自由文本直接当 shell 跑）⇒ 判据④应变红',
    file: 'packages/core/src/agent/workflow/wave-gate.ts',
    from: '    if (!isVerificationCommand(command)) {',
    to: '    if (false) {',
    tests: 目标,
  },
  {
    name: 'M3 去掉自愈复评（只跑一次，flaky 一律拦死）⇒ 判据⑤应变红',
    file: 'packages/core/src/agent/workflow/wave-gate.ts',
    from: '    const second: WaveGateCheck = { command, ...verdictOf(await input.runCommand(command)) }',
    to: '    const second: WaveGateCheck = first',
    tests: 目标,
  },
  {
    name: 'M4 拦截了但不落理由（workflow/end 看不出为什么被拦）⇒ 判据⑥应变红',
    file: 'packages/core/src/agent/workflow/orchestrator.ts',
    from: '            results[n.id] = { status: \'skipped\', result: `波间门未通过：${verdict.reason}` }',
    to: "            results[n.id] = { status: 'skipped' }",
    tests: 目标,
  },
  {
    name: 'M5 过度拦截（passed 恒 false，一律拦）⇒ 判据②④应变红',
    file: 'packages/core/src/agent/workflow/wave-gate.ts',
    from: "    passed: checks.every((c) => c.status !== 'failed' && !(c.blocking && c.status !== 'passed')),",
    to: '    passed: false,',
    tests: 目标,
  },
  {
    name: 'M6 没声明验证命令的波也拦（把 opt-in 变成强制）⇒ 判据③应变红',
    file: 'packages/core/src/agent/tools/workflow.ts',
    from: '                if (commands.length === 0) return { ok: true as const }',
    to: "                if (commands.length === 0) return { ok: false as const, reason: '波间门：本波没有声明验证命令' }",
    tests: 目标,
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
