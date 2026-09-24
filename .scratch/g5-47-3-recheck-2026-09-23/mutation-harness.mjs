/**
 * 变异验证脚手架（daluo 仓库纪律：规则必红过）——本片：**node 交付复现门**（G5-47 第三件，2026-09-23）。
 *
 * 用法（在仓根跑）：
 *   node .scratch/g5-47-3-recheck-2026-09-23/mutation-harness.mjs
 *
 * 纪律（本仓既有教训，脚本已做成机械动作；照 `g5-52-2026-09-23/` 的规范化版本）：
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
 * 0 号**基线自检**：变异前先跑一遍**未变异**的目标测试；基线不绿直接退出（否则每栏的「红」分不清是
 * 「判据抓住人」还是「基线本来就坏」）。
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
const 目标 = ['packages/core/test/agent/workflow-recheck-gate.test.ts']

/**
 * 本片的变异 —— kill matrix（**实测核对过的**，见同目录 `kill-matrix.mjs`；「六条判据各有至少一条能抓住它」）：
 * - ① worker 自报的通过不可复现 ⇒ 本 node failed + 下游级联 skipped：M1
 * - ② 可复现 ⇒ completed（正例对照）：M5
 * - ③ 只读 node ⇒ 不重跑：M2
 * - ④ 主控跑的是 worker 自报的那条：M3（另有 M5 连带）
 * - ⑤ 未装配执行器 ⇒ 门不跑：M4（另有 M5 连带）
 * - ⑥ 假绿不算复现：M6 + M1
 *
 * M5「一律判死」连带打死 ④⑤ 是**该变异的性质**（复现永远不过 ⇒ 所有「应当通过」的判据都会红），
 * 不是判据不灵；成对出现的 ①②（过/不过）本来就互为对照。
 *
 * ⚠️ **M2 与其它五条的落点不同，且这是诚实的**：★③ 是**证据门 + 复现门**的**联合**性质——
 * 复现门之所以不重跑，是**数据里压根没有 `verifiedBy`**（证据门判 `mutated === false` 就不给），
 * 而不是复现门自己有一条「只读豁免」的判断（它那条 `verifiedBy === undefined` 分支只是防跑 `undefined`）。
 * 因此要打掉这条性质，只能从**数据的产生端**下手（也正因此，复现门**不需要**再加第二道形状闸）。
 */
const muts = [
  {
    name: 'M1 复现门形同虚设（一律判 reproduced，不看裁决）⇒ 判据①⑥应变红',
    file: 'packages/core/src/agent/workflow/recheck-gate.ts',
    from: "  if (裁决.status === 'passed') return { status: 'reproduced', command: verifiedBy }",
    to: '  return { status: \'reproduced\', command: verifiedBy }',
    tests: 目标,
  },
  {
    name: 'M2 去掉证据门的「必须改过文件」守卫（只读 node 也会产出 verifiedBy）⇒ 判据③应变红',
    file: 'packages/core/src/session/scheduler/steps/completion-guard.ts',
    from: '  const verifiedBy = mutated && after.length > 0 ? after[after.length - 1]!.command : undefined',
    to: '  const verifiedBy = after.length > 0 ? after[after.length - 1]!.command : undefined',
    tests: 目标,
  },
  {
    name: 'M3 命令来源搞反（拿 node 声明的 verify 顶掉 worker 自报的）⇒ 判据④应变红',
    file: 'packages/core/src/agent/tools/workflow.ts',
    from: '            const 复现 = await recheckNodeDelivery({ evidence: 证据, ...(runCommand === undefined ? {} : { runCommand }) })',
    to: '            const 复现 = await recheckNodeDelivery({ evidence: { ...证据, ...(node.verify === undefined ? {} : { verifiedBy: node.verify }) }, ...(runCommand === undefined ? {} : { runCommand }) })',
    tests: 目标,
  },
  {
    name: 'M4 逃生阀退化成静默放行（没执行器也判 reproduced）⇒ 判据⑤应变红',
    file: 'packages/core/src/agent/workflow/recheck-gate.ts',
    from: "    return { status: 'not-run', reason: '未装配命令执行器 —— 复现门不跑' }",
    to: '    return { status: \'reproduced\', command: verifiedBy }',
    tests: 目标,
  },
  {
    name: 'M5 一律判死（复现永远不过）⇒ 判据②应变红（正例对照正是防这个）',
    file: 'packages/core/src/agent/workflow/recheck-gate.ts',
    from: "  if (裁决.status === 'passed') return { status: 'reproduced', command: verifiedBy }",
    to: '  if (false) return { status: \'reproduced\', command: verifiedBy }',
    tests: 目标,
  },
  {
    name: 'M6 「没验到东西」也算通过（假绿/否定退出码被放过）⇒ 判据⑥应变红',
    file: 'packages/core/src/agent/workflow/recheck-gate.ts',
    from: "  if (裁决.status === 'passed') return { status: 'reproduced', command: verifiedBy }",
    to: '  if (裁决.status !== \'failed\') return { status: \'reproduced\', command: verifiedBy }',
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
