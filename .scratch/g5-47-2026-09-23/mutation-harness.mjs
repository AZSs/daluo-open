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
 * **中途被打断怎么办**：备份文件会留下。**先比对**再重跑——
 *   for f in $(find packages -name '*.mutation-backup'); do diff -q "${f%.mutation-backup}" "$f"; done
 * 全 SAME ⇒ 盘上是原始态，删掉备份重跑即可；有 DIFF ⇒ 先把备份覆盖回去（`cp <bak> <file>`）再重跑。
 * **不要不检查就直接重跑**（那会把变异当原始态备份下来，越跑越脏）。
 */
import { copyFileSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const repo = process.cwd()

/**
 * 本片（G5-47 node 交付证据门，2026-09-23）的变异：每条打一个**独立的判定**，
 * 目标文件 `packages/core/test/agent/workflow-evidence-gate.test.ts` 的四条判据各有一条能抓住它的变异。
 * 跑法：`node .scratch/g5-47-2026-09-23/mutation-harness.mjs`（在仓根）。
 */
const muts = [
  {
    name: 'M1 把「缺证据 ⇒ failed」整条拦下来（闸形同虚设）⇒ 判据①④应变红',
    file: 'packages/core/src/agent/tools/workflow.ts',
    from: "          if (裁决.status === 'failed') {",
    to: '          if (false as boolean) {',
    tests: ['packages/core/test/agent/workflow-evidence-gate.test.ts'],
  },
  {
    name: 'M2 不认「验过了」——改过文件一律判缺证据（过度拦截）⇒ 判据②应变红',
    file: 'packages/core/src/agent/workflow/evidence-gate.ts',
    from: "  if (evidence.verifiedBy !== undefined) return { status: 'completed' }",
    to: "  if (false) return { status: 'completed' }",
    tests: ['packages/core/test/agent/workflow-evidence-gate.test.ts'],
  },
  {
    name: 'M3 对只读 node 也上码门（误伤探索型 node）⇒ 判据③应变红',
    file: 'packages/core/src/agent/workflow/evidence-gate.ts',
    from: "  if (!evidence.mutated) return { status: 'completed' }",
    to: "  if (false) return { status: 'completed' }",
    tests: ['packages/core/test/agent/workflow-evidence-gate.test.ts'],
  },
  {
    name: 'M4 failed 照判，但 report 不落证据缺失标记（回放看不出为什么）⇒ 判据④应变红',
    file: 'packages/core/src/agent/tools/workflow.ts',
    from: 'result: `__evidence_missing__: ${裁决.reason}`',
    to: 'result: 裁决.reason',
    tests: ['packages/core/test/agent/workflow-evidence-gate.test.ts'],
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
